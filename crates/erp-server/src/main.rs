mod document_rules;
mod optional_approval;
mod relations;
mod business_apps;
mod module_guard;
mod module_settings;
mod inventory;
mod gis_reference;
mod office_signing;
mod survey_expenses;

use axum::{
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    middleware,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use business_apps::{build_erp_registry, resolve_apps, Apps, BusinessApp};
use chrono::NaiveDate;
use ovf_accounting::{
    account_ledger_to_csv, trial_balance_to_csv, AccountingAuthorizer, AccountingError,
    AccountingService, CreateAccountInput, CreateJournalInput, MemoryAccountingStore,
    PgAccountingStore,
};
use ovf_core::AppRegistry;
use ovf_engine::{
    CedarAuthorizer, DocumentService, MemoryDocumentStore, PgDocumentStore, Principal,
};
use ovf_server::{
    bind_addr_from_env, build_plugin_runtime, build_router_with_rate_limit,
    cors::{cors_middleware, CorsConfig},
    init_blob_store, init_verifier, maybe_spawn_outbox_worker,
    rate_limit::{rate_limit_middleware, RateLimiter},
    runtime_mode_from_env,
    shutdown_signal, validate_production_config,
    ApiError, AppState, DocumentRuntime, VALIDATE_BODY_LIMIT, WRITE_BODY_LIMIT,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{env, sync::Arc};
use uuid::Uuid;

#[derive(Clone)]
struct AccountingRuntime {
    service: Arc<AccountingService>,
    documents: DocumentRuntime,
}

#[derive(Clone)]
struct AccountingState {
    runtime: Option<AccountingRuntime>,
}

use ovf_server::authenticate as authenticate_extension;
mod company_scope;

fn map_accounting_error(err: AccountingError) -> ApiError {
    match err {
        AccountingError::Denied => ApiError(
            StatusCode::FORBIDDEN,
            json!({"error": "forbidden", "message": "access denied"}),
        ),
        AccountingError::NotFound => ApiError(
            StatusCode::NOT_FOUND,
            json!({"error": "not_found", "message": "accounting resource not found"}),
        ),
        AccountingError::Validation(msg) => ApiError(
            StatusCode::UNPROCESSABLE_ENTITY,
            json!({"error": "validation_failed", "message": msg}),
        ),
        AccountingError::Conflict(msg) => ApiError(
            StatusCode::CONFLICT,
            json!({"error": "conflict", "message": msg}),
        ),
        AccountingError::BadRequest(msg) => ApiError(
            StatusCode::BAD_REQUEST,
            json!({"error": "bad_request", "message": msg}),
        ),
        AccountingError::Internal(_)
        | AccountingError::Db(_)
        | AccountingError::Migration(_) => ApiError(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({"error": "internal_error", "message": "internal server error"}),
        ),
    }
}

fn require_accounting(state: &AccountingState) -> Result<&AccountingRuntime, ApiError> {
    state.runtime.as_ref().ok_or_else(|| {
        ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            json!({
                "error": "accounting_unavailable",
                "message": "Configure OVF_OIDC_JWKS_URL (or OVF_AUTH_SECRET) and DATABASE_URL (or OVF_DEV_MEMORY_STORE=1) to enable accounting APIs."
            }),
        )
    })
}

#[derive(Debug, Deserialize)]
struct CompanyQuery {
    company: String,
}

async fn list_accounts(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Vec<ovf_accounting::Account>>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    let rows = rt
        .service
        .list_accounts(&actor, &q.company)
        .await
        .map_err(map_accounting_error)?;
    Ok(Json(rows))
}

async fn create_account(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Json(input): Json<CreateAccountInput>,
) -> Result<(StatusCode, Json<ovf_accounting::Account>), ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    module_guard::check(rt, &actor, Some(&input.company_code), &["accounting"]).await?;
    let acct = rt
        .service
        .create_account(&actor, input)
        .await
        .map_err(map_accounting_error)?;
    Ok((StatusCode::CREATED, Json(acct)))
}

async fn list_journals(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Vec<ovf_accounting::JournalEntry>>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    let rows = rt
        .service
        .list_journals(&actor, &q.company)
        .await
        .map_err(map_accounting_error)?;
    Ok(Json(rows))
}

// Reconcile a lost posting receipt even when it is outside the last 100 entries.
// The typed service checks both the tenant and the current company grant.
async fn read_journal(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(q): Query<CompanyQuery>,
) -> Result<Response, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    let journal = rt
        .service
        .read_journal(&actor, &q.company, id)
        .await
        .map_err(map_accounting_error)?;
    Ok(([(header::CACHE_CONTROL, "private, no-store")], Json(journal)).into_response())
}

async fn create_journal(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Json(input): Json<CreateJournalInput>,
) -> Result<(StatusCode, Json<ovf_accounting::JournalEntry>), ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    module_guard::check(rt, &actor, Some(&input.company_code), &["accounting"]).await?;
    let idempotency_key = headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    inventory::journal::check_manual(idempotency_key.as_deref(), &input.memo)?;
    let entry = rt
        .service
        .create_journal_draft(&actor, input, idempotency_key)
        .await
        .map_err(map_accounting_error)?;
    Ok((StatusCode::CREATED, Json(entry)))
}

#[derive(Debug, Deserialize)]
struct PostJournalRequest {
    company_code: String,
    expected_version: i64,
}

async fn post_journal(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<PostJournalRequest>,
) -> Result<Json<ovf_accounting::JournalEntry>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    module_guard::check(rt, &actor, Some(&body.company_code), &["accounting"]).await?;
    inventory::journal::check_post(rt, &actor, &body.company_code, id).await?;
    let posted = rt
        .service
        .post_journal(&actor, &body.company_code, id, body.expected_version)
        .await
        .map_err(map_accounting_error)?;
    Ok(Json(posted))
}

#[derive(Debug, Deserialize)]
struct ReverseJournalRequest {
    company_code: String,
    expected_version: i64,
    reversal_date: NaiveDate,
    reason: String,
}

async fn reverse_journal(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<ReverseJournalRequest>,
) -> Result<Json<Value>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    module_guard::check(rt, &actor, Some(&body.company_code), &["accounting"]).await?;
    let idempotency_key = headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    inventory::journal::check_manual(idempotency_key.as_deref(), "")?;
    let (original, reversal) = rt
        .service
        .reverse_journal(
            &actor,
            &body.company_code,
            id,
            body.expected_version,
            body.reversal_date,
            &body.reason,
            idempotency_key,
        )
        .await
        .map_err(map_accounting_error)?;
    Ok(Json(json!({ "original": original, "reversal": reversal })))
}

#[derive(Debug, Deserialize)]
struct TrialBalanceQuery {
    company: String,
    as_of: Option<NaiveDate>,
    format: Option<String>,
}

fn csv_response(filename: &str, body: String) -> Response {
    let mut resp = (StatusCode::OK, body).into_response();
    resp.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/csv; charset=utf-8"),
    );
    if let Ok(val) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
        resp.headers_mut().insert(header::CONTENT_DISPOSITION, val);
    }
    resp
}

#[derive(Deserialize)]
struct FinancialQuery {
    company: String,
    currency: String,
    from: NaiveDate,
    to: NaiveDate,
}

use ovf_accounting::company::{Change, Company, GroupReport, Period, Worksheet};

async fn list_companies(
    State(state): State<AccountingState>,
    headers: HeaderMap,
) -> Result<Json<Vec<Company>>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    rt.service
        .companies(&actor)
        .await
        .map(Json)
        .map_err(map_accounting_error)
}

async fn save_company(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Json(change): Json<Change>,
) -> Result<Json<Company>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    rt.service
        .save_company(&actor, change)
        .await
        .map(Json)
        .map_err(map_accounting_error)
}

async fn group_report(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Query(period): Query<Period>,
) -> Result<Json<GroupReport>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    rt.service
        .group_report(&actor, period, None)
        .await
        .map(Json)
        .map_err(map_accounting_error)
}

async fn save_group(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Query(period): Query<Period>,
    Json(sheet): Json<Worksheet>,
) -> Result<Json<GroupReport>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    module_guard::check(rt, &actor, Some(&period.company), &["accounting"]).await?;
    rt.service
        .group_report(&actor, period, Some(sheet))
        .await
        .map(Json)
        .map_err(map_accounting_error)
}

async fn report_financial(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Query(q): Query<FinancialQuery>,
) -> Result<Json<ovf_accounting::financial::FinancialReport>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    rt.service
        .financial_report(&actor, &q.company, &q.currency, q.from, q.to)
        .await
        .map(Json)
        .map_err(map_accounting_error)
}

async fn report_trial_balance(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Query(q): Query<TrialBalanceQuery>,
) -> Result<Response, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    let report = rt
        .service
        .trial_balance_report(&actor, &q.company, q.as_of)
        .await
        .map_err(map_accounting_error)?;
    if q.format.as_deref() == Some("csv") {
        let csv = trial_balance_to_csv(&report);
        Ok(csv_response("trial-balance.csv", csv))
    } else {
        Ok(Json(report).into_response())
    }
}

#[derive(Debug, Deserialize)]
struct AccountLedgerQuery {
    company: String,
    account: String,
    from: Option<NaiveDate>,
    to: Option<NaiveDate>,
    format: Option<String>,
}

async fn report_account_ledger(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Query(q): Query<AccountLedgerQuery>,
) -> Result<Response, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    let report = rt
        .service
        .account_ledger_report(&actor, &q.company, &q.account, q.from, q.to)
        .await
        .map_err(map_accounting_error)?;
    if q.format.as_deref() == Some("csv") {
        let csv = account_ledger_to_csv(&report);
        Ok(csv_response("account-ledger.csv", csv))
    } else {
        Ok(Json(report).into_response())
    }
}

fn build_accounting_router(state: AccountingState) -> Router {
    Router::new()
        .route(
            "/api/accounting/accounts",
            get(list_accounts)
                .post(create_account)
                .layer(DefaultBodyLimit::max(VALIDATE_BODY_LIMIT)),
        )
        .route(
            "/api/accounting/journals",
            get(list_journals)
                .post(create_journal)
                .layer(DefaultBodyLimit::max(WRITE_BODY_LIMIT)),
        )
        .route("/api/accounting/journals/{id}", get(read_journal))
        .route(
            "/api/accounting/journals/{id}/post",
            post(post_journal).layer(DefaultBodyLimit::max(VALIDATE_BODY_LIMIT)),
        )
        .route(
            "/api/accounting/journals/{id}/reverse",
            post(reverse_journal).layer(DefaultBodyLimit::max(VALIDATE_BODY_LIMIT)),
        )
        .route("/api/accounting/reports/trial-balance", get(report_trial_balance))
        .route("/api/accounting/reports/group", get(group_report).post(save_group).layer(DefaultBodyLimit::max(WRITE_BODY_LIMIT)))
        .route("/api/accounting/reports/financial", get(report_financial))
        .route("/api/accounting/reports/ledger", get(report_account_ledger))
        .with_state(state)
}

fn build_erp_router(
    apps: Apps,
    fw_state: AppState,
    acc_state: AccountingState,
    gis: Option<Arc<gis_reference::Runtime>>,
    survey: Option<Arc<survey_expenses::Runtime>>,
    signing: Option<Arc<office_signing::Runtime>>,
    limiter: RateLimiter,
) -> Router {
    let guard_runtime = acc_state.runtime.clone();
    let registry = fw_state.registry.clone();
    let inventory_runtime = fw_state.documents.clone();
    // Disable the inner Framework quota. Apply one shared quota to the complete API.
    let mut router = build_router_with_rate_limit(fw_state, 0)
        .route_layer(middleware::from_fn_with_state(
            registry,
            business_apps::office_lifecycle,
        ));
    if apps.contains(&BusinessApp::Inventory) {
        router = router.merge(inventory::router(inventory_runtime));
    }
    if apps.contains(&BusinessApp::DigitalOffice) {
        let routes = office_signing::router(signing, router.clone());
        router = router.merge(routes);
    }
    if apps.contains(&BusinessApp::GisExpenses) {
        router = router.merge(gis_reference::router(gis));
    }
    if let Some(rt) = acc_state.runtime.clone() {
        router = router.route_layer(middleware::from_fn_with_state(rt,company_scope::partition));
    }
    router = router.merge(company_scope::router(acc_state.clone()));
    router = router.merge(module_settings::router(acc_state.clone(), &apps));
    if apps.contains(&BusinessApp::Accounting) {
        if apps.contains(&BusinessApp::Inventory) {
            router = router.merge(inventory::journal::router(acc_state.clone()));
        }
        router = router.merge(build_accounting_router(acc_state));
    }
    if apps.contains(&BusinessApp::GisExpenses) && apps.contains(&BusinessApp::Accounting) {
        router = router.merge(survey_expenses::router(survey));
    }
    if let Some(rt) = guard_runtime {
        router = router.route_layer(middleware::from_fn_with_state(rt, module_guard::authorize));
    }
    router
        .route("/api/erp/apps", get(move || async move { Json(apps) }))
        .layer(middleware::from_fn_with_state(
            limiter,
            rate_limit_middleware,
        ))
        .layer(middleware::from_fn_with_state(
            CorsConfig::from_env(),
            cors_middleware,
        ))
}

#[derive(Default)]
struct ErpRuntimes {
    signing: Option<Arc<office_signing::Runtime>>,
    documents: Option<DocumentRuntime>,
    accounting: Option<AccountingRuntime>,
    gis: Option<Arc<gis_reference::Runtime>>,
    survey: Option<Arc<survey_expenses::Runtime>>,
}

async fn init_runtimes(
    registry: Arc<AppRegistry>,
    apps: &Apps,
) -> Result<ErpRuntimes, Box<dyn std::error::Error>> {
    let survey_key = survey_expenses::secret_from_env()?;
    let accounting = apps.contains(&BusinessApp::Accounting);
    let gis_enabled = apps.contains(&BusinessApp::GisExpenses);
    if survey_key.is_some() && !(gis_enabled && accounting) {
        return Err("survey settlement requires gis-expenses and accounting in ERP_APPS".into());
    }
    let Some((verifier, auth_mode)) = init_verifier()? else {
        if survey_key.is_some() {
            return Err("survey settlement requires authenticated ERP runtime".into());
        }
        return Ok(ErpRuntimes::default());
    };
    let doc_authz = Arc::new(CedarAuthorizer::new()?.require_app_role("payroll", "payroll"));
    let acc_authz = Arc::new(AccountingAuthorizer::new()?);
    let (blobs, blob_backend) = init_blob_store()?;
    let mode = runtime_mode_from_env();
    let allow_staging_auth = env::var("OVF_ALLOW_HS256_IN_PROD").as_deref() == Ok("1");

    let db_url = env::var("DATABASE_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if let Some(db_url) = db_url {
        validate_production_config(&mode, auth_mode, "postgres", blob_backend, allow_staging_auth)
            .map_err(std::io::Error::other)?;
        let business = PgDocumentStore::connect(&db_url).await?
            .with_review_check(optional_approval::linked_cost)
            .with_submitted_rule(inventory::STOCK_RULE).with_related_rules(relations::RULES)
            .with_references(business_apps::reference_catalog()?);
        let doc_store = Arc::new(match env::var("ERP_DIRECTORY_URL") {
            Ok(url) => business.with_directory(&url).await?,
            Err(env::VarError::NotPresent) => business,
            Err(error) => return Err(error.into()),
        });
        let migrate = env::var("OVF_AUTO_MIGRATE").as_deref() == Ok("1");
        if migrate {
            doc_store.migrate().await?;
        }
        // The ERP company directory also partitions HR, inventory and commercial documents.
        let acc_store = Arc::new(PgAccountingStore::connect(&db_url).await?);
        if migrate { acc_store.migrate().await?; }
        let documents = DocumentRuntime {
            service: Arc::new(
                document_rules::configure(DocumentService::new(registry, doc_authz.clone(), doc_store.clone()))
                    .with_blobs(blobs),
            ),
            verifier: verifier.clone(),
            backend: "postgres",
            auth_mode,
        };
        let signing = if apps.contains(&BusinessApp::DigitalOffice) {
            office_signing::Runtime::postgres(documents.clone(), doc_store.pool().clone(), migrate).await?
        } else {
            None
        };
        let gis = if gis_enabled {
            gis_reference::Runtime::configured(&documents, doc_store, doc_authz, migrate).await?
        } else {
            None
        };
        let survey = survey_key
            .map(|key| survey_expenses::Runtime::configured(
                key, gis.as_deref(), documents.clone(), acc_store.clone(), acc_authz.clone(),
            ))
            .transpose()?;
        return Ok(ErpRuntimes {
            documents: Some(documents.clone()),
            signing,
            accounting: Some(AccountingRuntime {
                service: Arc::new(AccountingService::new(acc_authz, acc_store)),
                documents,
            }),
            gis,
            survey,
        });
    }

    if survey_key.is_some() {
        return Err("survey settlement requires PostgreSQL".into());
    }
    if env::var("OVF_DEV_MEMORY_STORE").as_deref() == Ok("1") {
        validate_production_config(&mode, auth_mode, "memory", blob_backend, allow_staging_auth)
            .map_err(std::io::Error::other)?;
        eprintln!(
            "WARNING: OVF_DEV_MEMORY_STORE=1 enabled — ERP documents and accounting ledger are stored in ephemeral memory only."
        );
        let documents = DocumentRuntime {
            service: Arc::new(
                document_rules::configure(DocumentService::new(
                    registry, doc_authz,
                    Arc::new(MemoryDocumentStore::new()
                        .with_submitted_rule(inventory::STOCK_RULE)
                        .with_related_rules(relations::RULES)
                        .with_references(business_apps::reference_catalog()?)),
                ))
                    .with_blobs(blobs),
            ),
            verifier,
            backend: "memory",
            auth_mode,
        };
        return Ok(ErpRuntimes {
            documents: Some(documents.clone()),
            signing: Some(office_signing::Runtime::memory(documents.clone())?),
            accounting: Some(AccountingRuntime {
                service: Arc::new(AccountingService::new(
                    acc_authz,
                    Arc::new(MemoryAccountingStore::new()),
                )),
                documents,
            }),
            gis: None,
            survey: None,
        });
    }

    Ok(ErpRuntimes::default())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let setting = env::var_os("ERP_APPS")
        .map(|value| value.into_string().map_err(|_| "ERP_APPS must be UTF-8"))
        .transpose()?;
    let apps = resolve_apps(setting.as_deref())?;
    let registry = Arc::new(build_erp_registry(&apps)?);
    let plugins = Arc::new(build_plugin_runtime()?);
    let ErpRuntimes { documents, accounting, gis, survey, signing } = init_runtimes(registry.clone(), &apps).await?;
    let backend = documents.as_ref().map_or("disabled", |d| d.backend);
    let auth_mode = documents.as_ref().map_or("disabled", |d| d.auth_mode);

    let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
    let worker_handle = documents
        .as_ref()
        .and_then(|d| maybe_spawn_outbox_worker(d.service.clone(), shutdown_rx));

    let app = build_erp_router(
        apps,
        AppState {
            platform: "OpenVietERP",
            registry,
            plugins,
            documents,
        },
        AccountingState {
            runtime: accounting,
        },
        gis,
        survey,
        signing,
        RateLimiter::from_env(),
    );

    let bind_addr = bind_addr_from_env();
    let mode = runtime_mode_from_env();
    let listener = tokio::net::TcpListener::bind(&bind_addr).await?;
    println!(
        "OpenVietERP API ({mode}, powered by OpenViet-Framework): http://{bind_addr} (storage: {backend}, auth: {auth_mode})"
    );
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            shutdown_signal().await;
            let _ = shutdown_tx.send(true);
        })
        .await?;
    if let Some(handle) = worker_handle {
        let _ = handle.await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        http::{Method, Request},
    };
    use http_body_util::BodyExt;
    use ovf_engine::{Hs256JwtVerifier, Role, DEFAULT_AUDIENCE, DEFAULT_ISSUER};
    use tower::ServiceExt;

    const TEST_SECRET: &[u8] = b"0123456789abcdef0123456789abcdef";

    fn authenticated_erp_app(limiter: RateLimiter) -> (Router, Hs256JwtVerifier) {
        with_apps(limiter, resolve_apps(None).unwrap())
    }

    fn with_apps(limiter: RateLimiter, apps: Apps) -> (Router, Hs256JwtVerifier) {
        let registry = Arc::new(build_erp_registry(&apps).unwrap());
        let plugins = Arc::new(build_plugin_runtime().unwrap());
        let verifier =
            Hs256JwtVerifier::new(TEST_SECRET, DEFAULT_ISSUER, DEFAULT_AUDIENCE).unwrap();
        let documents = DocumentRuntime {
            service: Arc::new(document_rules::configure(DocumentService::new(
                registry.clone(),
                Arc::new(CedarAuthorizer::new().unwrap().require_app_role("payroll", "payroll")),
                Arc::new(MemoryDocumentStore::new()
                    .with_submitted_rule(inventory::STOCK_RULE)
                    .with_related_rules(relations::RULES)
                    .with_references(business_apps::reference_catalog().unwrap())),
            ))),
            verifier: Arc::new(verifier.clone()),
            backend: "memory",
            auth_mode: "hs256_dev",
        };

        let signing = office_signing::Runtime::memory(documents.clone()).unwrap();
        let router = build_erp_router(
            apps,
            AppState {
                platform: "OpenVietERP",
                registry,
                plugins,
                documents: Some(documents.clone()),
            },
            AccountingState {
                runtime: Some(AccountingRuntime {
                    service: Arc::new(AccountingService::new(
                        Arc::new(AccountingAuthorizer::new().unwrap()),
                        Arc::new(MemoryAccountingStore::new()),
                    )),
                    documents,
                }),
            },
            None,
            None,
            Some(signing),
            limiter,
        );
        (router, verifier)
    }

    async fn json_body(response: Response) -> Value {
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&bytes).unwrap()
    }

    async fn text_body(response: Response) -> String {
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        String::from_utf8(bytes.to_vec()).unwrap()
    }

    mod digital_office;
    mod module_preferences;
    mod operations;

    #[tokio::test]
    async fn office_only_does_not_mount_the_financial_apis() {
        let apps = resolve_apps(Some("digital-office")).unwrap();
        let (app, _) = with_apps(RateLimiter::new(100), apps);
        for path in ["/api/accounting/accounts", "/api/erp/survey-expenses"] {
            let res = app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
            assert_eq!(res.status(), StatusCode::NOT_FOUND);
        }
        let res = app.oneshot(Request::get("/api/erp/apps").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(json_body(res).await, json!(["people", "digital-office"]));
    }

    #[tokio::test]
    async fn framework_and_erp_routes_share_one_request_quota() {
        let (app, verifier) = authenticated_erp_app(RateLimiter::new(2));
        let actor = Principal::from_verified(Uuid::new_v4(), "quota-fixture".into(), [Role::Admin])
            .unwrap();
        let token = verifier.issue_token(&actor, 300).unwrap();
        for (path, expected) in [
            ("/api/docs/erp_core/ExpenseClaim".to_owned(), StatusCode::OK),
            ("/api/accounting/accounts?company=OVF-VN".to_owned(), StatusCode::OK),
            (
                format!("/api/erp/expense-claims/{}/gis-reference", Uuid::new_v4()),
                StatusCode::TOO_MANY_REQUESTS,
            ),
            ("/api/health".to_owned(), StatusCode::OK),
        ] {
            let response = app
                .clone()
                .oneshot(
                    Request::get(path.as_str())
                        .header(header::AUTHORIZATION, format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), expected, "{path}");
            if expected == StatusCode::TOO_MANY_REQUESTS {
                assert_eq!(response.headers()[header::RETRY_AFTER], "60");
            }
        }
    }

    #[tokio::test]
    async fn erp_modules_accounting_reports_and_hrm_integration() {
        let (app, verifier) = authenticated_erp_app(RateLimiter::new(300));
        let tenant = Uuid::new_v4();

        let admin_token = verifier
            .issue_token(
                &Principal::from_verified(tenant, "cfo".into(), [Role::Admin]).unwrap(),
                300,
            )
            .unwrap();
        let editor_token = verifier
            .issue_token(
                &Principal::from_verified(tenant, "alice".into(), [Role::Editor]).unwrap(),
                300,
            )
            .unwrap();
        let approver_token = verifier
            .issue_token(
                &Principal::from_verified(tenant, "bob".into(), [Role::Approver]).unwrap(),
                300,
            )
            .unwrap();

        // 1. The same embedded apps are present in both memory and PostgreSQL runtimes.
        let res = app
            .clone()
            .oneshot(Request::get("/api/health").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let health = json_body(res).await;
        assert_eq!(health["platform"], "OpenVietERP");
        assert_eq!(health["apps"], 3);
        assert_eq!(health["doctypes"], 12);

        let res = app
            .clone()
            .oneshot(
                Request::get("/api/doctypes/hrm/LeaveRequest")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);

        // 2. Seed Employee (EMP-0001) for Link referential integrity, then run ExpenseClaim workflow
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/docs/erp_core/Employee")
                    .header(header::AUTHORIZATION, format!("Bearer {editor_token}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "data": {
                                "employee_code": "EMP-0001",
                                "full_name": "Alice Nguyen",
                                "employment_type": "full_time",
                                "active": true
                            }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/docs/erp_core/ExpenseClaim")
                    .header(header::AUTHORIZATION, format!("Bearer {editor_token}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "data": {
                                "requester": "EMP-0001",
                                "claim_date": "2026-12-08",
                                "category": "travel",
                                "amount_vnd": "2500000",
                                "currency": "VND",
                                "items": [
                                    {"expense_type": "travel", "description": "Vé máy bay", "qty": 1, "amount_vnd": "2500000"}
                                ],
                                "justification": "Công tác khách hàng"
                            }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);

        // 3. Accounting: create accounts, draft journal, post, Trial Balance CSV, reverse
        for (code, name, acct_type) in [
            ("111", "Tiền mặt", "asset"),
            ("642", "Chi phí quản lý", "expense"),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::POST)
                        .uri("/api/accounting/accounts")
                        .header(header::AUTHORIZATION, format!("Bearer {admin_token}"))
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            json!({
                                "company_code": "OVF-VN",
                                "code": code,
                                "name": name,
                                "account_type": acct_type,
                                "currency": "VND"
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::CREATED);
        }

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/accounting/journals")
                    .header(header::AUTHORIZATION, format!("Bearer {editor_token}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "company_code": "OVF-VN",
                            "posting_date": "2026-12-08",
                            "currency": "VND",
                            "memo": "Chi tiền văn phòng phẩm",
                            "lines": [
                                {"account_code": "642", "debit": "1500000", "credit": "0"},
                                {"account_code": "111", "debit": "0", "credit": "1500000"}
                            ]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
        let draft = json_body(res).await;
        let je_id = draft["id"].as_str().unwrap().to_string();

        let other_token = verifier
            .issue_token(
                &Principal::from_verified(Uuid::new_v4(), "other".into(), [Role::Admin]).unwrap(),
                300,
            )
            .unwrap();
        for (token, expected) in [
            (Some(&approver_token), StatusCode::OK),
            (Some(&other_token), StatusCode::NOT_FOUND),
            (None, StatusCode::UNAUTHORIZED),
        ] {
            let mut req = Request::get(format!("/api/accounting/journals/{je_id}?company=OVF-VN"));
            if let Some(value) = token {
                req = req.header(header::AUTHORIZATION, format!("Bearer {value}"));
            }
            let result = app.clone().oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
            assert_eq!(result.status(), expected);
            if expected == StatusCode::OK {
                assert_eq!(result.headers()[header::CACHE_CONTROL], "private, no-store");
                assert_eq!(json_body(result).await, draft);
            }
        }

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/accounting/journals/{je_id}/post"))
                    .header(header::AUTHORIZATION, format!("Bearer {approver_token}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({"company_code": "OVF-VN", "expected_version": 1}).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let posted = json_body(res).await;
        assert_eq!(posted["entry_no"], "JE-2026-0001");

        let res = app
            .clone()
            .oneshot(
                Request::get("/api/accounting/reports/trial-balance?company=OVF-VN&format=csv")
                    .header(header::AUTHORIZATION, format!("Bearer {approver_token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let csv = text_body(res).await;
        assert!(csv.contains("TOTAL,,,VND,1500000,1500000,0"));

        let invalid_reversal = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/accounting/journals/{je_id}/reverse"))
                    .header(header::AUTHORIZATION, format!("Bearer {approver_token}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "company_code": "OVF-VN",
                            "expected_version": 2,
                            "reversal_date": "2026-12-07",
                            "reason": "Ngày trước bút toán gốc"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(invalid_reversal.status(), StatusCode::UNPROCESSABLE_ENTITY);

        let res = app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/accounting/journals/{je_id}/reverse"))
                    .header(header::AUTHORIZATION, format!("Bearer {approver_token}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "company_code": "OVF-VN",
                            "expected_version": 2,
                            "reversal_date": "2026-12-09",
                            "reason": "Điều chỉnh nhầm kỳ"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let rev_body = json_body(res).await;
        assert_eq!(rev_body["original"]["status"], "reversed");
        assert_eq!(rev_body["reversal"]["entry_no"], "JE-2026-0002");
        assert_eq!(rev_body["reversal"]["posting_date"], "2026-12-09");
    }
}

