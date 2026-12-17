//! Read-only quantities from approved movements visible to the authenticated actor.
pub(crate) mod journal;
mod period;
pub(crate) use period::STOCK_RULE;
use crate::{authenticate_extension, ApiError, DocumentRuntime};
use axum::{extract::State, http::HeaderMap, routing::get, Json, Router};
use bigdecimal::BigDecimal;
use ovf_core::DocumentState;
use ovf_engine::{EngineError, ListQuery};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub fn router(runtime: Option<DocumentRuntime>) -> Router {
    Router::new()
        .route("/api/erp/inventory/balances", get(balances))
        .route("/api/erp/inventory/period", get(period::report))
        .with_state(runtime)
}

async fn balances(
    State(runtime): State<Option<DocumentRuntime>>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let docs = approved(runtime, &headers).await?;
    let mut totals = BTreeMap::<(String, String), BigDecimal>::new();
    for doc in &docs {
        let field = |key: &str| doc.data[key].as_str().ok_or(EngineError::Denied);
        let qty: BigDecimal = field("quantity")?
            .parse()
            .map_err(|_| EngineError::Denied)?;
        let balance = totals
            .entry((field("warehouse")?.into(), field("item")?.into()))
            .or_default();
        match field("direction")? {
            "Nhập" => *balance += qty,
            "Xuất" => *balance -= qty,
            _ => return Err(EngineError::Denied.into()),
        }
    }
    let rows:Vec<_> = totals.into_iter().map(|((warehouse,item),qty)|
        json!({"warehouse":warehouse,"item":item,"quantity":qty.normalized().to_plain_string()})).collect();
    Ok(Json(json!({"movements":docs.len(),"rows":rows})))
}

async fn approved(
    runtime: Option<DocumentRuntime>,
    headers: &HeaderMap,
) -> Result<Vec<ovf_engine::DocumentRecord>, ApiError> {
    let runtime = runtime.ok_or_else(|| EngineError::Internal("documents unavailable".into()))?;
    let actor = authenticate_extension(&runtime, headers).await?;
    submitted(&runtime, &actor).await
}

async fn submitted(
    runtime: &DocumentRuntime,
    actor: &ovf_engine::Principal,
) -> Result<Vec<ovf_engine::DocumentRecord>, ApiError> {
    let mut docs = Vec::new();
    let mut seen = BTreeSet::new();
    let mut expected = None;
    let changed = || EngineError::Conflict("inventory changed, refresh report".into());
    loop {
        let page = runtime
            .service
            .list(
                actor,
                "inventory",
                "StockMovement",
                ListQuery::bounded(
                    Some(DocumentState::Submitted),
                    Some(100),
                    Some(seen.len() as u32),
                ),
            )
            .await?;
        if page.total > 10_000 {
            return Err(EngineError::Conflict(
                "more than 10000 movements, use a scoped export".into(),
            )
            .into());
        }
        if *expected.get_or_insert(page.total) != page.total {
            return Err(changed().into());
        }
        let count = page.items.len();
        for doc in page.items {
            if !seen.insert(doc.id) {
                return Err(changed().into());
            }
            docs.push(doc);
        }
        if seen.len() as u64 == page.total {
            break;
        }
        if count == 0 || seen.len() as u64 > page.total {
            return Err(changed().into());
        }
    }
    Ok(docs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::business_apps::{build_erp_registry, resolve_apps};
    use axum::http::StatusCode;
    use ovf_engine::{
        store::{CreateDocumentParams, DocumentStore, TransitionDocumentParams},
        CedarAuthorizer, DocumentService, Hs256JwtVerifier, MemoryDocumentStore, Principal, Role,
        DEFAULT_AUDIENCE, DEFAULT_ISSUER,
    };
    use std::sync::Arc;
    use uuid::Uuid;

    #[tokio::test]
    async fn reports_fail_explicitly_past_10000_movements() {
        // Seed approved rows straight into a store without STOCK_RULE; only the count matters.
        let store = Arc::new(MemoryDocumentStore::new());
        let tenant = Uuid::new_v4();
        for _ in 0..10_001 {
            let row = store
                .create(CreateDocumentParams {
                    source: None,
                    marketplace_pin: None,
                    tenant_id: tenant,
                    app: "inventory".into(),
                    doctype: "StockMovement".into(),
                    doctype_version: 2,
                    naming_series: None,
                    initial_workflow_state: None,
                    unique_values: vec![],
                    data: json!({}),
                    actor_id: "seed".into(),
                    idempotency_key: None,
                })
                .await
                .unwrap();
            store
                .transition(TransitionDocumentParams {
                    marketplace_pin: None,
                    tenant_id: tenant,
                    app: row.app,
                    doctype: row.doctype,
                    doctype_version: 2,
                    id: row.id,
                    expected_version: row.version,
                    target_state: DocumentState::Submitted,
                    actor_id: "seed".into(),
                })
                .await
                .unwrap();
        }
        let registry = build_erp_registry(&resolve_apps(Some("inventory")).unwrap()).unwrap();
        let service = DocumentService::new(
            Arc::new(registry),
            Arc::new(CedarAuthorizer::new().unwrap()),
            store,
        );
        let verifier = Hs256JwtVerifier::new(&[7; 32], DEFAULT_ISSUER, DEFAULT_AUDIENCE).unwrap();
        let runtime = DocumentRuntime {
            service: Arc::new(service),
            verifier: Arc::new(verifier),
            backend: "memory",
            auth_mode: "hs256_dev",
        };
        let actor = Principal::from_verified(tenant, "admin".into(), [Role::Admin]).unwrap();
        let Err(ApiError(status, body)) = submitted(&runtime, &actor).await else {
            panic!("a truncated movement list was returned");
        };
        assert_eq!(status, StatusCode::CONFLICT);
        assert!(body.to_string().contains("more than 10000"), "{body}");
    }
}
