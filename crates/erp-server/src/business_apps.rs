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
    Payroll,
    Inventory,
    Crm,
    Purchasing,
    Sales,
    Manufacturing,
    Assets,
}
use BusinessApp::*;

pub(crate) type Apps = BTreeSet<BusinessApp>;
pub(crate) const REQUIRE_WORKFLOW: &[&str] = &[
    "hrm",
    "digital_office",
    "erp_core",
    "payroll",
    "inventory",
    "sales",
    "purchasing",
    "assets",
    "manufacturing",
];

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
            "payroll" => Payroll,
            "inventory" => Inventory,
            "crm" => Crm,
            "purchasing" => Purchasing,
            "sales" => Sales,
            "manufacturing" => Manufacturing,
            "assets" => Assets,
            _ => return Err(format!("Unknown ERP_APPS entry: {id:?}")),
        });
    }
    if apps.contains(&GisExpenses) {
        apps.insert(Expenses);
    }
    if apps.contains(&Sales) {
        apps.insert(Crm);
    }
    if apps
        .iter()
        .any(|app| matches!(app, Purchasing | Sales | Manufacturing))
    {
        apps.insert(Inventory);
    }
    if apps.iter().any(|app| {
        matches!(
            app,
            Attendance | Expenses | DigitalOffice | Payroll | Assets | Crm | Inventory
        )
    }) {
        apps.insert(People);
    }
    Ok(apps)
}

fn embedded_manifests(apps: &Apps) -> Result<Vec<AppManifest>, serde_json::Error> {
    let mut manifests = Vec::new();
    for (app, source) in [
        (Payroll, include_str!("../../../modules/payroll/app.json")),
        (
            Inventory,
            include_str!("../../../modules/inventory/app.json"),
        ),
        (Crm, include_str!("../../../modules/crm/app.json")),
        (
            Purchasing,
            include_str!("../../../modules/purchasing/app.json"),
        ),
        (Sales, include_str!("../../../modules/sales/app.json")),
        (
            Manufacturing,
            include_str!("../../../modules/manufacturing/app.json"),
        ),
        (Assets, include_str!("../../../modules/assets/app.json")),
    ] {
        if apps.contains(&app) {
            let mut manifest: AppManifest = serde_json::from_str(source)?;
            for doc in &mut manifest.doctypes {
                if doc.is_submittable {
                    doc.workflow = Some(serde_json::from_str(include_str!(
                        "../../../modules/approval.json"
                    ))?);
                }
            }
            manifests.push(manifest);
        }
    }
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
    // Scope all non-child ERP records by the same department link. Older records
    // remain readable to company-wide users until an administrator assigns them.
    for manifest in &mut manifests {
        crate::optional_approval::register(manifest);
        if manifest.id != "erp_core" && !manifest.dependencies.iter().any(|id|id=="erp_core"){
            manifest.dependencies.push("erp_core".into());
        }
        for doc in &mut manifest.doctypes {
            if doc.is_child || matches!(doc.name.as_str(),"Branch"|"Department"|"JobTitle") || doc.fields.iter().any(|f|f.name=="department"){ continue; }
            doc.fields.push(serde_json::from_value(serde_json::json!({
                "name":"department","label":"Phòng ban","field_type":"link","section":"Tổ chức",
                "target_doctype":"erp_core.Department"
            }))?);
        }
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
// workflow transitions. Require the workflow for ERP types that define one.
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
        if REQUIRE_WORKFLOW.contains(&app.as_str())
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

/// Hiding a module must not let a master edit invalidate its stored records.
/// This second catalog only supplies constraints. It grants no routes or roles.
pub(crate) fn reference_catalog() -> Result<ovf_engine::store::ReferenceCatalog, Box<dyn Error>> {
    let all = Apps::from([
        People, Attendance, Payroll, Expenses, DigitalOffice, Inventory, Crm,
        Purchasing, Sales, Manufacturing, Assets,
    ]);
    let mut registry = AppRegistry::default();
    registry.register_all(embedded_manifests(&all)?)?;
    let mut refs = ovf_engine::store::ReferenceCatalog::new(&registry);
    refs.protect_date(("hrm", "AttendanceLog"), "employee", "work_date", "joined_date")?;
    let handover = ("assets", "AssetTransfer");
    refs.protect_date(handover, "employee", "handover_date", "joined_date")?;
    refs.protect_date(handover, "asset", "handover_date", "acquired_on")?;
    Ok(refs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suite_apps_load_independently_with_their_dependencies() {
        for setting in ["payroll", "inventory", "crm", "purchasing", "sales", "manufacturing", "assets", "accounting,people,attendance,expenses,gis-expenses,digital-office,payroll,inventory,crm,purchasing,sales,manufacturing,assets"] {
            let apps = resolve_apps(Some(setting)).unwrap();
            let manifests = embedded_manifests(&apps).unwrap();
            let mut registry = AppRegistry::default();
            registry.register_all(manifests).unwrap_or_else(|err| panic!("{setting}: {err}"));
            if apps.contains(&Sales) {
                assert!(registry.doctype_ref("crm", "Customer").is_some());
                assert!(registry.doctype_ref("inventory", "Item").is_some());
                assert!(registry.doctype_ref("sales", "SalesOrder").unwrap().workflow.is_some());
            }
            if apps.contains(&Payroll) {
                assert!(registry.doctype_ref("erp_core", "Employee").is_some());
            }
        }
    }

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
                &["Branch", "JobTitle", "Department", "Employee", "ExpenseClaim", "ExpenseClaimItem"][..],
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
