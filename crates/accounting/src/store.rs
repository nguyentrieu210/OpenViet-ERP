use crate::access::{Policy, Rights, UnitGrant};
use crate::company::{self, Change, Company, GroupReport, Period, Worksheet};
use crate::error::{AccountingError, Result};
use crate::model::{Account, AccountType, GlEntry, JournalEntry, JournalLine, JournalStatus};
use crate::modules::{Modules, Update};
use async_trait::async_trait;
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use rust_decimal::Decimal;
use serde_json::json;
use sqlx::{postgres::PgPoolOptions, PgPool, Postgres, Transaction};
use std::collections::{btree_map::Entry, BTreeMap};
use tokio::sync::RwLock;
use uuid::Uuid;

pub struct CreateAccountParams {
    pub tenant_id: Uuid,
    pub company_code: String,
    pub code: String,
    pub name: String,
    pub account_type: AccountType,
    pub currency: String,
}

pub struct CreateJournalDraftParams {
    pub tenant_id: Uuid,
    pub company_code: String,
    pub posting_date: NaiveDate,
    pub currency: String,
    pub memo: String,
    pub lines: Vec<JournalLine>,
    pub actor_id: String,
    pub idempotency_key: Option<String>,
}

impl CreateJournalDraftParams {
    fn replay(&self, existing: JournalEntry) -> Result<JournalEntry> {
        // Posting changes status and version, but not the original draft payload.
        if existing.reverses_id.is_none()
            && existing.created_by == self.actor_id
            && existing.posting_date == self.posting_date
            && existing.currency == self.currency
            && existing.memo == self.memo
            && existing.lines == self.lines
        {
            Ok(existing)
        } else {
            Err(journal_key_conflict())
        }
    }
}

fn journal_key_conflict() -> AccountingError {
    AccountingError::Conflict("idempotency key already used with different journal payload".into())
}

pub struct PostJournalParams {
    pub tenant_id: Uuid,
    pub company_code: String,
    pub journal_id: Uuid,
    pub expected_version: i64,
    pub actor_id: String,
}

pub struct ReverseJournalParams {
    pub tenant_id: Uuid,
    pub company_code: String,
    pub journal_id: Uuid,
    pub expected_version: i64,
    pub reversal_date: NaiveDate,
    pub reason: String,
    pub actor_id: String,
    pub idempotency_key: Option<String>,
}

fn validate_reversal_date(posting_date: NaiveDate, reversal_date: NaiveDate) -> Result<()> {
    if reversal_date < posting_date {
        return Err(AccountingError::Validation(
            "reversal date cannot precede the original posting date".into(),
        ));
    }
    Ok(())
}

pub struct AccountLedgerData {
    pub account: Account,
    pub opening_balance: Decimal,
    pub entries: Vec<GlEntry>,
}

#[async_trait]
pub trait AccountingStore: Send + Sync {
    async fn modules(
        &self,
        tenant: Uuid,
        code: &str,
        user: &str,
        change: Option<Update>,
    ) -> Result<Modules>;
    async fn policy(&self, tenant: Uuid, code: &str) -> Result<Policy>;
    async fn save_policy(
        &self,
        tenant: Uuid,
        by: &str,
        code: &str,
        policy: Policy,
    ) -> Result<Policy>;
    async fn document_space(&self, tenant: Uuid, code: &str) -> Result<Uuid>;
    async fn rights(&self, tenant: Uuid, user: &str) -> Result<Rights>;
    async fn save_rights(&self, tenant: Uuid, by: &str, user: &str, next: Rights)
        -> Result<Rights>;
    async fn companies(&self, tenant: Uuid) -> Result<Vec<Company>>;
    async fn save_company(&self, tenant: Uuid, user: &str, change: Change) -> Result<Company>;
    async fn group_report(
        &self,
        tenant: Uuid,
        user: &str,
        period: Period,
        members: Vec<String>,
        changes: Option<Worksheet>,
    ) -> Result<GroupReport>;
    async fn create_account(&self, params: CreateAccountParams) -> Result<Account>;
    async fn list_accounts(&self, tenant_id: Uuid, company_code: &str) -> Result<Vec<Account>>;
    async fn create_journal_draft(&self, params: CreateJournalDraftParams) -> Result<JournalEntry>;
    async fn list_journals(&self, tenant_id: Uuid, company_code: &str)
        -> Result<Vec<JournalEntry>>;
    async fn journal_id_by_key(&self, tenant_id: Uuid, company_code: &str, key: &str) -> Result<Option<Uuid>>;
    async fn read_journal(
        &self,
        tenant_id: Uuid,
        company_code: &str,
        id: Uuid,
    ) -> Result<JournalEntry>;
    async fn post_journal(&self, params: PostJournalParams) -> Result<JournalEntry>;
    async fn reverse_journal(
        &self,
        params: ReverseJournalParams,
    ) -> Result<(JournalEntry, JournalEntry)>;
    async fn list_gl_entries(
        &self,
        tenant_id: Uuid,
        company_code: &str,
        account_code: Option<&str>,
        from_date: Option<NaiveDate>,
        to_date: Option<NaiveDate>,
    ) -> Result<Vec<GlEntry>>;
    async fn account_ledger_data(
        &self,
        tenant_id: Uuid,
        company_code: &str,
        account_code: &str,
        from_date: Option<NaiveDate>,
        to_date: Option<NaiveDate>,
    ) -> Result<AccountLedgerData>;
}

#[derive(sqlx::FromRow)]
struct PgAccountRow {
    tenant_id: Uuid,
    company_code: String,
    code: String,
    name: String,
    account_type: String,
    currency: String,
    is_active: bool,
    created_at: DateTime<Utc>,
}

impl TryFrom<PgAccountRow> for Account {
    type Error = AccountingError;
    fn try_from(row: PgAccountRow) -> Result<Self> {
        let account_type = AccountType::parse(&row.account_type).ok_or_else(|| {
            AccountingError::Internal(format!("invalid account_type: {}", row.account_type))
        })?;
        Ok(Self {
            tenant_id: row.tenant_id,
            company_code: row.company_code,
            code: row.code,
            name: row.name,
            account_type,
            currency: row.currency,
            is_active: row.is_active,
            created_at: row.created_at,
        })
    }
}

#[derive(sqlx::FromRow)]
struct PgJournalRow {
    tenant_id: Uuid,
    id: Uuid,
    company_code: String,
    entry_no: Option<String>,
    posting_date: NaiveDate,
    currency: String,
    memo: String,
    status: String,
    version: i64,
    reverses_id: Option<Uuid>,
    reversed_by_id: Option<Uuid>,
    created_by: String,
    posted_by: Option<String>,
    created_at: DateTime<Utc>,
    posted_at: Option<DateTime<Utc>>,
}

#[derive(sqlx::FromRow)]
struct PgLineRow {
    line_no: i32,
    account_code: String,
    debit: Decimal,
    credit: Decimal,
    description: Option<String>,
}

#[derive(sqlx::FromRow)]
struct PgGlRow {
    tenant_id: Uuid,
    id: Uuid,
    company_code: String,
    journal_id: Uuid,
    entry_no: String,
    line_no: i32,
    posting_date: NaiveDate,
    account_code: String,
    currency: String,
    debit: Decimal,
    credit: Decimal,
    description: Option<String>,
    created_at: DateTime<Utc>,
}

impl From<PgGlRow> for GlEntry {
    fn from(r: PgGlRow) -> Self {
        Self {
            tenant_id: r.tenant_id,
            id: r.id,
            company_code: r.company_code,
            journal_id: r.journal_id,
            entry_no: r.entry_no,
            line_no: r.line_no,
            posting_date: r.posting_date,
            account_code: r.account_code,
            currency: r.currency,
            debit: r.debit,
            credit: r.credit,
            description: r.description,
            created_at: r.created_at,
        }
    }
}

/// Authoritative PostgreSQL Accounting store with RLS and immutable GL triggers (SPEC 010).
#[derive(Clone)]
pub struct PgAccountingStore {
    pool: PgPool,
}

impl PgAccountingStore {
    pub async fn connect(url: &str) -> Result<Self> {
        let pool = PgPoolOptions::new()
            .max_connections(10)
            .connect(url)
            .await?;
        let bypass: bool = sqlx::query_scalar(
            "SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user",
        )
        .fetch_one(&pool)
        .await?;
        if bypass {
            return Err(AccountingError::Internal(
                "database role must not be superuser or BYPASSRLS".into(),
            ));
        }
        Ok(Self { pool })
    }

    pub async fn migrate(&self) -> Result<()> {
        let mut migrator = sqlx::migrate!("./migrations");
        migrator.set_ignore_missing(true);
        migrator.run(&self.pool).await?;
        Ok(())
    }

    pub(crate) async fn scoped(&self, tenant_id: Uuid) -> Result<Transaction<'_, Postgres>> {
        let mut tx = self.pool.begin().await?;
        Self::set_tenant(&mut tx, tenant_id).await?;
        Ok(tx)
    }

    async fn set_tenant(tx: &mut Transaction<'_, Postgres>, tenant_id: Uuid) -> Result<()> {
        sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
            .bind(tenant_id.to_string())
            .execute(&mut **tx)
            .await?;
        Ok(())
    }

    async fn fetch_gl_entries(
        tx: &mut Transaction<'_, Postgres>,
        tenant_id: Uuid,
        company_code: &str,
        account_code: Option<&str>,
        from_date: Option<NaiveDate>,
        to_date: Option<NaiveDate>,
    ) -> Result<Vec<GlEntry>> {
        let rows: Vec<PgGlRow> = sqlx::query_as(
            "SELECT tenant_id, id, company_code, journal_id, entry_no, line_no, posting_date, account_code, currency, debit, credit, description, created_at
             FROM ovf_acc.gl_entry
             WHERE tenant_id=$1 AND company_code=$2
               AND ($3::text IS NULL OR account_code=$3)
               AND ($4::date IS NULL OR posting_date >= $4)
               AND ($5::date IS NULL OR posting_date <= $5)
             ORDER BY posting_date ASC, created_at ASC, entry_no ASC, line_no ASC, id ASC",
        )
        .bind(tenant_id)
        .bind(company_code)
        .bind(account_code)
        .bind(from_date)
        .bind(to_date)
        .fetch_all(&mut **tx)
        .await?;
        Ok(rows.into_iter().map(GlEntry::from).collect())
    }

    async fn allocate_entry_no(
        tx: &mut Transaction<'_, Postgres>,
        tenant_id: Uuid,
        company_code: &str,
        posting_date: NaiveDate,
    ) -> Result<String> {
        let series_key = format!("JE-{:04}-", posting_date.year());
        let seq: i64 = sqlx::query_scalar(
            "INSERT INTO ovf_acc.naming_counter (tenant_id, company_code, series_key, current_value)
             VALUES ($1, $2, $3, 1)
             ON CONFLICT (tenant_id, company_code, series_key)
             DO UPDATE SET current_value = ovf_acc.naming_counter.current_value + 1
             RETURNING current_value",
        )
        .bind(tenant_id)
        .bind(company_code)
        .bind(&series_key)
        .fetch_one(&mut **tx)
        .await?;
        Ok(format!("{series_key}{seq:04}"))
    }

    async fn hydrate_journal(
        tx: &mut Transaction<'_, Postgres>,
        row: PgJournalRow,
    ) -> Result<JournalEntry> {
        let lines: Vec<PgLineRow> = sqlx::query_as(
            "SELECT line_no, account_code, debit, credit, description
             FROM ovf_acc.journal_line
             WHERE tenant_id=$1 AND journal_id=$2
             ORDER BY line_no ASC",
        )
        .bind(row.tenant_id)
        .bind(row.id)
        .fetch_all(&mut **tx)
        .await?;
        let status = JournalStatus::parse(&row.status)
            .ok_or_else(|| AccountingError::Internal(format!("invalid status: {}", row.status)))?;
        Ok(JournalEntry {
            tenant_id: row.tenant_id,
            id: row.id,
            company_code: row.company_code,
            entry_no: row.entry_no,
            posting_date: row.posting_date,
            currency: row.currency,
            memo: row.memo,
            status,
            version: row.version,
            reverses_id: row.reverses_id,
            reversed_by_id: row.reversed_by_id,
            created_by: row.created_by,
            posted_by: row.posted_by,
            created_at: row.created_at,
            posted_at: row.posted_at,
            lines: lines
                .into_iter()
                .map(|l| JournalLine {
                    line_no: l.line_no,
                    account_code: l.account_code,
                    debit: l.debit.normalize(),
                    credit: l.credit.normalize(),
                    description: l.description,
                })
                .collect(),
        })
    }

    pub(crate) async fn create_journal_draft_in_tx(
        tx: &mut Transaction<'_, Postgres>,
        params: CreateJournalDraftParams,
    ) -> Result<JournalEntry> {
        // Claim the key atomically. The header, account checks and lines share
        // one transaction, so failed validation also releases the claim.
        let id = Uuid::new_v4();
        let inserted: Option<PgJournalRow> = sqlx::query_as(
            "INSERT INTO ovf_acc.journal_entry (tenant_id, id, company_code, posting_date, currency, memo, status, version, idempotency_key, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, 'draft', 1, $7, $8)
             ON CONFLICT (tenant_id, company_code, idempotency_key)
             WHERE idempotency_key IS NOT NULL DO NOTHING
             RETURNING tenant_id, id, company_code, entry_no, posting_date, currency, memo, status, version, reverses_id, reversed_by_id, created_by, posted_by, created_at, posted_at",
        )
        .bind(params.tenant_id)
        .bind(id)
        .bind(&params.company_code)
        .bind(params.posting_date)
        .bind(&params.currency)
        .bind(&params.memo)
        .bind(&params.idempotency_key)
        .bind(&params.actor_id)
        .fetch_optional(&mut **tx)
        .await?;

        let Some(row) = inserted else {
            // A separate READ COMMITTED statement sees the contender whose
            // commit the unique index waited for, including all of its lines.
            let existing: PgJournalRow = sqlx::query_as(
                "SELECT tenant_id, id, company_code, entry_no, posting_date, currency, memo, status, version, reverses_id, reversed_by_id, created_by, posted_by, created_at, posted_at
                 FROM ovf_acc.journal_entry
                 WHERE tenant_id=$1 AND company_code=$2 AND idempotency_key=$3",
            )
            .bind(params.tenant_id)
            .bind(&params.company_code)
            .bind(&params.idempotency_key)
            .fetch_one(&mut **tx)
            .await?;
            return params.replay(Self::hydrate_journal(tx, existing).await?);
        };

        Self::validate_accounts_tx(
            tx,
            params.tenant_id,
            &params.company_code,
            &params.currency,
            &params.lines,
        )
        .await?;

        for line in &params.lines {
            sqlx::query(
                "INSERT INTO ovf_acc.journal_line (tenant_id, journal_id, line_no, company_code, account_code, debit, credit, description)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
            )
            .bind(params.tenant_id)
            .bind(id)
            .bind(line.line_no)
            .bind(&params.company_code)
            .bind(&line.account_code)
            .bind(line.debit)
            .bind(line.credit)
            .bind(&line.description)
            .execute(&mut **tx)
            .await?;
        }

        Self::hydrate_journal(tx, row).await
    }

    // All ledger writers share this transaction-scoped lock, including reversals
    // and journals coming from other modules. A preview never holds this lock.
    async fn lock_ledger(
        tx: &mut Transaction<'_, Postgres>,
        tenant: Uuid,
        company: &str,
    ) -> Result<()> {
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(format!("ovf_acc:{tenant}:{company}"))
            .execute(&mut **tx)
            .await?;
        Ok(())
    }

    pub(crate) async fn post_journal_in_tx(
        tx: &mut Transaction<'_, Postgres>,
        params: PostJournalParams,
    ) -> Result<JournalEntry> {
        let row: Option<PgJournalRow> = sqlx::query_as(
            "SELECT tenant_id, id, company_code, entry_no, posting_date, currency, memo, status, version, reverses_id, reversed_by_id, created_by, posted_by, created_at, posted_at
             FROM ovf_acc.journal_entry
             WHERE tenant_id=$1 AND company_code=$2 AND id=$3
             FOR UPDATE",
        )
        .bind(params.tenant_id)
        .bind(&params.company_code)
        .bind(params.journal_id)
        .fetch_optional(&mut **tx)
        .await?;
        let Some(row) = row else {
            return Err(AccountingError::NotFound);
        };
        let current = Self::hydrate_journal(tx, row).await?;
        if current.status != JournalStatus::Draft {
            return Err(AccountingError::Conflict(
                "only draft journal entries can be posted".into(),
            ));
        }
        if current.version != params.expected_version {
            return Err(AccountingError::Conflict(format!(
                "version conflict: expected {}, current {}",
                params.expected_version, current.version
            )));
        }

        Self::validate_accounts_tx(
            tx,
            params.tenant_id,
            &params.company_code,
            &current.currency,
            &current.lines,
        )
        .await?;

        Self::lock_ledger(tx, params.tenant_id, &params.company_code).await?;
        if current.lines.iter().any(|line| line.account_code == "911") {
            let ledger = Self::fetch_gl_entries(
                tx,
                params.tenant_id,
                &params.company_code,
                None,
                None,
                Some(current.posting_date),
            )
            .await?;
            let rows: Vec<PgAccountRow> = sqlx::query_as(
                "SELECT tenant_id, company_code, code, name, account_type, currency, is_active, created_at
                 FROM ovf_acc.account WHERE tenant_id=$1 AND company_code=$2 AND currency=$3",
            ).bind(params.tenant_id).bind(&params.company_code).bind(&current.currency)
             .fetch_all(&mut **tx).await?;
            let accounts = rows
                .into_iter()
                .map(Account::try_from)
                .collect::<Result<Vec<_>>>()?;
            crate::financial::validate_close(&current, &ledger, &accounts)?;
        }

        let entry_no = Self::allocate_entry_no(
            tx,
            params.tenant_id,
            &params.company_code,
            current.posting_date,
        )
        .await?;

        let updated: PgJournalRow = sqlx::query_as(
            "UPDATE ovf_acc.journal_entry
             SET status='posted', entry_no=$4, version=version+1, posted_by=$5, posted_at=now()
             WHERE tenant_id=$1 AND company_code=$2 AND id=$3
             RETURNING tenant_id, id, company_code, entry_no, posting_date, currency, memo, status, version, reverses_id, reversed_by_id, created_by, posted_by, created_at, posted_at",
        )
        .bind(params.tenant_id)
        .bind(&params.company_code)
        .bind(params.journal_id)
        .bind(&entry_no)
        .bind(&params.actor_id)
        .fetch_one(&mut **tx)
        .await?;

        for line in &current.lines {
            sqlx::query(
                "INSERT INTO ovf_acc.gl_entry (tenant_id, id, company_code, journal_id, entry_no, line_no, posting_date, account_code, currency, debit, credit, description)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
            )
            .bind(params.tenant_id)
            .bind(Uuid::new_v4())
            .bind(&params.company_code)
            .bind(current.id)
            .bind(&entry_no)
            .bind(line.line_no)
            .bind(current.posting_date)
            .bind(&line.account_code)
            .bind(&current.currency)
            .bind(line.debit)
            .bind(line.credit)
            .bind(&line.description)
            .execute(&mut **tx)
            .await?;
        }

        sqlx::query(
            "INSERT INTO ovf_acc.outbox (tenant_id, id, journal_id, event_type, payload)
             VALUES ($1, $2, $3, 'accounting.journal_posted', $4)",
        )
        .bind(params.tenant_id)
        .bind(Uuid::new_v4())
        .bind(current.id)
        .bind(json!({
            "tenant_id": params.tenant_id,
            "company_code": params.company_code,
            "journal_id": current.id,
            "entry_no": entry_no,
            "posted_by": params.actor_id,
        }))
        .execute(&mut **tx)
        .await?;

        Self::hydrate_journal(tx, updated).await
    }

    async fn validate_accounts_tx(
        tx: &mut Transaction<'_, Postgres>,
        tenant_id: Uuid,
        company_code: &str,
        currency: &str,
        lines: &[JournalLine],
    ) -> Result<()> {
        for line in lines {
            let row: Option<(String, bool)> = sqlx::query_as(
                "SELECT currency, is_active FROM ovf_acc.account
                 WHERE tenant_id=$1 AND company_code=$2 AND code=$3",
            )
            .bind(tenant_id)
            .bind(company_code)
            .bind(&line.account_code)
            .fetch_optional(&mut **tx)
            .await?;
            let Some((acct_currency, is_active)) = row else {
                return Err(AccountingError::Validation(format!(
                    "unknown account '{}' in company '{}'",
                    line.account_code, company_code
                )));
            };
            if !is_active {
                return Err(AccountingError::Validation(format!(
                    "account '{}' is inactive",
                    line.account_code
                )));
            }
            if acct_currency != currency {
                return Err(AccountingError::Validation(format!(
                    "account '{}' currency '{}' does not match journal currency '{}'",
                    line.account_code, acct_currency, currency
                )));
            }
        }
        Ok(())
    }
}

pub(crate) async fn pg_rights(
    tx: &mut Transaction<'_, Postgres>,
    tenant: Uuid,
    user: &str,
) -> Result<Rights> {
    let row=sqlx::query_as::<_,(i64,sqlx::types::Json<std::collections::BTreeMap<String,crate::access::CompanyRole>>,sqlx::types::Json<BTreeMap<String,UnitGrant>>)>("SELECT version,grants,unit_grants FROM ovf_acc.company_rights WHERE tenant_id=$1 AND user_id=$2 ORDER BY version DESC LIMIT 1")
          .bind(tenant).bind(user).fetch_optional(&mut **tx).await?;
    Ok(row
        .map(|(version, grants, units)| Rights {
            units: units.0,
            version,
            companies: grants.0,
        })
        .unwrap_or_default())
}

pub(crate) async fn pg_companies(
    tx: &mut Transaction<'_, Postgres>,
    tenant: Uuid,
) -> Result<Vec<Company>> {
    let rows = sqlx::query_as::<_, Company>(
        "SELECT code,name,parent,version FROM ovf_acc.company WHERE tenant_id=$1",
    )
    .bind(tenant)
    .fetch_all(&mut **tx)
    .await?;
    let codes = sqlx::query_scalar::<_, String>(
        "SELECT company_code FROM ovf_acc.account WHERE tenant_id=$1 UNION SELECT code FROM ovf_acc.company_space WHERE tenant_id=$1",
    )
    .bind(tenant)
    .fetch_all(&mut **tx)
    .await?;
    Ok(company::directory(rows, codes))
}

#[async_trait]
impl AccountingStore for PgAccountingStore {
    async fn modules(
        &self,
        tenant: Uuid,
        code: &str,
        user: &str,
        change: Option<Update>,
    ) -> Result<Modules> {
        let mut tx = self.scoped(tenant).await?;
        if change.is_some() {
            // Serialize pins against disabling a module, including the first edit.
            sqlx::query("SELECT code FROM ovf_acc.company_space WHERE tenant_id=$1 AND code=$2 FOR UPDATE")
                .bind(tenant).bind(code).fetch_one(&mut *tx).await?;
        }
        let rows = sqlx::query_as::<_, (String, i64, Vec<String>)>(
            "SELECT DISTINCT ON (owner_id) owner_id,version,ids FROM ovf_acc.erp_modules
             WHERE tenant_id=$1 AND company=$2 AND owner_id IN ('',$3)
             ORDER BY owner_id,version DESC",
        )
        .bind(tenant)
        .bind(code)
        .bind(user)
        .fetch_all(&mut *tx)
        .await?;
        let mut state = Modules { company: code.into(), ..Default::default() };
        for (owner, version, ids) in rows {
            if owner.is_empty() {
                (state.version, state.enabled) = (version, ids);
            } else {
                (state.pin_version, state.pins) = (version, ids);
            }
        }
        if let Some(update) = change {
            let pins = matches!(update, Update::Pins(..));
            state.apply(update)?;
            let (owner, version, ids) = if pins {
                (user, state.pin_version, &state.pins)
            } else {
                ("", state.version, &state.enabled)
            };
            sqlx::query("INSERT INTO ovf_acc.erp_modules(tenant_id,company,owner_id,version,ids,updated_by)
                         VALUES ($1,$2,$3,$4,$5,$6)")
                .bind(tenant).bind(code).bind(owner).bind(version).bind(ids).bind(user)
                .execute(&mut *tx).await?;
        }
        tx.commit().await?;
        Ok(state)
    }

    async fn policy(&self, tenant: Uuid, code: &str) -> Result<Policy> {
        let mut tx = self.scoped(tenant).await?;
        let row=sqlx::query_as::<_,(i64,sqlx::types::Json<std::collections::BTreeMap<String,Vec<ovf_engine::approval::ApprovalLevel>>>)>("SELECT version,rules FROM ovf_acc.approval_policy WHERE tenant_id=$1 AND company=$2 ORDER BY version DESC LIMIT 1")
            .bind(tenant).bind(code).fetch_optional(&mut *tx).await?;
        tx.commit().await?;
        Ok(row
            .map(|(version, rules)| Policy {
                version,
                rules: rules.0,
            })
            .unwrap_or_default())
    }
    async fn save_policy(
        &self,
        tenant: Uuid,
        by: &str,
        code: &str,
        mut policy: Policy,
    ) -> Result<Policy> {
        let mut tx = self.scoped(tenant).await?;
        let result=sqlx::query("INSERT INTO ovf_acc.approval_policy(tenant_id,company,version,rules,updated_by)
            SELECT $1,$2,$3+1::bigint,$4,$5 WHERE $3=(SELECT coalesce(max(version),0) FROM ovf_acc.approval_policy WHERE tenant_id=$1 AND company=$2)
            ON CONFLICT DO NOTHING")
            .bind(tenant).bind(code).bind(policy.version).bind(sqlx::types::Json(&policy.rules)).bind(by)
            .execute(&mut *tx).await?;
        if result.rows_affected() != 1 {
            return Err(company::stale());
        }
        tx.commit().await?;
        policy.version += 1;
        Ok(policy)
    }
    async fn document_space(&self, tenant: Uuid, code: &str) -> Result<Uuid> {
        let mut tx = self.scoped(tenant).await?;
        let query = "SELECT space_id FROM ovf_acc.company_space WHERE tenant_id=$1 AND code=$2";
        let current = sqlx::query_scalar(query)
            .bind(tenant)
            .bind(code)
            .fetch_optional(&mut *tx)
            .await?;
        if let Some(id) = current {
            tx.commit().await?;
            return Ok(id);
        }
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 10004))")
            .bind(tenant.to_string())
            .execute(&mut *tx)
            .await?;
        let rows = pg_companies(&mut tx, tenant).await?;
        if !rows.iter().any(|c| c.code == code) {
            return Err(crate::AccountingError::Denied);
        }
        let primary: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM ovf_acc.company_space WHERE tenant_id=$1 AND space_id=$1)",
        )
        .bind(tenant)
        .fetch_one(&mut *tx)
        .await?;
        let id = if !primary && (rows.len() == 1 || code == "OVF-VN") {
            tenant
        } else {
            Uuid::new_v4()
        };
        sqlx::query("INSERT INTO ovf_acc.company_space(tenant_id,code,space_id) VALUES ($1,$2,$3) ON CONFLICT(tenant_id,code) DO NOTHING")
        .bind(tenant).bind(code).bind(id).execute(&mut *tx).await?;
        let id = sqlx::query_scalar(query)
            .bind(tenant)
            .bind(code)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(id)
    }
    async fn rights(&self, tenant: Uuid, user: &str) -> Result<Rights> {
        let mut tx = self.scoped(tenant).await?;
        let rights = pg_rights(&mut tx, tenant, user).await?;
        tx.commit().await?;
        Ok(rights)
    }
    async fn save_rights(
        &self,
        tenant: Uuid,
        by: &str,
        user: &str,
        mut next: Rights,
    ) -> Result<Rights> {
        let mut tx = self.scoped(tenant).await?;
        let result=sqlx::query("INSERT INTO ovf_acc.company_rights(tenant_id,user_id,version,grants,updated_by,unit_grants)
            SELECT $1,$2,$3+1::bigint,$4,$5,$6 WHERE $3=(SELECT coalesce(max(version),0) FROM ovf_acc.company_rights WHERE tenant_id=$1 AND user_id=$2)
            ON CONFLICT DO NOTHING")
            .bind(tenant).bind(user).bind(next.version).bind(sqlx::types::Json(&next.companies)).bind(by).bind(sqlx::types::Json(&next.units))
            .execute(&mut *tx).await?;
        if result.rows_affected() != 1 {
            return Err(company::stale());
        }
        tx.commit().await?;
        next.version += 1;
        Ok(next)
    }
    async fn companies(&self, tenant: Uuid) -> Result<Vec<Company>> {
        let mut tx = self.scoped(tenant).await?;
        let rows = pg_companies(&mut tx, tenant).await?;
        tx.commit().await?;
        Ok(rows)
    }

    async fn save_company(&self, tenant: Uuid, user: &str, change: Change) -> Result<Company> {
        let mut tx = self.scoped(tenant).await?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 10004))")
            .bind(tenant.to_string())
            .execute(&mut *tx)
            .await?;
        let rows = pg_companies(&mut tx, tenant).await?;
        let company = company::checked(&rows, change)?;
        if let Some(parent) = &company.parent {
            sqlx::query(
                "INSERT INTO ovf_acc.company(tenant_id,code,name,version,updated_by)
                VALUES ($1,$2,$2,1,$3) ON CONFLICT DO NOTHING",
            )
            .bind(tenant)
            .bind(parent)
            .bind(user)
            .execute(&mut *tx)
            .await?;
        }
        sqlx::query("INSERT INTO ovf_acc.company(tenant_id,code,name,parent,version,updated_by)
             VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id,code) DO UPDATE
             SET name=EXCLUDED.name,parent=EXCLUDED.parent,version=EXCLUDED.version,updated_at=now(),updated_by=EXCLUDED.updated_by")
            .bind(tenant).bind(&company.code).bind(&company.name).bind(&company.parent)
            .bind(company.version).bind(user).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(company)
    }

    async fn group_report(
        &self,
        tenant: Uuid,
        user: &str,
        period: Period,
        members: Vec<String>,
        changes: Option<Worksheet>,
    ) -> Result<GroupReport> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            .execute(&mut *tx)
            .await?;
        Self::set_tenant(&mut tx, tenant).await?;
        if company::subtree(&pg_companies(&mut tx, tenant).await?, &period.company)? != members {
            return Err(AccountingError::Denied);
        }
        let accounts=sqlx::query_as::<_,PgAccountRow>("SELECT tenant_id,company_code,code,name,account_type,currency,is_active,created_at
            FROM ovf_acc.account WHERE tenant_id=$1 AND company_code=ANY($2) AND currency=$3 ORDER BY company_code,code")
            .bind(tenant).bind(&members).bind(&period.currency).fetch_all(&mut *tx).await?
            .into_iter().map(Account::try_from).collect::<Result<Vec<_>>>()?;
        let entries=sqlx::query_as::<_,PgGlRow>("SELECT tenant_id,id,company_code,journal_id,entry_no,line_no,posting_date,account_code,currency,debit,credit,description,created_at
           FROM ovf_acc.gl_entry WHERE tenant_id=$1 AND company_code=ANY($2) AND posting_date<=$3")
            .bind(tenant).bind(&members).bind(period.to).fetch_all(&mut *tx).await?
            .into_iter().map(GlEntry::from).collect();
        let saved=sqlx::query_scalar::<_,sqlx::types::Json<Worksheet>>("SELECT worksheet FROM ovf_acc.consolidation
            WHERE tenant_id=$1 AND root=$2 AND start_date=$3 AND end_date=$4 AND currency=$5 ORDER BY version DESC LIMIT 1")
            .bind(tenant).bind(&period.company).bind(period.from).bind(period.to).bind(&period.currency)
            .fetch_optional(&mut *tx).await?.map(|row|row.0).unwrap_or_default();
        let write = changes.is_some();
        let result = company::consolidate(&period, members, accounts, entries, saved, changes)?;
        if write {
            let insert=sqlx::query("INSERT INTO ovf_acc.consolidation (tenant_id,root,start_date,end_date,currency,version,worksheet,created_by)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING")
              .bind(tenant).bind(&period.company).bind(period.from).bind(period.to).bind(&period.currency)
              .bind(result.sheet.version).bind(sqlx::types::Json(&result.sheet)).bind(user).execute(&mut *tx).await;
            match insert {
                Ok(r) if r.rows_affected() == 1 => {}
                Err(e)
                    if !e
                        .as_database_error()
                        .is_some_and(|e| e.code().as_deref() == Some("40001")) =>
                {
                    return Err(e.into())
                }
                _ => {
                    return Err(AccountingError::Conflict(
                        "Kỳ hợp nhất vừa được cập nhật.".into(),
                    ))
                }
            }
        }
        tx.commit().await?;
        Ok(result)
    }

    async fn create_account(&self, params: CreateAccountParams) -> Result<Account> {
        let mut tx = self.scoped(params.tenant_id).await?;
        let inserted: Option<PgAccountRow> = sqlx::query_as(
            "INSERT INTO ovf_acc.account (tenant_id, company_code, code, name, account_type, currency)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT DO NOTHING
             RETURNING tenant_id, company_code, code, name, account_type, currency, is_active, created_at",
        )
        .bind(params.tenant_id)
        .bind(&params.company_code)
        .bind(&params.code)
        .bind(&params.name)
        .bind(params.account_type.as_str())
        .bind(&params.currency)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(row) = inserted else {
            return Err(AccountingError::Conflict(format!(
                "account '{}' already exists in company '{}'",
                params.code, params.company_code
            )));
        };
        tx.commit().await?;
        Account::try_from(row)
    }

    async fn list_accounts(&self, tenant_id: Uuid, company_code: &str) -> Result<Vec<Account>> {
        let mut tx = self.scoped(tenant_id).await?;
        let rows: Vec<PgAccountRow> = sqlx::query_as(
            "SELECT tenant_id, company_code, code, name, account_type, currency, is_active, created_at
             FROM ovf_acc.account
             WHERE tenant_id=$1 AND company_code=$2
             ORDER BY code ASC",
        )
        .bind(tenant_id)
        .bind(company_code)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        rows.into_iter().map(Account::try_from).collect()
    }

    async fn create_journal_draft(&self, params: CreateJournalDraftParams) -> Result<JournalEntry> {
        let mut tx = self.scoped(params.tenant_id).await?;
        let entry = Self::create_journal_draft_in_tx(&mut tx, params).await?;
        tx.commit().await?;
        Ok(entry)
    }

    async fn list_journals(
        &self,
        tenant_id: Uuid,
        company_code: &str,
    ) -> Result<Vec<JournalEntry>> {
        let mut tx = self.scoped(tenant_id).await?;
        let rows: Vec<PgJournalRow> = sqlx::query_as(
            "SELECT tenant_id, id, company_code, entry_no, posting_date, currency, memo, status, version, reverses_id, reversed_by_id, created_by, posted_by, created_at, posted_at
             FROM ovf_acc.journal_entry
             WHERE tenant_id=$1 AND company_code=$2
             ORDER BY created_at DESC, id DESC
             LIMIT 100",
        )
        .bind(tenant_id)
        .bind(company_code)
        .fetch_all(&mut *tx)
        .await?;
        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            out.push(Self::hydrate_journal(&mut tx, row).await?);
        }
        tx.commit().await?;
        Ok(out)
    }

    async fn journal_id_by_key(&self, tenant_id: Uuid, company_code: &str, key: &str) -> Result<Option<Uuid>> {
        let mut tx = self.scoped(tenant_id).await?;
        let id = sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM ovf_acc.journal_entry WHERE tenant_id=$1 AND company_code=$2 AND idempotency_key=$3"
        ).bind(tenant_id).bind(company_code).bind(key).fetch_optional(&mut *tx).await?;
        tx.commit().await?;
        Ok(id)
    }

    async fn read_journal(
        &self,
        tenant_id: Uuid,
        company_code: &str,
        id: Uuid,
    ) -> Result<JournalEntry> {
        let mut tx = self.scoped(tenant_id).await?;
        let row: Option<PgJournalRow> = sqlx::query_as(
            "SELECT tenant_id, id, company_code, entry_no, posting_date, currency, memo, status, version, reverses_id, reversed_by_id, created_by, posted_by, created_at, posted_at
             FROM ovf_acc.journal_entry
             WHERE tenant_id=$1 AND company_code=$2 AND id=$3",
        )
        .bind(tenant_id)
        .bind(company_code)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(row) = row else {
            return Err(AccountingError::NotFound);
        };
        let entry = Self::hydrate_journal(&mut tx, row).await?;
        tx.commit().await?;
        Ok(entry)
    }

    async fn post_journal(&self, params: PostJournalParams) -> Result<JournalEntry> {
        let mut tx = self.scoped(params.tenant_id).await?;
        let entry = Self::post_journal_in_tx(&mut tx, params).await?;
        tx.commit().await?;
        Ok(entry)
    }

    async fn reverse_journal(
        &self,
        params: ReverseJournalParams,
    ) -> Result<(JournalEntry, JournalEntry)> {
        let mut tx = self.scoped(params.tenant_id).await?;
        let row: Option<PgJournalRow> = sqlx::query_as(
            "SELECT tenant_id, id, company_code, entry_no, posting_date, currency, memo, status, version, reverses_id, reversed_by_id, created_by, posted_by, created_at, posted_at
             FROM ovf_acc.journal_entry
             WHERE tenant_id=$1 AND company_code=$2 AND id=$3
             FOR UPDATE",
        )
        .bind(params.tenant_id)
        .bind(&params.company_code)
        .bind(params.journal_id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(row) = row else {
            return Err(AccountingError::NotFound);
        };
        let original = Self::hydrate_journal(&mut tx, row).await?;
        if original.status != JournalStatus::Posted {
            return Err(AccountingError::Conflict(
                "only posted journal entries can be reversed".into(),
            ));
        }
        if original.version != params.expected_version {
            return Err(AccountingError::Conflict(format!(
                "version conflict: expected {}, current {}",
                params.expected_version, original.version
            )));
        }

        validate_reversal_date(original.posting_date, params.reversal_date)?;
        let rev_id = Uuid::new_v4();
        Self::lock_ledger(&mut tx, params.tenant_id, &params.company_code).await?;
        let rev_no = Self::allocate_entry_no(
            &mut tx,
            params.tenant_id,
            &params.company_code,
            params.reversal_date,
        )
        .await?;
        let rev_memo = format!(
            "Reversal of {}: {}",
            original.entry_no.as_deref().unwrap_or(""),
            params.reason
        );

        let rev_row: PgJournalRow = sqlx::query_as(
            "INSERT INTO ovf_acc.journal_entry (tenant_id, id, company_code, entry_no, posting_date, currency, memo, status, version, idempotency_key, reverses_id, created_by, posted_by, posted_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'posted', 1, $8, $9, $10, $10, now())
             ON CONFLICT (tenant_id, company_code, idempotency_key)
             WHERE idempotency_key IS NOT NULL DO NOTHING
             RETURNING tenant_id, id, company_code, entry_no, posting_date, currency, memo, status, version, reverses_id, reversed_by_id, created_by, posted_by, created_at, posted_at",
        )
        .bind(params.tenant_id)
        .bind(rev_id)
        .bind(&params.company_code)
        .bind(&rev_no)
        .bind(params.reversal_date)
        .bind(&original.currency)
        .bind(&rev_memo)
        .bind(&params.idempotency_key)
        .bind(original.id)
        .bind(&params.actor_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(journal_key_conflict)?;

        for line in &original.lines {
            // Swap debit <-> credit for exact mirror reversal
            sqlx::query(
                "INSERT INTO ovf_acc.journal_line (tenant_id, journal_id, line_no, company_code, account_code, debit, credit, description)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
            )
            .bind(params.tenant_id)
            .bind(rev_id)
            .bind(line.line_no)
            .bind(&params.company_code)
            .bind(&line.account_code)
            .bind(line.credit)
            .bind(line.debit)
            .bind(&line.description)
            .execute(&mut *tx)
            .await?;

            sqlx::query(
                "INSERT INTO ovf_acc.gl_entry (tenant_id, id, company_code, journal_id, entry_no, line_no, posting_date, account_code, currency, debit, credit, description)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
            )
            .bind(params.tenant_id)
            .bind(Uuid::new_v4())
            .bind(&params.company_code)
            .bind(rev_id)
            .bind(&rev_no)
            .bind(line.line_no)
            .bind(params.reversal_date)
            .bind(&line.account_code)
            .bind(&original.currency)
            .bind(line.credit)
            .bind(line.debit)
            .bind(Some(rev_memo.clone()))
            .execute(&mut *tx)
            .await?;
        }

        let orig_updated: PgJournalRow = sqlx::query_as(
            "UPDATE ovf_acc.journal_entry
             SET status='reversed', reversed_by_id=$4, version=version+1
             WHERE tenant_id=$1 AND company_code=$2 AND id=$3
             RETURNING tenant_id, id, company_code, entry_no, posting_date, currency, memo, status, version, reverses_id, reversed_by_id, created_by, posted_by, created_at, posted_at",
        )
        .bind(params.tenant_id)
        .bind(&params.company_code)
        .bind(original.id)
        .bind(rev_id)
        .fetch_one(&mut *tx)
        .await?;

        sqlx::query(
            "INSERT INTO ovf_acc.outbox (tenant_id, id, journal_id, event_type, payload)
             VALUES ($1, $2, $3, 'accounting.journal_reversed', $4)",
        )
        .bind(params.tenant_id)
        .bind(Uuid::new_v4())
        .bind(original.id)
        .bind(json!({
            "tenant_id": params.tenant_id,
            "company_code": params.company_code,
            "original_journal_id": original.id,
            "reversal_journal_id": rev_id,
            "reversal_entry_no": rev_no,
            "reason": params.reason,
            "actor_id": params.actor_id,
        }))
        .execute(&mut *tx)
        .await?;

        let orig_hydrated = Self::hydrate_journal(&mut tx, orig_updated).await?;
        let rev_hydrated = Self::hydrate_journal(&mut tx, rev_row).await?;
        tx.commit().await?;
        Ok((orig_hydrated, rev_hydrated))
    }

    async fn list_gl_entries(
        &self,
        tenant_id: Uuid,
        company_code: &str,
        account_code: Option<&str>,
        from_date: Option<NaiveDate>,
        to_date: Option<NaiveDate>,
    ) -> Result<Vec<GlEntry>> {
        let mut tx = self.scoped(tenant_id).await?;
        let entries = Self::fetch_gl_entries(
            &mut tx,
            tenant_id,
            company_code,
            account_code,
            from_date,
            to_date,
        )
        .await?;
        tx.commit().await?;
        Ok(entries)
    }

    async fn account_ledger_data(
        &self,
        tenant_id: Uuid,
        company_code: &str,
        account_code: &str,
        from_date: Option<NaiveDate>,
        to_date: Option<NaiveDate>,
    ) -> Result<AccountLedgerData> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(&mut *tx)
            .await?;
        Self::set_tenant(&mut tx, tenant_id).await?;

        let account = sqlx::query_as::<_, PgAccountRow>(
            "SELECT tenant_id, company_code, code, name, account_type, currency, is_active, created_at
             FROM ovf_acc.account WHERE tenant_id=$1 AND company_code=$2 AND code=$3",
        )
        .bind(tenant_id)
        .bind(company_code)
        .bind(account_code)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(AccountingError::NotFound)?
        .try_into()?;
        let opening_balance = match from_date {
            Some(date) => {
                sqlx::query_scalar(
                    "SELECT COALESCE(SUM(debit - credit), 0)
                     FROM ovf_acc.gl_entry
                     WHERE tenant_id=$1 AND company_code=$2 AND account_code=$3 AND posting_date < $4",
                )
                .bind(tenant_id)
                .bind(company_code)
                .bind(account_code)
                .bind(date)
                .fetch_one(&mut *tx)
                .await?
            }
            None => Decimal::ZERO,
        };
        let entries = Self::fetch_gl_entries(
            &mut tx,
            tenant_id,
            company_code,
            Some(account_code),
            from_date,
            to_date,
        )
        .await?;
        tx.commit().await?;
        Ok(AccountLedgerData {
            account,
            opening_balance,
            entries,
        })
    }
}

/// Tenant-isolated in-memory Accounting store for tests and ephemeral local development.
#[derive(Default)]
struct MemoryAccState {
    modules: BTreeMap<(Uuid, String), Modules>,
    pins: BTreeMap<(Uuid, String, String), (i64, Vec<String>)>,
    policies: BTreeMap<(Uuid, String), Policy>,
    spaces: BTreeMap<(Uuid, String), Uuid>,
    rights: BTreeMap<(Uuid, String), Rights>,
    companies: BTreeMap<(Uuid, String), Company>,
    sheets: BTreeMap<(Uuid, Period), Worksheet>,
    accounts: BTreeMap<(Uuid, String, String), Account>,
    journals: BTreeMap<(Uuid, Uuid), JournalEntry>,
    idempotency: BTreeMap<(Uuid, String, String), Uuid>,
    counters: BTreeMap<(Uuid, String, String), i64>,
    gl_entries: Vec<GlEntry>,
}

#[derive(Default)]
pub struct MemoryAccountingStore {
    state: RwLock<MemoryAccState>,
}

impl MemoryAccountingStore {
    pub fn new() -> Self {
        Self::default()
    }

    fn sort_gl_entries(entries: &mut [GlEntry]) {
        entries.sort_by(|a, b| {
            a.posting_date
                .cmp(&b.posting_date)
                .then_with(|| a.created_at.cmp(&b.created_at))
                .then_with(|| a.entry_no.cmp(&b.entry_no))
                .then_with(|| a.line_no.cmp(&b.line_no))
                .then_with(|| a.id.cmp(&b.id))
        });
    }
}

impl MemoryAccState {
    fn directory(&self, tenant: Uuid) -> Vec<Company> {
        company::directory(
            self.companies
                .iter()
                .filter(|((id, _), _)| *id == tenant)
                .map(|(_, r)| r.clone())
                .collect(),
            self.accounts
                .keys()
                .filter(|(id, _, _)| *id == tenant)
                .map(|(_, code, _)| code.clone())
                .chain(
                    self.spaces
                        .keys()
                        .filter(|(id, _)| *id == tenant)
                        .map(|(_, code)| code.clone()),
                ),
        )
    }
}

#[async_trait]
impl AccountingStore for MemoryAccountingStore {
    async fn modules(
        &self,
        tenant: Uuid,
        code: &str,
        user: &str,
        change: Option<Update>,
    ) -> Result<Modules> {
        let mut store = self.state.write().await;
        let key = (tenant, code.to_owned());
        let pin_key = (tenant, code.to_owned(), user.to_owned());
        let mut state = store.modules.get(&key).cloned().unwrap_or_else(|| Modules {
            company: code.into(),
            ..Default::default()
        });
        if let Some((version, ids)) = store.pins.get(&pin_key) {
            state.pin_version = *version;
            state.pins.clone_from(ids);
        }
        if let Some(update) = change {
            let pins = matches!(update, Update::Pins(..));
            state.apply(update)?;
            if pins {
                store.pins.insert(pin_key, (state.pin_version, state.pins.clone()));
            } else {
                store.modules.insert(key, Modules {
                    company: code.into(), enabled: state.enabled.clone(),
                    version: state.version, ..Default::default()
                });
            }
        }
        Ok(state)
    }

    async fn policy(&self, tenant: Uuid, code: &str) -> Result<Policy> {
        Ok(self
            .state
            .read()
            .await
            .policies
            .get(&(tenant, code.to_owned()))
            .cloned()
            .unwrap_or_default())
    }
    async fn save_policy(
        &self,
        tenant: Uuid,
        _by: &str,
        code: &str,
        mut policy: Policy,
    ) -> Result<Policy> {
        let mut state = self.state.write().await;
        let entry = state.policies.entry((tenant, code.to_owned())).or_default();
        if policy.version != entry.version {
            return Err(company::stale());
        }
        policy.version += 1;
        *entry = policy.clone();
        Ok(policy)
    }
    async fn document_space(&self, tenant: Uuid, code: &str) -> Result<Uuid> {
        let mut state = self.state.write().await;
        let rows = state.directory(tenant);
        if !rows.iter().any(|c| c.code == code) {
            return Err(crate::AccountingError::Denied);
        }
        let primary = state
            .spaces
            .iter()
            .any(|((t, _), id)| *t == tenant && *id == tenant);
        Ok(*state
            .spaces
            .entry((tenant, code.to_owned()))
            .or_insert_with(|| {
                if !primary && (rows.len() == 1 || code == "OVF-VN") {
                    tenant
                } else {
                    Uuid::new_v4()
                }
            }))
    }
    async fn rights(&self, tenant: Uuid, user: &str) -> Result<Rights> {
        Ok(self
            .state
            .read()
            .await
            .rights
            .get(&(tenant, user.to_owned()))
            .cloned()
            .unwrap_or_default())
    }
    async fn save_rights(
        &self,
        tenant: Uuid,
        _by: &str,
        user: &str,
        mut next: Rights,
    ) -> Result<Rights> {
        let mut state = self.state.write().await;
        let entry = state.rights.entry((tenant, user.to_owned())).or_default();
        if entry.version != next.version {
            return Err(company::stale());
        }
        next.version += 1;
        *entry = next.clone();
        Ok(next)
    }
    async fn companies(&self, tenant: Uuid) -> Result<Vec<Company>> {
        Ok(self.state.read().await.directory(tenant))
    }
    async fn save_company(&self, tenant: Uuid, _user: &str, change: Change) -> Result<Company> {
        let mut state = self.state.write().await;
        let company = company::checked(&state.directory(tenant), change)?;
        if let Some(parent) = &company.parent {
            state
                .companies
                .entry((tenant, parent.clone()))
                .or_insert_with(|| Company {
                    code: parent.clone(),
                    name: parent.clone(),
                    version: 1,
                    parent: None,
                });
        }
        state
            .companies
            .insert((tenant, company.code.clone()), company.clone());
        Ok(company)
    }
    async fn group_report(
        &self,
        tenant: Uuid,
        _user: &str,
        period: Period,
        members: Vec<String>,
        changes: Option<Worksheet>,
    ) -> Result<GroupReport> {
        let mut state = self.state.write().await;
        if company::subtree(&state.directory(tenant), &period.company)? != members {
            return Err(AccountingError::Denied);
        }
        let accounts = state
            .accounts
            .values()
            .filter(|a| a.tenant_id == tenant && members.contains(&a.company_code))
            .cloned()
            .collect();
        let ledger = state
            .gl_entries
            .iter()
            .filter(|e| {
                e.tenant_id == tenant
                    && members.contains(&e.company_code)
                    && e.posting_date <= period.to
            })
            .cloned()
            .collect();
        let key = (tenant, period);
        let saved = state.sheets.get(&key).cloned().unwrap_or_default();
        let write = changes.is_some();
        let result = company::consolidate(&key.1, members, accounts, ledger, saved, changes)?;
        if write {
            state.sheets.insert(key, result.sheet.clone());
        }
        Ok(result)
    }
    async fn create_account(&self, params: CreateAccountParams) -> Result<Account> {
        let mut guard = self.state.write().await;
        let key = (
            params.tenant_id,
            params.company_code.clone(),
            params.code.clone(),
        );
        if guard.accounts.contains_key(&key) {
            return Err(AccountingError::Conflict(format!(
                "account '{}' already exists in company '{}'",
                params.code, params.company_code
            )));
        }
        let acct = Account {
            tenant_id: params.tenant_id,
            company_code: params.company_code,
            code: params.code,
            name: params.name,
            account_type: params.account_type,
            currency: params.currency,
            is_active: true,
            created_at: Utc::now(),
        };
        guard.accounts.insert(key, acct.clone());
        Ok(acct)
    }

    async fn list_accounts(&self, tenant_id: Uuid, company_code: &str) -> Result<Vec<Account>> {
        let guard = self.state.read().await;
        Ok(guard
            .accounts
            .values()
            .filter(|a| a.tenant_id == tenant_id && a.company_code == company_code)
            .cloned()
            .collect())
    }

    async fn create_journal_draft(&self, params: CreateJournalDraftParams) -> Result<JournalEntry> {
        let mut guard = self.state.write().await;
        if let Some(ref key) = params.idempotency_key {
            let ikey = (params.tenant_id, params.company_code.clone(), key.clone());
            if let Some(&existing_id) = guard.idempotency.get(&ikey) {
                if let Some(existing) = guard.journals.get(&(params.tenant_id, existing_id)) {
                    return params.replay(existing.clone());
                }
            }
        }

        for line in &params.lines {
            let Some(acct) = guard.accounts.get(&(
                params.tenant_id,
                params.company_code.clone(),
                line.account_code.clone(),
            )) else {
                return Err(AccountingError::Validation(format!(
                    "unknown account '{}' in company '{}'",
                    line.account_code, params.company_code
                )));
            };
            if !acct.is_active {
                return Err(AccountingError::Validation(format!(
                    "account '{}' is inactive",
                    line.account_code
                )));
            }
            if acct.currency != params.currency {
                return Err(AccountingError::Validation(format!(
                    "account '{}' currency '{}' does not match journal currency '{}'",
                    line.account_code, acct.currency, params.currency
                )));
            }
        }

        let id = Uuid::new_v4();
        let entry = JournalEntry {
            tenant_id: params.tenant_id,
            id,
            company_code: params.company_code.clone(),
            entry_no: None,
            posting_date: params.posting_date,
            currency: params.currency,
            memo: params.memo,
            status: JournalStatus::Draft,
            version: 1,
            reverses_id: None,
            reversed_by_id: None,
            created_by: params.actor_id,
            posted_by: None,
            created_at: Utc::now(),
            posted_at: None,
            lines: params.lines,
        };
        if let Some(ref key) = params.idempotency_key {
            guard
                .idempotency
                .insert((params.tenant_id, params.company_code, key.clone()), id);
        }
        guard.journals.insert((params.tenant_id, id), entry.clone());
        Ok(entry)
    }

    async fn list_journals(
        &self,
        tenant_id: Uuid,
        company_code: &str,
    ) -> Result<Vec<JournalEntry>> {
        let guard = self.state.read().await;
        let mut items: Vec<JournalEntry> = guard
            .journals
            .values()
            .filter(|j| j.tenant_id == tenant_id && j.company_code == company_code)
            .cloned()
            .collect();
        items.sort_by(|a, b| {
            b.created_at
                .cmp(&a.created_at)
                .then_with(|| b.id.cmp(&a.id))
        });
        Ok(items)
    }

    async fn journal_id_by_key(&self, tenant_id: Uuid, company_code: &str, key: &str) -> Result<Option<Uuid>> {
        let guard = self.state.read().await;
        Ok(guard.idempotency.get(&(tenant_id, company_code.to_owned(), key.to_owned())).copied())
    }

    async fn read_journal(
        &self,
        tenant_id: Uuid,
        company_code: &str,
        id: Uuid,
    ) -> Result<JournalEntry> {
        let guard = self.state.read().await;
        let Some(entry) = guard.journals.get(&(tenant_id, id)) else {
            return Err(AccountingError::NotFound);
        };
        if entry.company_code != company_code {
            return Err(AccountingError::NotFound);
        }
        Ok(entry.clone())
    }

    async fn post_journal(&self, params: PostJournalParams) -> Result<JournalEntry> {
        let mut guard = self.state.write().await;
        let Some(existing) = guard
            .journals
            .get(&(params.tenant_id, params.journal_id))
            .cloned()
        else {
            return Err(AccountingError::NotFound);
        };
        if existing.company_code != params.company_code {
            return Err(AccountingError::NotFound);
        }
        if existing.status != JournalStatus::Draft {
            return Err(AccountingError::Conflict(
                "only draft journal entries can be posted".into(),
            ));
        }
        if existing.version != params.expected_version {
            return Err(AccountingError::Conflict(format!(
                "version conflict: expected {}, current {}",
                params.expected_version, existing.version
            )));
        }

        if existing.lines.iter().any(|line| line.account_code == "911") {
            let ledger: Vec<_> = guard
                .gl_entries
                .iter()
                .filter(|e| {
                    e.tenant_id == params.tenant_id
                        && e.company_code == params.company_code
                        && e.currency == existing.currency
                })
                .cloned()
                .collect();
            let accounts: Vec<_> = guard
                .accounts
                .values()
                .filter(|a| {
                    a.tenant_id == params.tenant_id
                        && a.company_code == params.company_code
                        && a.currency == existing.currency
                })
                .cloned()
                .collect();
            crate::financial::validate_close(&existing, &ledger, &accounts)?;
        }
        let series_key = format!("JE-{:04}-", existing.posting_date.year());
        let counter = guard
            .counters
            .entry((
                params.tenant_id,
                params.company_code.clone(),
                series_key.clone(),
            ))
            .or_insert(0);
        *counter += 1;
        let entry_no = format!("{series_key}{:04}", *counter);

        let now = Utc::now();
        let mut posted = existing;
        posted.status = JournalStatus::Posted;
        posted.entry_no = Some(entry_no.clone());
        posted.version += 1;
        posted.posted_by = Some(params.actor_id);
        posted.posted_at = Some(now);

        for line in &posted.lines {
            guard.gl_entries.push(GlEntry {
                tenant_id: params.tenant_id,
                id: Uuid::new_v4(),
                company_code: params.company_code.clone(),
                journal_id: posted.id,
                entry_no: entry_no.clone(),
                line_no: line.line_no,
                posting_date: posted.posting_date,
                account_code: line.account_code.clone(),
                currency: posted.currency.clone(),
                debit: line.debit,
                credit: line.credit,
                description: line.description.clone(),
                created_at: now,
            });
        }
        guard
            .journals
            .insert((params.tenant_id, posted.id), posted.clone());
        Ok(posted)
    }

    async fn reverse_journal(
        &self,
        params: ReverseJournalParams,
    ) -> Result<(JournalEntry, JournalEntry)> {
        let mut guard = self.state.write().await;
        let Some(original) = guard
            .journals
            .get(&(params.tenant_id, params.journal_id))
            .cloned()
        else {
            return Err(AccountingError::NotFound);
        };
        if original.company_code != params.company_code {
            return Err(AccountingError::NotFound);
        }
        if original.status != JournalStatus::Posted {
            return Err(AccountingError::Conflict(
                "only posted journal entries can be reversed".into(),
            ));
        }
        if original.version != params.expected_version {
            return Err(AccountingError::Conflict(format!(
                "version conflict: expected {}, current {}",
                params.expected_version, original.version
            )));
        }

        validate_reversal_date(original.posting_date, params.reversal_date)?;
        let rev_id = Uuid::new_v4();
        if let Some(key) = params.idempotency_key {
            let ikey = (params.tenant_id, params.company_code.clone(), key);
            let Entry::Vacant(slot) = guard.idempotency.entry(ikey) else {
                return Err(journal_key_conflict());
            };
            slot.insert(rev_id);
        }
        let series_key = format!("JE-{:04}-", params.reversal_date.year());
        let counter = guard
            .counters
            .entry((
                params.tenant_id,
                params.company_code.clone(),
                series_key.clone(),
            ))
            .or_insert(0);
        *counter += 1;
        let rev_no = format!("{series_key}{:04}", *counter);

        let now = Utc::now();
        let rev_memo = format!(
            "Reversal of {}: {}",
            original.entry_no.as_deref().unwrap_or(""),
            params.reason
        );
        let rev_lines: Vec<JournalLine> = original
            .lines
            .iter()
            .map(|l| JournalLine {
                line_no: l.line_no,
                account_code: l.account_code.clone(),
                debit: l.credit,
                credit: l.debit,
                description: l.description.clone(),
            })
            .collect();

        let reversal = JournalEntry {
            tenant_id: params.tenant_id,
            id: rev_id,
            company_code: params.company_code.clone(),
            entry_no: Some(rev_no.clone()),
            posting_date: params.reversal_date,
            currency: original.currency.clone(),
            memo: rev_memo.clone(),
            status: JournalStatus::Posted,
            version: 1,
            reverses_id: Some(original.id),
            reversed_by_id: None,
            created_by: params.actor_id.clone(),
            posted_by: Some(params.actor_id),
            created_at: now,
            posted_at: Some(now),
            lines: rev_lines.clone(),
        };

        for line in &rev_lines {
            guard.gl_entries.push(GlEntry {
                tenant_id: params.tenant_id,
                id: Uuid::new_v4(),
                company_code: params.company_code.clone(),
                journal_id: rev_id,
                entry_no: rev_no.clone(),
                line_no: line.line_no,
                posting_date: params.reversal_date,
                account_code: line.account_code.clone(),
                currency: reversal.currency.clone(),
                debit: line.debit,
                credit: line.credit,
                description: Some(rev_memo.clone()),
                created_at: now,
            });
        }

        let mut updated_original = original;
        updated_original.status = JournalStatus::Reversed;
        updated_original.reversed_by_id = Some(rev_id);
        updated_original.version += 1;

        guard.journals.insert(
            (params.tenant_id, updated_original.id),
            updated_original.clone(),
        );
        guard
            .journals
            .insert((params.tenant_id, rev_id), reversal.clone());

        Ok((updated_original, reversal))
    }

    async fn list_gl_entries(
        &self,
        tenant_id: Uuid,
        company_code: &str,
        account_code: Option<&str>,
        from_date: Option<NaiveDate>,
        to_date: Option<NaiveDate>,
    ) -> Result<Vec<GlEntry>> {
        let guard = self.state.read().await;
        let mut entries: Vec<GlEntry> = guard
            .gl_entries
            .iter()
            .filter(|e| {
                e.tenant_id == tenant_id
                    && e.company_code == company_code
                    && account_code.is_none_or(|c| e.account_code == c)
                    && from_date.is_none_or(|from| e.posting_date >= from)
                    && to_date.is_none_or(|to| e.posting_date <= to)
            })
            .cloned()
            .collect();
        Self::sort_gl_entries(&mut entries);
        Ok(entries)
    }

    async fn account_ledger_data(
        &self,
        tenant_id: Uuid,
        company_code: &str,
        account_code: &str,
        from_date: Option<NaiveDate>,
        to_date: Option<NaiveDate>,
    ) -> Result<AccountLedgerData> {
        let guard = self.state.read().await;
        let account = guard
            .accounts
            .get(&(tenant_id, company_code.to_owned(), account_code.to_owned()))
            .ok_or(AccountingError::NotFound)?
            .clone();
        let mut opening_balance = Decimal::ZERO;
        let mut entries = Vec::new();
        for entry in guard.gl_entries.iter().filter(|entry| {
            entry.tenant_id == tenant_id
                && entry.company_code == company_code
                && entry.account_code == account_code
        }) {
            if from_date.is_some_and(|date| entry.posting_date < date) {
                opening_balance += entry.debit - entry.credit;
            } else if to_date.is_none_or(|date| entry.posting_date <= date) {
                entries.push(entry.clone());
            }
        }
        Self::sort_gl_entries(&mut entries);
        Ok(AccountLedgerData {
            account,
            opening_balance,
            entries,
        })
    }
}
