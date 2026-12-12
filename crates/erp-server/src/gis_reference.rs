use axum::{
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    routing::get,
    Json, Router,
};
use ovf_core::DocumentState;
use ovf_engine::{
    Action, CedarAuthorizer, DocumentRecord, DocumentStore, PgDocumentStore, Principal,
};
use ovf_server::{ApiError, DocumentRuntime};

use crate::authenticate_extension;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgPool, Postgres, Transaction};
use std::{collections::BTreeSet, env, sync::Arc};
use url::Url;
use uuid::Uuid;

const APP: &str = "erp_core";
const DOCTYPE: &str = "ExpenseClaim";
const DRAFT: &str = "draft";
const ROUTE: &str = "/api/erp/expense-claims/{id}/gis-reference";

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(deny_unknown_fields)]
struct ProjectReference {
    version: u8,
    organization_id: Uuid,
    project_id: Uuid,
}

impl ProjectReference {
    fn v1(organization_id: Uuid, project_id: Uuid) -> Self {
        Self {
            version: 1,
            organization_id,
            project_id,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ProjectOption {
    reference: ProjectReference,
    label: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectMapping {
    tenant_id: Uuid,
    project: ProjectOption,
}

struct Settings {
    origin: Url,
    projects: Vec<ProjectMapping>,
}

impl Settings {
    fn parse(origin: &str, projects: &str) -> Result<Self, Box<dyn std::error::Error>> {
        let origin = Url::parse(origin)?;
        if origin.scheme() != "https"
            || !matches!(origin.host(), Some(url::Host::Domain(_)))
            || origin.port().is_some()
            || !origin.username().is_empty()
            || origin.password().is_some()
            || origin.path() != "/"
            || origin.query().is_some()
            || origin.fragment().is_some()
        {
            return Err("ERP_GIS_ORIGIN must be an HTTPS DNS origin on port 443".into());
        }
        if projects.len() > 65_536 {
            return Err("ERP_GIS_PROJECTS exceeds 65536 bytes".into());
        }
        let mut mappings: Vec<ProjectMapping> = serde_json::from_str(projects)?;
        let mut keys = BTreeSet::new();
        if mappings.len() > 200 {
            return Err("ERP_GIS_PROJECTS exceeds 200 mappings".into());
        }
        for mapping in &mut mappings {
            let reference = mapping.project.reference;
            mapping.project.label = mapping.project.label.trim().to_owned();
            if mapping.tenant_id.is_nil()
                || reference.version != 1
                || reference.organization_id.is_nil()
                || reference.project_id.is_nil()
                || !(1..=100).contains(&mapping.project.label.chars().count())
                || mapping.project.label.chars().any(char::is_control)
                || !keys.insert((mapping.tenant_id, reference))
            {
                return Err("ERP_GIS_PROJECTS contains an invalid or duplicate mapping".into());
            }
        }
        Ok(Self {
            origin,
            projects: mappings,
        })
    }

    fn project(&self, tenant: Uuid, reference: ProjectReference) -> Option<&ProjectOption> {
        self.projects
            .iter()
            .find(|mapping| mapping.tenant_id == tenant && mapping.project.reference == reference)
            .map(|mapping| &mapping.project)
    }

    fn link(&self, project: &ProjectOption) -> LinkedProject {
        let mut url = self.origin.clone();
        url.set_path(&format!(
            "/app/organizations/{}/projects/{}/map",
            project.reference.organization_id, project.reference.project_id
        ));
        LinkedProject {
            project: project.clone(),
            open_url: url.to_string(),
        }
    }
}

pub(super) struct Runtime {
    settings: Settings,
    documents: DocumentRuntime,
    store: Arc<PgDocumentStore>,
    authorizer: Arc<CedarAuthorizer>,
}

pub(super) struct MappedProject {
    pub tenant_id: Uuid,
    pub organization_id: Uuid,
    pub project_id: Uuid,
    pub label: String,
    pub open_url: String,
}

impl Runtime {
    pub(super) fn mapped_projects(&self) -> impl Iterator<Item = MappedProject> + '_ {
        self.settings.projects.iter().map(|mapping| MappedProject {
            tenant_id: mapping.tenant_id,
            organization_id: mapping.project.reference.organization_id,
            project_id: mapping.project.reference.project_id,
            label: mapping.project.label.clone(),
            open_url: self.settings.link(&mapping.project).open_url,
        })
    }

    pub(super) async fn configured(
        documents: &DocumentRuntime,
        store: Arc<PgDocumentStore>,
        authorizer: Arc<CedarAuthorizer>,
        migrate: bool,
    ) -> Result<Option<Arc<Self>>, Box<dyn std::error::Error>> {
        let (origin, projects) = match (env::var("ERP_GIS_ORIGIN"), env::var("ERP_GIS_PROJECTS")) {
            (Err(env::VarError::NotPresent), Err(env::VarError::NotPresent)) => return Ok(None),
            (Ok(origin), Ok(projects)) if origin.is_empty() && projects.is_empty() => {
                return Ok(None)
            }
            (Ok(origin), Ok(projects)) => (origin, projects),
            _ => return Err("configure ERP_GIS_ORIGIN and ERP_GIS_PROJECTS together".into()),
        };
        let settings = Settings::parse(&origin, &projects)?;
        if ovf_server::runtime_mode_from_env().eq_ignore_ascii_case("production")
            && documents.auth_mode != "oidc_jwks"
        {
            return Err("ERP GIS references require OIDC authentication in production".into());
        }
        if migrate {
            let mut migrator = sqlx::migrate!("./migrations");
            migrator.set_ignore_missing(true);
            migrator.run(store.pool()).await?;
        }
        Ok(Some(Arc::new(Self {
            settings,
            documents: documents.clone(),
            store,
            authorizer,
        })))
    }

    fn pool(&self) -> &PgPool {
        self.store.pool()
    }

    async fn scoped(&self, tenant: Uuid) -> Result<Transaction<'_, Postgres>, ApiError> {
        let mut tx = self.pool().begin().await.map_err(storage_error)?;
        sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
            .bind(tenant.to_string())
            .execute(&mut *tx)
            .await
            .map_err(storage_error)?;
        Ok(tx)
    }

    async fn can_update_claim(
        &self,
        actor: &Principal,
        claim: &DocumentRecord,
    ) -> Result<bool, ApiError> {
        if self
            .authorizer
            .authorize(
                actor,
                actor.tenant_id(),
                APP,
                DOCTYPE,
                Some(claim.id),
                Action::Update,
            )
            .is_err()
        {
            return Ok(false);
        }
        let roles = actor.role_names();
        if actor.capability_role_names().contains(&"admin") {
            return Ok(true);
        }
        let rules = self
            .store
            .list_permissions_for_doctype(actor.tenant_id(), APP, DOCTYPE)
            .await?;
        // Framework reads can honor a share. Attaching changes a separate record and requires
        // the original claim's Update ownership grant, independent of any Read share.
        let mut matching = rules
            .iter()
            .filter(|rule| roles.contains(&rule.role.as_str()))
            .peekable();
        let is_owner = claim.created_by == actor.user_id();
        let website_user = actor.user_type() == "website";
        if matching.peek().is_none() {
            return Ok(!website_user);
        }
        Ok(matching.any(|rule| rule.allow_update && (is_owner || !website_user && !rule.owner_only)))
    }

    async fn authorized_expense(
        &self,
        actor: &Principal,
        expense_id: Uuid,
    ) -> Result<DocumentRecord, ApiError> {
        Ok(self
            .documents
            .service
            .read(actor, APP, DOCTYPE, expense_id)
            .await?)
    }
}

#[derive(Serialize)]
struct LinkedProject {
    project: ProjectOption,
    open_url: String,
}

#[derive(Serialize)]
struct ReferenceView {
    expense_version: i64,
    can_attach: bool,
    project_options: Vec<ProjectOption>,
    linked: Option<LinkedProject>,
    linked_project_unavailable: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AttachInput {
    expected_expense_version: i64,
    reference: ProjectReference,
}

fn api_error(code: StatusCode, message: &'static str) -> ApiError {
    ApiError(code, json!({ "message": message }))
}

fn storage_error(_error: sqlx::Error) -> ApiError {
    api_error(
        StatusCode::SERVICE_UNAVAILABLE,
        "ERP GIS reference storage unavailable",
    )
}

fn require_runtime(runtime: Option<Arc<Runtime>>) -> Result<Arc<Runtime>, ApiError> {
    runtime.ok_or_else(|| {
        api_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "ERP GIS references are not configured",
        )
    })
}

async fn load_reference(
    tx: &mut Transaction<'_, Postgres>,
    tenant: Uuid,
    expense_id: Uuid,
) -> Result<Option<ProjectReference>, ApiError> {
    let row: Option<(Uuid, Uuid)> = sqlx::query_as(
        "SELECT gis_organization_id, gis_project_id FROM ovf.expense_gis_reference
         WHERE tenant_id = $1 AND expense_id = $2",
    )
    .bind(tenant)
    .bind(expense_id)
    .fetch_optional(&mut **tx)
    .await
    .map_err(storage_error)?;
    Ok(row.map(|(organization, project)| ProjectReference::v1(organization, project)))
}

fn is_editable_expense(claim: &DocumentRecord) -> bool {
    claim.status == DocumentState::Draft && claim.workflow_state.as_deref() == Some(DRAFT)
}

async fn get_reference(
    State(runtime): State<Option<Arc<Runtime>>>,
    headers: HeaderMap,
    Path(expense_id): Path<Uuid>,
) -> Result<Json<ReferenceView>, ApiError> {
    let runtime = require_runtime(runtime)?;
    let actor = authenticate_extension(&runtime.documents, &headers).await?;
    let claim = runtime.authorized_expense(&actor, expense_id).await?;
    let tenant = actor.tenant_id();
    let mut tx = runtime.scoped(tenant).await?;
    let reference = load_reference(&mut tx, tenant, expense_id).await?;
    tx.commit().await.map_err(storage_error)?;
    let linked = reference
        .and_then(|value| runtime.settings.project(tenant, value))
        .map(|project| runtime.settings.link(project));
    let may_attach = reference.is_none()
        && is_editable_expense(&claim)
        && runtime.can_update_claim(&actor, &claim).await?;
    let project_options: Vec<_> = runtime
        .settings
        .projects
        .iter()
        .filter(|mapping| may_attach && mapping.tenant_id == tenant)
        .map(|mapping| mapping.project.clone())
        .collect();
    Ok(Json(ReferenceView {
        expense_version: claim.version,
        can_attach: !project_options.is_empty(),
        project_options,
        linked_project_unavailable: reference.is_some() && linked.is_none(),
        linked,
    }))
}

async fn attach_reference(
    State(runtime): State<Option<Arc<Runtime>>>,
    headers: HeaderMap,
    Path(expense_id): Path<Uuid>,
    Json(input): Json<AttachInput>,
) -> Result<Json<LinkedProject>, ApiError> {
    let runtime = require_runtime(runtime)?;
    let actor = authenticate_extension(&runtime.documents, &headers).await?;
    let claim = runtime.authorized_expense(&actor, expense_id).await?;
    if !runtime.can_update_claim(&actor, &claim).await? {
        return Err(api_error(
            StatusCode::FORBIDDEN,
            "updating this ExpenseClaim is forbidden",
        ));
    }
    if input.reference.version != 1 || input.expected_expense_version <= 0 {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "expected a version 1 project reference and a positive expense version",
        ));
    }
    let tenant = actor.tenant_id();
    let project = runtime
        .settings
        .project(tenant, input.reference)
        .ok_or_else(|| {
            api_error(
                StatusCode::NOT_FOUND,
                "GIS project is not mapped for this tenant",
            )
        })?;

    let mut tx = runtime.scoped(tenant).await?;
    // Serialize link writes with native ExpenseClaim edits and workflow transitions without
    // updating the document or reaching the accounting ledger.
    let row: Option<(i64, String, Option<String>)> = sqlx::query_as(
        "SELECT version, status, workflow_state FROM ovf.document
         WHERE tenant_id = $1 AND id = $2 AND app = 'erp_core' AND doctype = 'ExpenseClaim'
         FOR UPDATE",
    )
    .bind(tenant)
    .bind(expense_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(storage_error)?;
    let (version, status, workflow) =
        row.ok_or_else(|| api_error(StatusCode::NOT_FOUND, "ExpenseClaim not found"))?;
    if status != DRAFT
        || workflow.as_deref() != Some(DRAFT)
        || version != input.expected_expense_version
    {
        return Err(api_error(
            StatusCode::CONFLICT,
            "ExpenseClaim is no longer the selected draft version",
        ));
    }
    match load_reference(&mut tx, tenant, expense_id).await? {
        Some(existing) if existing != input.reference => {
            return Err(api_error(
                StatusCode::CONFLICT,
                "the ExpenseClaim already has a different GIS reference",
            ));
        }
        Some(_) => {}
        None => {
            sqlx::query(
                "INSERT INTO ovf.expense_gis_reference
                    (tenant_id, expense_id, gis_organization_id, gis_project_id, linked_by)
                 VALUES ($1, $2, $3, $4, $5)",
            )
            .bind(tenant)
            .bind(expense_id)
            .bind(input.reference.organization_id)
            .bind(input.reference.project_id)
            .bind(actor.user_id())
            .execute(&mut *tx)
            .await
            .map_err(storage_error)?;
        }
    }
    tx.commit().await.map_err(storage_error)?;
    Ok(Json(runtime.settings.link(project)))
}

pub(super) fn router(runtime: Option<Arc<Runtime>>) -> Router {
    Router::new()
        .route(
            ROUTE,
            get(get_reference)
                .put(attach_reference)
                .layer(DefaultBodyLimit::max(1024)),
        )
        .with_state(runtime)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_require_exact_origin_and_tenant_project_mapping() {
        let tenant = Uuid::new_v4();
        let reference = ProjectReference::v1(Uuid::new_v4(), Uuid::new_v4());
        let mapping = json!({
            "tenant_id": tenant,
            "project": { "reference": reference, "label": "Dự án thử" }
        });
        let projects = json!([mapping]).to_string();
        let settings = Settings::parse("https://gis.example.org", &projects).unwrap();
        let linked = settings.link(settings.project(tenant, reference).unwrap());
        assert_eq!(
            linked.open_url,
            format!(
                "https://gis.example.org/app/organizations/{}/projects/{}/map",
                reference.organization_id, reference.project_id
            )
        );
        assert!(settings.project(Uuid::new_v4(), reference).is_none());
        let duplicate = json!([mapping, mapping]).to_string();
        assert!(Settings::parse("https://gis.example.org", &duplicate).is_err());
        for invalid in [
            "http://gis.example.org",
            "https://localhost:8000",
            "https://a@b.example.org",
            "https://gis.example.org/some/path",
            "https://gis.example.org?project=1",
            "https://gis.example.org#hint",
        ] {
            assert!(Settings::parse(invalid, &projects).is_err(), "{invalid}");
        }
    }
}
