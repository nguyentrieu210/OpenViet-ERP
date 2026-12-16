//! Company tree and period-specific consolidation worksheets. No posting into the GL.
use crate::financial::{report, FinancialReport};
use crate::service::{validate_code, validate_currency};
use crate::{
    Account, AccountType, AccountingAction, AccountingError as Error, AccountingService, GlEntry,
    Result,
};
use chrono::{NaiveDate, Utc};
use ovf_engine::Principal;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct Company {
    pub code: String,
    pub name: String,
    pub parent: Option<String>,
    pub version: i64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Change {
    pub code: String,
    pub name: String,
    pub parent: Option<String>,
    // None creates a new company. 0 adopts an existing legacy ledger.
    pub expected_version: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
pub struct Period {
    pub company: String,
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub currency: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Adjustment {
    pub debit: String,
    pub credit: String,
    pub amount: String,
    pub reason: String,
}

#[derive(Clone, Default, Debug, Serialize, Deserialize)]
pub struct Worksheet {
    pub members: Vec<String>,
    pub adjustments: Vec<Adjustment>,
    pub version: i64,
}

#[derive(Serialize)]
pub struct GroupReport {
    #[serde(flatten)]
    pub report: FinancialReport,
    pub sheet: Worksheet,
    pub codes: Vec<String>,
    pub scope_changed: bool,
    pub other_currencies: bool,
}

pub(crate) fn directory(
    rows: Vec<Company>,
    codes: impl IntoIterator<Item = String>,
) -> Vec<Company> {
    let mut all: BTreeMap<_, _> = rows.into_iter().map(|c| (c.code.clone(), c)).collect();
    for code in codes {
        all.entry(code.clone()).or_insert_with(|| Company {
            name: code.clone(),
            code,
            parent: None,
            version: 0,
        });
    }
    if all.is_empty() {
        all.insert(
            "OVF-VN".into(),
            Company {
                code: "OVF-VN".into(),
                name: "OVF-VN".into(),
                parent: None,
                version: 0,
            },
        );
    }
    all.into_values().collect()
}

pub(crate) fn checked(rows: &[Company], change: Change) -> Result<Company> {
    let existing = rows.iter().find(|r| r.code == change.code);
    if existing.map(|r| r.version) != change.expected_version {
        return Err(stale());
    }
    let mut next = change.parent.as_deref();
    let mut seen = BTreeSet::from([change.code.as_str()]);
    while let Some(code) = next {
        if !seen.insert(code) {
            return Err(Error::Validation(
                "Quan hệ công ty mẹ và con tạo thành vòng lặp.".into(),
            ));
        }
        next = rows
            .iter()
            .find(|r| r.code == code)
            .ok_or(Error::NotFound)?
            .parent
            .as_deref();
    }
    Ok(Company {
        code: change.code,
        name: change.name,
        parent: change.parent,
        version: change.expected_version.unwrap_or_default() + 1,
    })
}

pub(crate) fn subtree(rows: &[Company], root: &str) -> Result<Vec<String>> {
    if !rows.iter().any(|r| r.code == root) {
        return Err(Error::NotFound);
    }
    let mut result = vec![root.to_owned()];
    let mut seen = BTreeSet::from([root]);
    let mut i = 0;
    while i < result.len() {
        for child in rows
            .iter()
            .filter(|r| r.parent.as_ref() == Some(&result[i]))
            .collect::<Vec<_>>()
        {
            if !seen.insert(&child.code) {
                return Err(Error::Conflict("Cây công ty không hợp lệ.".into()));
            }
            result.push(child.code.clone());
        }
        i += 1;
    }
    if result.len() < 2 {
        return Err(Error::Validation(
            "Chỉ công ty mẹ có báo cáo hợp nhất.".into(),
        ));
    }
    Ok(result)
}

pub(crate) fn stale() -> Error {
    Error::Conflict("Dữ liệu đã thay đổi. Hãy tải lại trước khi lưu.".into())
}

pub(crate) fn consolidate(
    period: &Period,
    members: Vec<String>,
    accounts: Vec<Account>,
    mut ledger: Vec<GlEntry>,
    saved: Worksheet,
    changes: Option<Worksheet>,
) -> Result<GroupReport> {
    let scope_changed = saved.version > 0 && members != saved.members && changes.is_none();
    let mut sheet = match changes {
        Some(mut next) => {
            if next.version != saved.version || next.members != members {
                return Err(stale());
            }
            next.version += 1;
            next
        }
        None if scope_changed => Worksheet {
            members,
            version: saved.version,
            adjustments: vec![],
        },
        None => Worksheet { members, ..saved },
    };
    if sheet.adjustments.len() > 200 {
        return Err(Error::Validation("Tối đa 200 dòng điều chỉnh.".into()));
    }
    let mut chart = BTreeMap::<String, Account>::new();
    for mut a in accounts
        .into_iter()
        .filter(|a| a.currency == period.currency)
    {
        if let Some(old) = chart.get(&a.code) {
            if old.account_type != a.account_type {
                return Err(Error::Conflict(format!(
                    "TK {} khác loại giữa các công ty.",
                    a.code
                )));
            }
        } else {
            a.company_code = period.company.clone();
            chart.insert(a.code.clone(), a);
        }
    }
    let other_currencies = ledger.iter().any(|e| e.currency != period.currency);
    ledger.retain(|e| e.currency == period.currency);
    for row in &mut ledger {
        row.company_code = period.company.clone();
    }
    let count = ledger.len();
    for adj in &mut sheet.adjustments {
        let n = Decimal::from_str_exact(&adj.amount)
            .map_err(|_| Error::Validation("Số tiền không hợp lệ.".into()))?;
        adj.reason = adj.reason.trim().to_owned();
        if n <= Decimal::ZERO
            || n.scale() > 4
            || adj.debit == adj.credit
            || adj.reason.is_empty()
            || adj.reason.chars().count() > 250
        {
            return Err(Error::Validation(
                "Kiểm tra số tiền, tài khoản đối ứng và lý do điều chỉnh.".into(),
            ));
        }
        adj.amount = n.normalize().to_string();
        let id = Uuid::new_v4();
        for (index, code) in [&adj.debit, &adj.credit].into_iter().enumerate() {
            let acct = chart
                .get(code)
                .filter(|a| a.account_type != AccountType::Closing)
                .ok_or_else(|| {
                    Error::Validation("Chọn tài khoản hợp lệ, không dùng TK 911.".into())
                })?;
            ledger.push(GlEntry {
                tenant_id: acct.tenant_id,
                id: Uuid::new_v4(),
                company_code: period.company.clone(),
                journal_id: id,
                entry_no: String::new(),
                line_no: index as i32 + 1,
                posting_date: period.to,
                account_code: code.clone(),
                currency: period.currency.clone(),
                description: None,
                created_at: Utc::now(),
                debit: if index == 0 { n } else { Decimal::ZERO },
                credit: if index == 1 { n } else { Decimal::ZERO },
            });
        }
    }
    let codes = chart
        .values()
        .filter(|a| a.account_type != AccountType::Closing)
        .map(|a| a.code.clone())
        .collect();
    let mut report = report(
        &period.company,
        &period.currency,
        period.from,
        period.to,
        &ledger,
        &chart.into_values().collect::<Vec<_>>(),
    )?;
    report.entries = count;
    report.closing.clear();
    report.warning = None;
    Ok(GroupReport {
        report,
        sheet,
        codes,
        scope_changed,
        other_currencies,
    })
}

impl AccountingService {
    pub async fn companies(&self, actor: &Principal) -> Result<Vec<Company>> {
        self.authorizer.authorize(
            actor,
            actor.tenant_id(),
            "directory",
            "companies",
            AccountingAction::List,
        )?;
        let rows = self.store.companies(actor.tenant_id()).await?;
        if !actor.can_access_workbench() {
            return Err(Error::Denied);
        }
        if crate::access::is_admin(actor) {
            return Ok(rows);
        }
        let rights = self
            .store
            .rights(actor.tenant_id(), actor.user_id())
            .await?;
        if rights.version == 0 && rows.len() == 1 {
            return Ok(rows);
        }
        let visible = |s: &String| rights.companies.contains_key(s);
        Ok(rows
            .into_iter()
            .filter(|r| visible(&r.code))
            .map(|mut r| {
                r.parent = r.parent.filter(visible);
                r
            })
            .collect())
    }
    pub async fn save_company(&self, actor: &Principal, mut change: Change) -> Result<Company> {
        change.code = validate_code(&change.code, "company_code")?;
        change.name = change.name.trim().to_owned();
        if change.name.is_empty() || change.name.chars().count() > 160 {
            return Err(Error::Validation(
                "Tên công ty phải có từ 1 đến 160 ký tự.".into(),
            ));
        }
        for code in std::iter::once(&change.code).chain(change.parent.iter()) {
            self.authorizer.authorize(
                actor,
                actor.tenant_id(),
                code,
                "companies",
                AccountingAction::ManageAccounts,
            )?;
        }
        self.store
            .save_company(actor.tenant_id(), actor.user_id(), change)
            .await
    }
    pub async fn group_report(
        &self,
        actor: &Principal,
        mut period: Period,
        changes: Option<Worksheet>,
    ) -> Result<GroupReport> {
        period.company = validate_code(&period.company, "company_code")?;
        period.currency = validate_currency(&period.currency)?;
        if period.from > period.to {
            return Err(Error::Validation("Kỳ báo cáo không hợp lệ.".into()));
        }
        let action = if changes.is_some() {
            AccountingAction::ManageAccounts
        } else {
            AccountingAction::Report
        };
        self.authorizer.authorize(
            actor,
            actor.tenant_id(),
            &period.company,
            "financial",
            action,
        )?;
        crate::access::check(self.store.as_ref(), actor, &period.company, action).await?;
        let members = subtree(
            &self.store.companies(actor.tenant_id()).await?,
            &period.company,
        )?;
        let visible = self.companies(actor).await?;
        if members
            .iter()
            .any(|m| !visible.iter().any(|r| r.code == *m))
        {
            return Err(Error::Denied);
        }
        for member in &members {
            crate::access::check(self.store.as_ref(), actor, member, action).await?;
            self.authorizer
                .authorize(actor, actor.tenant_id(), member, "financial", action)?;
        }
        self.store
            .group_report(actor.tenant_id(), actor.user_id(), period, members, changes)
            .await
    }
}
