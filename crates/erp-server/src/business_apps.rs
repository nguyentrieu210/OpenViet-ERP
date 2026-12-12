use axum::{
    extract::{MatchedPath, Path, Request, State},
    http::{Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    RequestExt,
};
use ovf_core::{AppManifest, AppRegistry, DocType};
use std::{collections::BTreeSet, env, error::Error, sync::Arc};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum BusinessApp {
    Accounting,
    People,
    Attendance,
    Expenses,
    GisExpenses,
    DigitalOffice,
}
use BusinessApp::*;

pub(crate) type Apps = BTreeSet<BusinessApp>;

pub(crate) fn resolve_apps(setting: Option<&str>) -> Result<Apps, String> {
    let mut apps = Apps::new();
    for id in setting
        .unwrap_or("accounting,people,attendance,expenses,gis-expenses,digital-office")
        .split(',')
        .map(str::trim)
    {
        apps.insert(match id {
            "accounting" => Accounting,
            "people" => People,
            "attendance" => Attendance,
            "expenses" => Expenses,
            "gis-expenses" => GisExpenses,
            "digital-office" => DigitalOffice,
            _ => return Err(format!("Unknown ERP_APPS entry: {id:?}")),
        });
    }
    if apps.contains(&GisExpenses) {
        apps.insert(Expenses);
    }
    if apps
        .iter()
        .any(|app| matches!(app, Attendance | Expenses | DigitalOffice))
    {
        apps.insert(People);
    }
    Ok(apps)
}

fn embedded_manifests(apps: &Apps) -> Result<Vec<AppManifest>, serde_json::Error> {
    let mut manifests = Vec::new();
    if !apps.contains(&People) {
        return Ok(manifests);
    }
    let mut core: AppManifest =
        serde_json::from_str(include_str!("../../../modules/erp-core/app.json"))?;
    // Expense schemas are maintained separately. Keep their original namespace for
    // stored documents, grants, workflow history, child rows and GIS references.
    if apps.contains(&Expenses) {
        let expenses: Vec<DocType> =
            serde_json::from_str(include_str!("../../../modules/expenses/doctypes.json"))?;
        core.doctypes.extend(expenses);
    } else {
        core.description = Some("Danh mục phòng ban và nhân viên.".into());
    }
    manifests.push(core);
    if apps.contains(&Attendance) {
        manifests.push(serde_json::from_str(include_str!(
            "../../../modules/hrm/app.json"
        ))?);
    }
    if apps.contains(&DigitalOffice) {
        manifests.push(serde_json::from_str(include_str!(
            "../../../modules/digital-office/app.json"
        ))?);
    }
    Ok(manifests)
}

pub(crate) fn build_erp_registry(apps: &Apps) -> Result<AppRegistry, Box<dyn Error>> {
    let manifests = embedded_manifests(apps)?;
    // The Framework loader otherwise discovers the embedded apps again under ./modules.
    if env::var("OVF_MODULES_DIR").is_ok() {
        return ovf_server::build_registry_with_manifests(manifests);
    }
    let mut registry = AppRegistry::default();
    registry
        .register_all(manifests)
        .map_err(std::io::Error::other)?;
    Ok(registry)
}

// Framework's generic lifecycle endpoints change status without evaluating
// workflow transitions. Require the workflow for office types that define one.
pub(crate) async fn office_lifecycle(
    State(registry): State<Arc<AppRegistry>>,
    mut req: Request,
    next: Next,
) -> Response {
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map(MatchedPath::as_str);
    if req.method() == Method::POST
        && matches!(
            route,
            Some("/api/docs/{app}/{doctype}/{id}/submit" | "/api/docs/{app}/{doctype}/{id}/cancel")
        )
    {
        let Path((app, doctype, _)) =
            match req.extract_parts::<Path<(String, String, Uuid)>>().await {
                Ok(path) => path,
                Err(err) => return err.into_response(),
            };
        if app == "digital_office"
            && registry
                .doctype_ref(&app, &doctype)
                .is_some_and(|doc| doc.workflow.is_some())
        {
            return ovf_server::ApiError(
                StatusCode::CONFLICT,
                serde_json::json!({
                    "error": "workflow_required",
                    "message": "Vui lòng sử dụng thao tác trong quy trình của hồ sơ."
                }),
            )
            .into_response();
        }
    }
    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn individual_apps_load_only_their_dependencies() {
        assert!(resolve_apps(Some("")).is_err());
        assert!(resolve_apps(Some("unknown")).is_err());
        assert_eq!(
            resolve_apps(Some("gis-expenses")).unwrap(),
            Apps::from([People, Expenses, GisExpenses])
        );
        let apps = resolve_apps(Some("digital-office")).unwrap();
        assert_eq!(apps, Apps::from([People, DigitalOffice]));
        let mut registry = AppRegistry::default();
        registry
            .register_all(embedded_manifests(&apps).unwrap())
            .unwrap();
        assert!(registry.doctype_ref("erp_core", "Employee").is_some());
        assert!(registry
            .doctype_ref("digital_office", "OfficeTask")
            .is_some());
        assert!(registry.doctype_ref("erp_core", "ExpenseClaim").is_none());
        assert!(registry.doctype_ref("hrm", "AttendanceLog").is_none());
    }

    #[test]
    fn embedded_apps_keep_their_document_namespaces() {
        let mut registry = AppRegistry::default();
        registry
            .register_all(embedded_manifests(&resolve_apps(None).unwrap()).unwrap())
            .unwrap();
        for (app, names) in [
            (
                "erp_core",
                &["Department", "Employee", "ExpenseClaim", "ExpenseClaimItem"][..],
            ),
            ("hrm", &["AttendanceLog", "LeaveRequest"]),
            (
                "digital_office",
                &[
                    "IncomingDocument",
                    "OutgoingDocument",
                    "OfficeTask",
                    "MeetingMinute",
                ],
            ),
        ] {
            for name in names {
                assert!(registry.doctype_ref(app, name).is_some(), "{app}.{name}");
            }
        }
        let claim = registry.doctype_ref("erp_core", "ExpenseClaim").unwrap();
        assert_eq!(
            claim.workflow.as_ref().unwrap().routing_rule.as_deref(),
            Some("expense-approval-v1")
        );
        assert!(
            registry
                .doctype_ref("erp_core", "ExpenseClaimItem")
                .unwrap()
                .is_child
        );
    }
}
