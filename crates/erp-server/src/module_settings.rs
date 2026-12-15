//! The host chooses installed modules. Only the tenant admin edits the company
//! subset. Personal shortcuts never accept a user identifier from a client.
use super::*;
use ovf_accounting::modules::{Modules, Update};

#[derive(Clone)]
struct Settings {
    accounting: AccountingState,
    installed: Arc<[String]>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Enabled {
    version: i64,
    enabled: Vec<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pins {
    version: i64,
    pins: Vec<String>,
}

async fn settings(
    state: Settings,
    headers: HeaderMap,
    query: CompanyQuery,
    change: Option<Update>,
) -> Result<Json<Modules>, ApiError> {
    let rt = require_accounting(&state.accounting)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    let mut companies = headers.get_all("x-ovf-company").iter();
    if companies
        .next()
        .is_some_and(|v| v.to_str().ok().map(str::trim) != Some(query.company.trim()))
        || companies.next().is_some()
    {
        return Err(map_accounting_error(AccountingError::Denied));
    }
    rt.service
        .module_settings(&actor, &query.company, &state.installed, change)
        .await
        .map(Json)
        .map_err(map_accounting_error)
}

async fn read(
    State(state): State<Settings>,
    headers: HeaderMap,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Modules>, ApiError> {
    settings(state, headers, q, None).await
}
async fn enable(
    State(state): State<Settings>,
    headers: HeaderMap,
    Query(q): Query<CompanyQuery>,
    Json(body): Json<Enabled>,
) -> Result<Json<Modules>, ApiError> {
    settings(
        state,
        headers,
        q,
        Some(Update::Enabled(body.version, body.enabled)),
    )
    .await
}
async fn pin(
    State(state): State<Settings>,
    headers: HeaderMap,
    Query(q): Query<CompanyQuery>,
    Json(body): Json<Pins>,
) -> Result<Json<Modules>, ApiError> {
    settings(
        state,
        headers,
        q,
        Some(Update::Pins(body.version, body.pins)),
    )
    .await
}

pub(super) fn router(accounting: AccountingState, apps: &Apps) -> Router {
    let installed: Vec<String> =
        serde_json::from_value(json!(apps)).expect("BusinessApp serializes as stable module IDs");
    Router::new()
        .route("/api/erp/modules", get(read).put(enable))
        .route("/api/erp/module-pins", axum::routing::put(pin))
        .layer(DefaultBodyLimit::max(VALIDATE_BODY_LIMIT))
        .with_state(Settings {
            accounting,
            installed: installed.into(),
        })
}
