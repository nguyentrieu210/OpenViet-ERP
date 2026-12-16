mod overview;

use crate::{authenticate_extension, gis_reference, map_accounting_error};
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post, put},
    Json, Router,
};
use hmac::{Hmac, Mac};
use ovf_accounting::{
    survey::{
        ProjectExpenseReport, RegisterSurveyExpense, SurveyEvent, SurveyEventReceipt,
        SurveyExpense, SurveyExpenseAction, SurveyExpenseList, SurveyExpenseService,
    },
    AccountingAuthorizer, PgAccountingStore,
};
use ovf_server::{ApiError, DocumentRuntime};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::Sha256;
use std::{
    collections::{BTreeMap, BTreeSet},
    env,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const MAX_EVENT_BYTES: usize = 4096;
const MAX_REQUEST_BYTES: usize = 8192;
const MAX_CLOCK_SKEW_SECONDS: u64 = 300;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OverviewPoint {
    tenant_id: Uuid,
    organization_id: Uuid,
    project_id: Uuid,
    longitude: f64,
    latitude: f64,
}

#[derive(Serialize)]
struct ProjectView {
    project_id: Uuid,
    organization_id: Uuid,
    label: String,
    open_url: String,
    longitude: Option<f64>,
    latitude: Option<f64>,
}

#[derive(Serialize)]
struct ProjectList<'a> {
    projects: Vec<&'a ProjectView>,
    overview: Option<overview::Overview>,
}

pub(super) struct Runtime {
    service: SurveyExpenseService,
    accounting: crate::AccountingRuntime,
    documents: DocumentRuntime,
    signing_key: Vec<u8>,
    source_owners: BTreeMap<Uuid, Uuid>,
    projects: BTreeMap<(Uuid, Uuid), ProjectView>,
}

pub(super) fn secret_from_env() -> Result<Option<Vec<u8>>, Box<dyn std::error::Error>> {
    match env::var("ERP_SURVEY_COMPLETION_HMAC_KEY") {
        Err(env::VarError::NotPresent) => Ok(None),
        Ok(key) if key.is_empty() => Ok(None),
        Ok(key) if (32..=256).contains(&key.len()) && key.trim() == key => {
            Ok(Some(key.into_bytes()))
        }
        _ => Err("ERP_SURVEY_COMPLETION_HMAC_KEY must contain 32..=256 UTF-8 bytes without surrounding whitespace".into()),
    }
}

impl Runtime {
    pub(super) fn configured(
        signing_key: Vec<u8>,
        gis: Option<&gis_reference::Runtime>,
        documents: DocumentRuntime,
        store: Arc<PgAccountingStore>,
        authorizer: Arc<AccountingAuthorizer>,
    ) -> Result<Arc<Self>, Box<dyn std::error::Error>> {
        let gis = gis.ok_or("survey settlement requires ERP_GIS_ORIGIN and ERP_GIS_PROJECTS")?;
        let points = env::var("ERP_SURVEY_OVERVIEW_POINTS").unwrap_or_default();
        if points.len() > 65_536 {
            return Err("ERP_SURVEY_OVERVIEW_POINTS exceeds 65536 bytes".into());
        }
        let points: Vec<OverviewPoint> = if points.trim().is_empty() {
            Vec::new()
        } else {
            serde_json::from_str(&points)?
        };
        let mut source_owners = BTreeMap::new();
        let mut projects = BTreeMap::new();
        for project in gis.mapped_projects() {
            if source_owners.insert(project.organization_id, project.tenant_id)
                .is_some_and(|previous| previous != project.tenant_id)
            {
                return Err("survey settlement requires one ERP tenant per mapped GIS organization".into());
            }
            if projects.insert((project.tenant_id, project.project_id), ProjectView {
                project_id: project.project_id,
                organization_id: project.organization_id,
                label: project.label,
                open_url: project.open_url,
                longitude: None,
                latitude: None,
            }).is_some() {
                return Err("survey settlement requires unique project UUIDs within each mapped ERP tenant".into());
            }
        }
        if projects.is_empty() {
            return Err("survey settlement requires at least one mapped GIS project".into());
        }
        let mut seen = BTreeSet::new();
        for point in points {
            let Some(project) = projects.get_mut(&(point.tenant_id, point.project_id)) else {
                return Err("survey overview point does not match an enabled tenant/project mapping".into());
            };
            if point.organization_id != project.organization_id
                || !(-180.0..=180.0).contains(&point.longitude)
                || !(-90.0..=90.0).contains(&point.latitude)
                || !seen.insert((point.tenant_id, point.project_id))
            {
                return Err("invalid or duplicate survey overview point".into());
            }
            project.longitude = Some(point.longitude);
            project.latitude = Some(point.latitude);
        }
        Ok(Arc::new(Self {
            accounting: crate::AccountingRuntime {
                service: Arc::new(ovf_accounting::AccountingService::new(authorizer.clone(), store.clone())),
                documents: documents.clone(),
            },
            service: SurveyExpenseService::new(authorizer, store),
            documents,
            signing_key,
            source_owners,
            projects,
        }))
    }

    fn project(&self, tenant: Uuid, project_id: Uuid) -> Result<&ProjectView, ApiError> {
        self.projects.get(&(tenant, project_id)).ok_or_else(|| {
            api_error(StatusCode::NOT_FOUND, "not_found", "survey project not found")
        })
    }
}

fn api_error(status: StatusCode, error: &str, message: &str) -> ApiError {
    ApiError(status, json!({"error":error,"message":message}))
}

fn require(runtime: &Option<Arc<Runtime>>) -> Result<&Runtime, ApiError> {
    runtime.as_deref().ok_or_else(|| {
        api_error(StatusCode::SERVICE_UNAVAILABLE, "survey_unavailable", "survey settlement is not configured")
    })
}

fn single_header<'a>(headers: &'a HeaderMap, name: &'static str) -> Option<&'a str> {
    let mut all = headers.get_all(name).iter();
    let first = all.next()?.to_str().ok()?;
    if all.next().is_some() {
        return None;
    }
    Some(first)
}

fn verify_event(headers: &HeaderMap, body: &[u8], key: &[u8], now: u64) -> Option<()> {
    let stamp = single_header(headers, "x-ovf-timestamp")?;
    let seconds = stamp.parse::<u64>().ok()?;
    if seconds.to_string() != stamp || now.abs_diff(seconds) > MAX_CLOCK_SKEW_SECONDS {
        return None;
    }
    let signature = single_header(headers, "x-ovf-signature")?.strip_prefix("sha256=")?;
    if signature.len() != 64 || !signature.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return None;
    }
    let mut tag = [0; 32];
    hex::decode_to_slice(signature, &mut tag).ok()?;
    let mut mac = Hmac::<Sha256>::new_from_slice(key).ok()?;
    mac.update(stamp.as_bytes());
    mac.update(b".");
    mac.update(body);
    mac.verify_slice(&tag).ok()
}

async fn receive(
    State(state): State<Option<Arc<Runtime>>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<SurveyEventReceipt>, ApiError> {
    let rt = require(&state)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_| {
        api_error(StatusCode::INTERNAL_SERVER_ERROR, "clock_error", "invalid server clock")
    })?.as_secs();
    verify_event(&headers, &body, &rt.signing_key, now).ok_or_else(|| {
        api_error(StatusCode::UNAUTHORIZED, "invalid_signature", "invalid survey event authentication")
    })?;
    let event: SurveyEvent = serde_json::from_slice(&body).map_err(|_| {
        api_error(StatusCode::BAD_REQUEST, "invalid_event", "invalid GIS survey event envelope")
    })?;
    event.validate().map_err(map_accounting_error)?;
    let tenant = *rt.source_owners.get(&event.source_tenant_id).ok_or_else(|| {
        api_error(StatusCode::FORBIDDEN, "forbidden", "survey event source is not allowed")
    })?;
    Ok(Json(rt.service.receive_verified(tenant, event).await.map_err(map_accounting_error)?))
}

async fn register(
    State(state): State<Option<Arc<Runtime>>>,
    Path(assignment): Path<Uuid>,
    headers: HeaderMap,
    Json(input): Json<RegisterSurveyExpense>,
) -> Result<Json<SurveyExpense>, ApiError> {
    let rt = require(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    let project = rt.project(actor.tenant_id(), input.project_id)?;
    if project.organization_id != input.source_tenant_id {
        return Err(api_error(StatusCode::NOT_FOUND, "not_found", "survey project not found"));
    }
    crate::module_guard::check(&rt.accounting, &actor, Some(&input.company_code), &["gis-expenses"]).await?;
    Ok(Json(rt.service.register(&actor, assignment, input).await.map_err(map_accounting_error)?))
}

async fn get_claim(
    State(state): State<Option<Arc<Runtime>>>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
) -> Result<Json<SurveyExpense>, ApiError> {
    let rt = require(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    let claim = rt.service.get(&actor, id).await.map_err(map_accounting_error)?;
    Ok(Json(claim))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ActionRequest {
    action: SurveyExpenseAction,
    expected_version: i64,
}

async fn act(
    State(state): State<Option<Arc<Runtime>>>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
    Json(input): Json<ActionRequest>,
) -> Result<Json<SurveyExpense>, ApiError> {
    let rt = require(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    let claim = rt.service.get(&actor, id).await.map_err(map_accounting_error)?;
    let modules: &[&str] = if matches!(input.action, SurveyExpenseAction::ApproveLevelTwo) {
        &["gis-expenses", "accounting"]
    } else {
        &["gis-expenses"]
    };
    crate::module_guard::check(&rt.accounting, &actor, Some(&claim.company_code), modules).await?;
    Ok(Json(rt.service.act(&actor, id, input.action, input.expected_version).await.map_err(map_accounting_error)?))
}

#[derive(Deserialize)]
struct CompanyQuery {
    company: String,
}

#[derive(Deserialize)]
struct ProjectQuery {
    project_id: Uuid,
    company: String,
    before: Option<Uuid>,
}

async fn projects(
    State(state): State<Option<Arc<Runtime>>>,
    Query(query): Query<CompanyQuery>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let rt = require(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    rt.service.authorize_project_report(&actor, &query.company).await.map_err(map_accounting_error)?;
    let mut projects: Vec<_> = rt.projects.iter().filter_map(|((tenant, _), project)| {
        (*tenant == actor.tenant_id()).then_some(project)
    }).collect();
    projects.sort_by(|a, b| (&a.label, a.project_id).cmp(&(&b.label, b.project_id)));
    // Only authorized points may affect the map extent, axes or markers.
    let overview = overview::project(projects.iter().filter_map(|p| {
        Some((p.project_id, p.longitude?, p.latitude?))
    }));
    Ok(Json(json!(ProjectList { projects, overview })))
}

async fn list(
    State(state): State<Option<Arc<Runtime>>>,
    Query(query): Query<ProjectQuery>,
    headers: HeaderMap,
) -> Result<Json<SurveyExpenseList>, ApiError> {
    let rt = require(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    rt.project(actor.tenant_id(), query.project_id)?;
    Ok(Json(rt.service.list(&actor, &query.company, query.project_id, query.before).await.map_err(map_accounting_error)?))
}

async fn report(
    State(state): State<Option<Arc<Runtime>>>,
    Query(query): Query<ProjectQuery>,
    headers: HeaderMap,
) -> Result<Json<ProjectExpenseReport>, ApiError> {
    let rt = require(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    rt.project(actor.tenant_id(), query.project_id)?;
    Ok(Json(rt.service.report(&actor, &query.company, query.project_id).await.map_err(map_accounting_error)?))
}

pub(super) fn router(runtime: Option<Arc<Runtime>>) -> Router {
    Router::new()
        .route("/api/erp/survey-expenses", get(list))
        .route("/api/erp/survey-expenses/projects", get(projects))
        .route("/api/erp/survey-expenses/report", get(report))
        .route("/api/erp/survey-expenses/{id}", get(get_claim))
        .route("/api/erp/survey-expenses/assignments/{assignment_id}", put(register).layer(DefaultBodyLimit::max(MAX_REQUEST_BYTES)))
        .route("/api/erp/survey-expenses/{id}/actions", post(act).layer(DefaultBodyLimit::max(MAX_REQUEST_BYTES)))
        .route("/api/erp/integrations/survey-events", post(receive).layer(DefaultBodyLimit::max(MAX_EVENT_BYTES)))
        .with_state(runtime)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_hmac_body_and_time_with_one_header_per_field() {
        let secret = b"isolated-test-key-with-more-than-32-bytes";
        let raw = br#"{"version":1}"#;
        let mut mac = Hmac::<Sha256>::new_from_slice(secret).unwrap();
        mac.update(b"2500.");
        mac.update(raw);
        let mut headers = HeaderMap::new();
        headers.insert("x-ovf-timestamp", "2500".parse().unwrap());
        headers.insert("x-ovf-signature", format!("sha256={}", hex::encode(mac.finalize().into_bytes())).parse().unwrap());
        assert!(verify_event(&headers, raw, secret, 2800).is_some());
        assert!(verify_event(&headers, raw, secret, 2801).is_none());
        assert!(verify_event(&headers, br#"{ "version":1}"#, secret, 2500).is_none());
        assert!(verify_event(&headers, raw, b"wrong-directional-key", 2500).is_none());
        headers.append("x-ovf-timestamp", "2500".parse().unwrap());
        assert!(verify_event(&headers, raw, secret, 2500).is_none());
    }
}
