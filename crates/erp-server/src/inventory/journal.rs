//! Approved order -> approved movement -> one reviewable, balanced journal.
use super::{period, submitted};
use crate::{
    authenticate_extension, company_scope, map_accounting_error, require_accounting,
    AccountingRuntime, AccountingState, ApiError, CompanyQuery, VALIDATE_BODY_LIMIT,
};
use axum::{
    extract::{DefaultBodyLimit, Path, Query, State},
    http::HeaderMap,
    routing::get,
    Json, Router,
};
use bigdecimal::{BigDecimal, RoundingMode};
use chrono::NaiveDate;
use ovf_accounting::{
    Account, AccountType, AccountingError, CreateJournalInput, JournalEntry, JournalLineInput,
    JournalStatus,
};
use ovf_core::DocumentState;
use ovf_engine::{DocumentQuery, FilterOp, Principal, QueryFilter};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

const PREFIX: &str = "[Kho:";
pub(crate) fn router(state: AccountingState) -> Router {
    Router::new()
        .route(
            "/api/accounting/stock-journals/{id}",
            get(preview)
                .post(create)
                .layer(DefaultBodyLimit::max(VALIDATE_BODY_LIMIT)),
        )
        .with_state(state)
}

fn invalid(message: &str) -> ApiError {
    map_accounting_error(AccountingError::Validation(message.into()))
}
fn conflict() -> ApiError {
    map_accounting_error(AccountingError::Conflict(
        "Nguồn hoặc giá vốn đã thay đổi. Kiểm tra lại trước khi ghi sổ.".into(),
    ))
}
pub(crate) fn check_manual(key: Option<&str>, memo: &str) -> Result<(), ApiError> {
    if memo.trim_start().starts_with(PREFIX)
        || key.is_some_and(|s| s.trim_start().starts_with("stock:"))
    {
        return Err(invalid("Tham chiếu dành riêng cho phiếu kho."));
    }
    Ok(())
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Source {
    movement: Uuid,
    version: i64,
    number: String,
    order: Uuid,
    reference: String,
    date: NaiveDate,
    inbound: bool,
    party: String,
    item: String,
    warehouse: String,
    quantity: String,
    amount: String,
    cost: Option<String>,
}

fn text<'a>(data: &'a Value, name: &str) -> Result<&'a str, ApiError> {
    data[name]
        .as_str()
        .filter(|v| !v.trim().is_empty())
        .ok_or_else(conflict)
}
fn decimal(data: &Value, name: &str) -> Result<BigDecimal, ApiError> {
    text(data, name)?.parse().map_err(|_| conflict())
}
fn money(n: BigDecimal) -> Result<String, ApiError> {
    let amount = n.with_scale_round(4, RoundingMode::HalfUp);
    if amount <= BigDecimal::default() || amount >= 10_000_000_000_000_000_i64 {
        return Err(invalid("Số tiền ngoài phạm vi ghi sổ."));
    }
    Ok(amount.normalized().to_plain_string())
}

async fn source(
    rt: &AccountingRuntime,
    actor: &Principal,
    company: &str,
    id: Uuid,
) -> Result<Source, ApiError> {
    let scoped =
        company_scope::units::scoped(rt.clone(), actor.clone(), Some(company.to_owned())).await?;
    if scoped
        .record_scopes()
        .iter()
        .any(|r| r.app == "inventory" && r.doctype == "StockMovement")
    {
        return Err(map_accounting_error(AccountingError::Denied));
    }
    let mut docs = submitted(&rt.documents, &scoped).await?;
    period::sort_movements(&mut docs);
    let entry = docs
        .iter()
        .find(|doc| doc.id == id)
        .ok_or_else(|| invalid("Cần phiếu kho đã duyệt và còn hiệu lực."))?;
    let data = &entry.data;
    let (app, kind, party, inbound) = match text(data, "direction")? {
        "Nhập" => ("purchasing", "PurchaseOrder", "supplier", true),
        "Xuất" => ("sales", "SalesOrder", "customer", false),
        _ => return Err(conflict()),
    };
    let reference = text(data, "reference")?;
    let orders = rt
        .documents
        .service
        .query_documents(
            &scoped,
            app,
            kind,
            DocumentQuery {
                status: Some(DocumentState::Submitted),
                limit: Some(2),
                filters: vec![QueryFilter {
                    field: "doc_no".into(),
                    op: FilterOp::Eq,
                    value: json!(reference),
                }],
                ..Default::default()
            },
        )
        .await?;
    let order = orders
        .items
        .first()
        .filter(|o| orders.total == 1 && o.doc_no.as_deref() == Some(reference))
        .ok_or_else(|| invalid("Không xác định được đơn đã duyệt cho phiếu này."))?;
    let price = decimal(&order.data, "unit_price")?;
    let mut transferred = BigDecimal::default();
    for doc in &docs {
        let d = &doc.data;
        if d["reference"] != data["reference"] {
            continue;
        }
        if d["direction"] != data["direction"]
            || text(d, "item")? != text(&order.data, "item")?
            || text(d, "warehouse")? != text(&order.data, "warehouse")?
            || decimal(d, "unit_price")? != price
        {
            return Err(invalid(
                "Phiếu cùng số đơn có hàng, kho, giá hoặc chiều nhập xuất không khớp.",
            ));
        }
        transferred += decimal(d, "quantity")?;
    }
    if transferred > decimal(&order.data, "quantity")? {
        return Err(invalid("Tổng lượng đã duyệt vượt số lượng đặt."));
    }
    let cost = if inbound {
        None
    } else {
        Some(money(period::issue_cost(&docs, entry).map_err(|_| {
            invalid("Chưa tính được giá vốn. Kiểm tra tồn âm và hạn dùng của lô.")
        })?)?)
    };
    Ok(Source {
        movement: id,
        version: entry.version,
        number: entry.doc_no.clone().ok_or_else(conflict)?,
        order: order.id,
        reference: reference.into(),
        date: text(data, "posting_date")?
            .parse()
            .map_err(|_| conflict())?,
        party: text(&order.data, party)?.into(),
        item: text(data, "item")?.into(),
        warehouse: text(data, "warehouse")?.into(),
        quantity: text(data, "quantity")?.into(),
        inbound,
        amount: money(decimal(data, "quantity")? * price)?,
        cost,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Mapping {
    inventory: String,
    settlement: String,
    income: Option<String>,
    cost: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    company: String,
    source: Source,
    accounts: Mapping,
}

fn proposal(
    s: &Source,
    company: &str,
    accounts: &[Account],
    mapping: &Mapping,
) -> Result<CreateJournalInput, ApiError> {
    let account = |code: &str, kind: AccountType| {
        if accounts.iter().any(|a| {
            a.code == code
                && a.company_code == company
                && a.is_active
                && a.currency == "VND"
                && a.account_type == kind
        }) {
            Ok(code.to_owned())
        } else {
            Err(invalid("Kiểm tra loại tài khoản, công ty và tiền tệ VND."))
        }
    };
    let stock = account(&mapping.inventory, AccountType::Asset)?;
    let party = account(
        &mapping.settlement,
        if s.inbound {
            AccountType::Liability
        } else {
            AccountType::Asset
        },
    )?;
    if stock == party {
        return Err(invalid("Tài khoản công nợ phải khác tài khoản kho."));
    }
    let mut lines = vec![];
    let mut pair = |debit: String, credit: String, value: &str, description: &str| {
        let label = Some(format!("{} · {} · {}", description, s.party, s.reference));
        lines.push(JournalLineInput {
            account_code: debit,
            debit: value.into(),
            credit: "0".into(),
            description: label.clone(),
        });
        lines.push(JournalLineInput {
            account_code: credit,
            credit: value.into(),
            debit: "0".into(),
            description: label,
        });
    };
    if s.inbound {
        pair(stock, party, &s.amount, "Nhập kho");
    } else {
        let income = account(
            mapping.income.as_deref().unwrap_or_default(),
            AccountType::Income,
        )?;
        let cost = account(
            mapping.cost.as_deref().unwrap_or_default(),
            AccountType::Expense,
        )?;
        pair(party, income, &s.amount, "Doanh thu");
        pair(
            cost,
            stock,
            s.cost.as_deref().ok_or_else(conflict)?,
            "Giá vốn",
        );
    }
    let memo = format!(
        "{PREFIX}{}] {} · {} · {}",
        s.movement, s.number, s.reference, s.party
    );
    Ok(CreateJournalInput {
        company_code: company.into(),
        posting_date: s.date,
        currency: "VND".into(),
        memo,
        lines,
    })
}

fn check_company(headers: &HeaderMap, company: &str) -> Result<(), ApiError> {
    if headers
        .get_all("x-ovf-company")
        .iter()
        .any(|v| v.to_str().ok() != Some(company))
    {
        return Err(map_accounting_error(AccountingError::Denied));
    }
    Ok(())
}
async fn preview(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    check_company(&headers, &q.company)?;
    let linked = rt
        .service
        .stock_journal(&actor, &q.company, id)
        .await
        .map_err(map_accounting_error)?;
    if let Some(entry) = linked {
        return Ok(Json(json!({"journal":entry})));
    }
    let s = source(rt, &actor, &q.company, id).await?;
    let accounts = rt
        .service
        .list_accounts(&actor, &q.company)
        .await
        .map_err(map_accounting_error)?;
    Ok(Json(json!({"source":s,"accounts":accounts})))
}
async fn create(
    State(state): State<AccountingState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(draft): Json<Draft>,
) -> Result<Json<JournalEntry>, ApiError> {
    let rt = require_accounting(&state)?;
    let actor = authenticate_extension(&rt.documents, &headers).await?;
    check_company(&headers, &draft.company)?;
    crate::module_guard::check(rt, &actor, Some(&draft.company), &["accounting"]).await?;
    let accounts = rt
        .service
        .list_accounts(&actor, &draft.company)
        .await
        .map_err(map_accounting_error)?;
    let s = source(rt, &actor, &draft.company, id).await?;
    if draft.source != s {
        return Err(conflict());
    }
    let input = proposal(&s, &draft.company, &accounts, &draft.accounts)?;
    let entry = rt
        .service
        .create_journal_draft(&actor, input, Some(format!("stock:{id}")))
        .await
        .map_err(map_accounting_error)?;
    Ok(Json(entry))
}

// Also guard the standard journal screen, not only the movement action.
pub(crate) async fn check_post(
    rt: &AccountingRuntime,
    actor: &Principal,
    company: &str,
    id: Uuid,
) -> Result<(), ApiError> {
    let entry = rt
        .service
        .read_journal(actor, company, id)
        .await
        .map_err(map_accounting_error)?;
    let Some(tail) = entry.memo.strip_prefix(PREFIX) else {
        return Ok(());
    };
    if entry.status != JournalStatus::Draft {
        return Err(conflict());
    }
    let movement = tail
        .split_once(']')
        .and_then(|(s, _)| s.parse().ok())
        .ok_or_else(conflict)?;
    let linked = rt
        .service
        .stock_journal(actor, company, movement)
        .await
        .map_err(map_accounting_error)?;
    if linked.as_ref().map(|e| e.id) != Some(id) {
        return Err(conflict());
    }
    let s = source(rt, actor, company, movement).await?;
    let code = |i: usize| entry.lines.get(i).map(|line| line.account_code.clone());
    let mapping = Mapping {
        inventory: code(if s.inbound { 0 } else { 3 }).ok_or_else(conflict)?,
        settlement: code(if s.inbound { 1 } else { 0 }).ok_or_else(conflict)?,
        income: code(1),
        cost: code(2),
    };
    let accounts = rt
        .service
        .list_accounts(actor, company)
        .await
        .map_err(map_accounting_error)?;
    let expected = proposal(&s, company, &accounts, &mapping)?;
    if entry.posting_date != expected.posting_date
        || entry.memo != expected.memo
        || entry.currency != "VND"
        || entry.lines.len() != expected.lines.len()
        || entry.lines.iter().zip(&expected.lines).any(|(a, b)| {
            a.account_code != b.account_code
                || a.debit.normalize().to_string() != b.debit
                || a.credit.normalize().to_string() != b.credit
                || a.description != b.description
        })
    {
        return Err(conflict());
    }
    Ok(())
}
