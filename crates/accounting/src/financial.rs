//! Internal statements computed from one immutable ledger snapshot, in one currency.
use crate::{
    Account, AccountType, AccountingError, GlEntry, JournalEntry, JournalLineInput, Result,
};
use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};

#[derive(Debug, Serialize)]
pub struct FinancialReport {
    pub company_code: String,
    pub currency: String,
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub entries: usize,
    pub income: BTreeMap<&'static str, String>,
    pub position: BTreeMap<&'static str, String>,
    pub breakdown: Vec<Balance>,
    pub closing: Vec<JournalLineInput>,
    pub warning: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Balance {
    pub code: String,
    pub name: String,
    pub account_type: AccountType,
    pub activity: String,
    pub ending: String,
}

fn add(a: Decimal, b: Decimal) -> Result<Decimal> {
    a.checked_add(b)
        .ok_or_else(|| AccountingError::Validation("Số tiền vượt giới hạn báo cáo.".into()))
}
fn amount(a: Decimal) -> String {
    a.normalize().to_string()
}
fn pair(lines: &mut Vec<JournalLineInput>, debit: &str, credit: &str, n: Decimal) {
    if n.is_zero() {
        return;
    }
    let (debit, credit) = if n < Decimal::ZERO {
        (credit, debit)
    } else {
        (debit, credit)
    };
    for (code, d, c) in [
        (debit, n.abs(), Decimal::ZERO),
        (credit, Decimal::ZERO, n.abs()),
    ] {
        lines.push(JournalLineInput {
            account_code: code.into(),
            debit: amount(d),
            credit: amount(c),
            description: None,
        });
    }
}

#[derive(Default)]
struct Totals {
    opening: Decimal,
    activity: Decimal,
    ending: Decimal,
}

pub(crate) fn report(
    company: &str,
    currency: &str,
    from: NaiveDate,
    to: NaiveDate,
    ledger: &[GlEntry],
    accounts: &[Account],
) -> Result<FinancialReport> {
    use AccountType::*;
    let selected =
        |e: &&GlEntry| e.currency == currency && e.company_code == company && e.posting_date <= to;
    let closing_ids: HashSet<_> = ledger
        .iter()
        .filter(selected)
        .filter(|e| e.account_code == "911")
        .map(|e| e.journal_id)
        .collect();
    let mut sums = BTreeMap::<&str, Totals>::new();
    let mut entries = 0;
    for row in ledger.iter().filter(selected) {
        let n = add(row.debit, -row.credit)?;
        let t = sums.entry(&row.account_code).or_default();
        t.ending = add(t.ending, n)?;
        if row.posting_date < from {
            t.opening = add(t.opening, n)?;
        } else if !closing_ids.contains(&row.journal_id) {
            t.activity = add(t.activity, n)?;
        }
        entries += 1;
    }
    let mut breakdown = Vec::new();
    let mut fields = BTreeMap::<&str, Decimal>::new();
    let mut pending = BTreeMap::<&str, Decimal>::new();
    let mut warning = None;
    let available = |code: &str, kind| {
        accounts.iter().any(|a| {
            a.company_code == company
                && a.currency == currency
                && a.code == code
                && a.account_type == kind
                && a.is_active
        })
    };
    for a in accounts
        .iter()
        .filter(|a| a.currency == currency && a.company_code == company)
    {
        let Some(t) = sums.remove(a.code.as_str()) else {
            continue;
        };
        let code = a.code.as_str();
        let prefix = code.get(..3).unwrap_or(code);
        let (field, n) = match a.account_type {
            Asset => ("assets", t.ending),
            Liability => ("liabilities", -t.ending),
            Equity => ("equity", -t.ending),
            Closing => ("transit", -t.ending),
            Income | Expense => {
                let category = match (prefix, a.account_type) {
                    ("511", Income) => "sales",
                    ("521", Income) => "discounts",
                    ("515", Income) => "finance_income",
                    ("711", Income) => "other_income",
                    ("632", Expense) => "cost",
                    ("635", Expense) => "finance_cost",
                    ("641", Expense) => "selling",
                    ("642", Expense) => "admin",
                    ("811", Expense) => "other_cost",
                    ("821", Expense) => "tax",
                    _ => "unmapped",
                };
                if !t.opening.is_zero() {
                    warning = Some(format!(
                        "TK {code} còn số dư đầu kỳ. Hãy kiểm tra kỳ trước."
                    ));
                }
                if !t.ending.is_zero() {
                    if category == "unmapped" || !a.is_active {
                        warning = Some(format!("Cần xử lý số dư TK {code} trước khi kết chuyển."));
                    }
                    pending.insert(code, t.ending);
                }
                let sign = if matches!(category, "sales" | "finance_income" | "other_income") {
                    -t.activity
                } else {
                    t.activity
                };
                (category, sign)
            }
        };
        let total = fields.entry(field).or_default();
        *total = add(*total, n)?;
        breakdown.push(Balance {
            code: a.code.clone(),
            name: a.name.clone(),
            account_type: a.account_type,
            activity: amount(t.activity),
            ending: amount(t.ending),
        });
    }
    if !sums.is_empty() {
        return Err(AccountingError::Conflict(
            "Không đối chiếu được tài khoản sổ cái.".into(),
        ));
    }
    let v = |key: &str| fields.get(key).copied().unwrap_or_default();
    let net_sales = add(v("sales"), -v("discounts"))?;
    let gross = add(net_sales, -v("cost"))?;
    let operating = [
        v("finance_income"),
        -v("finance_cost"),
        -v("selling"),
        -v("admin"),
    ]
    .into_iter()
    .try_fold(gross, add)?;
    let other = add(v("other_income"), -v("other_cost"))?;
    let before_tax = add(operating, other)?;
    let profit = add(before_tax, -v("tax"))?;
    let outstanding = pending
        .values()
        .try_fold(Decimal::ZERO, |n, b| add(n, -*b))?;
    let funding = [v("liabilities"), v("equity"), v("transit"), outstanding]
        .into_iter()
        .try_fold(Decimal::ZERO, add)?;
    if funding != v("assets") {
        return Err(AccountingError::Conflict("Sổ cái chưa cân đối.".into()));
    }
    let mut closing = Vec::new();
    if !v("transit").is_zero() {
        warning = Some("TK 911 chưa cân đối.".into());
    }
    if !pending.is_empty() && warning.is_none() {
        if !available("911", Closing) {
            warning = Some("Cần TK 911 thuộc nhóm kết chuyển cùng loại tiền.".into());
        } else if !outstanding.is_zero() && !available("4212", Equity) {
            warning = Some("Cần TK 4212 thuộc vốn chủ sở hữu cùng loại tiền.".into());
        }
    }
    if warning.is_none() {
        // Discounts are first transferred to domestic sales. Only net sales go to 911.
        let mut sales = Decimal::ZERO;
        for (code, n) in pending {
            match code {
                "511" => sales = add(sales, n)?,
                c if c.starts_with("521") => {
                    if !available("511", Income) {
                        warning = Some("Cần TK 511 để kết chuyển giảm trừ.".into());
                    }
                    pair(&mut closing, "511", code, n);
                    sales = add(sales, n)?;
                }
                _ => pair(&mut closing, "911", code, n),
            }
        }
        pair(&mut closing, "911", "511", sales);
        pair(&mut closing, "911", "4212", outstanding);
        if closing.len() > 200
            || (!closing.is_empty() && !closing.iter().any(|l| l.account_code == "911"))
        {
            warning = Some("Cần đối chiếu và xử lý riêng các bút toán cuối kỳ.".into());
        }
    }
    if warning.is_some() {
        closing.clear();
    }
    let mut income = BTreeMap::new();
    for k in [
        "sales",
        "discounts",
        "cost",
        "finance_income",
        "finance_cost",
        "selling",
        "admin",
        "other_income",
        "other_cost",
        "tax",
        "unmapped",
    ] {
        income.insert(k, amount(v(k)));
    }
    for (k, x) in [
        ("net_sales", net_sales),
        ("gross", gross),
        ("operating", operating),
        ("other", other),
        ("before_tax", before_tax),
        ("profit", profit),
    ] {
        income.insert(k, amount(x));
    }
    let position = BTreeMap::from([
        ("assets", amount(v("assets"))),
        ("liabilities", amount(v("liabilities"))),
        ("equity", amount(v("equity"))),
        ("outstanding", amount(outstanding)),
        ("transit", amount(v("transit"))),
        ("funding", amount(funding)),
    ]);
    Ok(FinancialReport {
        company_code: company.to_string(),
        currency: currency.to_string(),
        from,
        to,
        entries,
        income,
        position,
        breakdown,
        closing,
        warning,
    })
}

pub(crate) fn validate_close(
    journal: &JournalEntry,
    ledger: &[GlEntry],
    accounts: &[Account],
) -> Result<()> {
    let report = report(
        &journal.company_code,
        &journal.currency,
        NaiveDate::MIN,
        journal.posting_date,
        ledger,
        accounts,
    )?;
    if report.closing.len() != journal.lines.len()
        || !report
            .closing
            .iter()
            .zip(&journal.lines)
            .all(|(next, line)| {
                next.account_code == line.account_code
                    && next.debit == amount(line.debit)
                    && next.credit == amount(line.credit)
            })
    {
        return Err(AccountingError::Conflict(
            "Số liệu kết chuyển đã thay đổi. Hãy lập lại từ báo cáo.".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;
    use AccountType::*;

    fn account(code: &str, account_type: AccountType, is_active: bool) -> Account {
        Account {
            tenant_id: Uuid::nil(),
            company_code: "C".into(),
            code: code.into(),
            name: code.into(),
            account_type,
            currency: "VND".into(),
            is_active,
            created_at: chrono::Utc::now(),
        }
    }
    fn line(journal: u128, code: &str, debit: i64, credit: i64) -> GlEntry {
        GlEntry {
            tenant_id: Uuid::nil(),
            id: Uuid::new_v4(),
            company_code: "C".into(),
            journal_id: Uuid::from_u128(journal),
            entry_no: format!("JE-{journal}"),
            line_no: 1,
            posting_date: NaiveDate::from_ymd_opt(2026, 6, 1).unwrap(),
            account_code: code.into(),
            currency: "VND".into(),
            debit: debit.into(),
            credit: credit.into(),
            description: None,
            created_at: chrono::Utc::now(),
        }
    }
    /// A sale of 100 to `income`, plus `extra` ledger rows, against `accounts`.
    fn run(income: &str, extra: Vec<GlEntry>, accounts: &[Account]) -> FinancialReport {
        let mut ledger = vec![line(1, "131", 100, 0), line(1, income, 0, 100)];
        ledger.extend(extra);
        let day = |m| NaiveDate::from_ymd_opt(2026, m, 1).unwrap();
        report("C", "VND", day(1), day(12), &ledger, accounts).unwrap()
    }
    fn chart(income: &str) -> Vec<Account> {
        vec![
            account("131", Asset, true),
            account(income, Income, true),
            account("911", Closing, true),
            account("4212", Equity, true),
        ]
    }

    #[test]
    fn closing_review_blocks_unsafe_transfers() {
        let ok = run("511", vec![], &chart("511"));
        assert_eq!(ok.warning, None);
        let codes: Vec<_> = ok.closing.iter().map(|l| l.account_code.as_str()).collect();
        assert_eq!(codes, ["511", "911", "911", "4212"]);

        let mut inactive = chart("511");
        inactive[1].is_active = false;
        let mut no_911 = chart("511");
        no_911.retain(|a| a.code != "911");
        let mut wrong_4212 = chart("511");
        wrong_4212[3].account_type = Liability;
        let open_911 = vec![line(2, "911", 50, 0), line(2, "131", 0, 50)];
        for (report, expected) in [
            (run("512", vec![], &chart("512")), "TK 512"),
            (run("511", vec![], &inactive), "TK 511"),
            (run("511", vec![], &no_911), "TK 911 thuộc nhóm kết chuyển"),
            (run("511", vec![], &wrong_4212), "TK 4212 thuộc vốn chủ sở hữu"),
            (run("511", open_911, &chart("511")), "TK 911 chưa cân đối"),
        ] {
            let warning = report.warning.unwrap_or_default();
            assert!(warning.contains(expected), "{expected}: {warning}");
            assert!(report.closing.is_empty(), "{expected}");
        }
    }
}
