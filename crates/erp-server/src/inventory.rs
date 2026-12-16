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
