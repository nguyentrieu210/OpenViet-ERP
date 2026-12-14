use chrono::{DateTime, NaiveDate, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AccountType {
    Asset,
    Liability,
    Equity,
    Income,
    Expense,
    Closing,
}

impl AccountType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Asset => "asset",
            Self::Liability => "liability",
            Self::Equity => "equity",
            Self::Income => "income",
            Self::Expense => "expense",
            Self::Closing => "closing",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "asset" => Some(Self::Asset),
            "liability" => Some(Self::Liability),
            "equity" => Some(Self::Equity),
            "income" => Some(Self::Income),
            "expense" => Some(Self::Expense),
            "closing" => Some(Self::Closing),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Account {
    pub tenant_id: Uuid,
    pub company_code: String,
    pub code: String,
    pub name: String,
    pub account_type: AccountType,
    pub currency: String,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateAccountInput {
    pub company_code: String,
    pub code: String,
    pub name: String,
    pub account_type: AccountType,
    pub currency: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JournalStatus {
    Draft,
    Posted,
    Reversed,
}

impl JournalStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Posted => "posted",
            Self::Reversed => "reversed",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "draft" => Some(Self::Draft),
            "posted" => Some(Self::Posted),
            "reversed" => Some(Self::Reversed),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct JournalLineInput {
    pub account_code: String,
    /// Exact base-10 decimal string (e.g. "1000000" or "0"). Never binary float.
    pub debit: String,
    /// Exact base-10 decimal string (e.g. "1000000" or "0"). Never binary float.
    pub credit: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct JournalLine {
    pub line_no: i32,
    pub account_code: String,
    #[serde(with = "rust_decimal::serde::str")]
    pub debit: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub credit: Decimal,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateJournalInput {
    pub company_code: String,
    pub posting_date: NaiveDate,
    pub currency: String,
    pub memo: String,
    pub lines: Vec<JournalLineInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct JournalEntry {
    pub tenant_id: Uuid,
    pub id: Uuid,
    pub company_code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry_no: Option<String>,
    pub posting_date: NaiveDate,
    pub currency: String,
    pub memo: String,
    pub status: JournalStatus,
    pub version: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reverses_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reversed_by_id: Option<Uuid>,
    pub created_by: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub posted_by: Option<String>,
    pub created_at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub posted_at: Option<DateTime<Utc>>,
    pub lines: Vec<JournalLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GlEntry {
    pub tenant_id: Uuid,
    pub id: Uuid,
    pub company_code: String,
    pub journal_id: Uuid,
    pub entry_no: String,
    pub line_no: i32,
    pub posting_date: NaiveDate,
    pub account_code: String,
    pub currency: String,
    #[serde(with = "rust_decimal::serde::str")]
    pub debit: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub credit: Decimal,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TrialBalanceRow {
    pub account_code: String,
    pub account_name: String,
    pub account_type: AccountType,
    pub currency: String,
    #[serde(with = "rust_decimal::serde::str")]
    pub total_debit: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub total_credit: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub net_balance: Decimal,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TrialBalanceCurrencyTotal {
    pub currency: String,
    #[serde(with = "rust_decimal::serde::str")]
    pub total_debit: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub total_credit: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub net_balance: Decimal,
    pub balanced: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TrialBalanceReport {
    pub tenant_id: Uuid,
    pub company_code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub as_of: Option<NaiveDate>,
    pub rows: Vec<TrialBalanceRow>,
    pub currency_totals: Vec<TrialBalanceCurrencyTotal>,
    #[serde(with = "rust_decimal::serde::str_option")]
    pub grand_debit: Option<Decimal>,
    #[serde(with = "rust_decimal::serde::str_option")]
    pub grand_credit: Option<Decimal>,
    pub balanced: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AccountLedgerRow {
    pub entry_no: String,
    pub journal_id: Uuid,
    pub posting_date: NaiveDate,
    pub line_no: i32,
    #[serde(with = "rust_decimal::serde::str")]
    pub debit: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub credit: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub running_balance: Decimal,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AccountLedgerReport {
    pub tenant_id: Uuid,
    pub company_code: String,
    pub account_code: String,
    pub account_name: String,
    pub currency: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_date: Option<NaiveDate>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to_date: Option<NaiveDate>,
    pub rows: Vec<AccountLedgerRow>,
    #[serde(with = "rust_decimal::serde::str")]
    pub opening_balance: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub total_debit: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub total_credit: Decimal,
    #[serde(with = "rust_decimal::serde::str")]
    pub closing_balance: Decimal,
}
