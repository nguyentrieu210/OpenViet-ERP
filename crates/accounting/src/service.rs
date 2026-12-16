use crate::authz::{AccountingAction, AccountingAuthorizer};
use crate::error::{AccountingError, Result};
use crate::model::{
    Account, AccountLedgerReport, AccountLedgerRow, CreateAccountInput, CreateJournalInput,
    JournalEntry, JournalLine, TrialBalanceCurrencyTotal, TrialBalanceReport, TrialBalanceRow,
};
use crate::store::{
    AccountingStore, CreateAccountParams, CreateJournalDraftParams, PostJournalParams,
    ReverseJournalParams,
};
use chrono::NaiveDate;
use ovf_engine::Principal;
use rust_decimal::Decimal;
use std::{collections::BTreeMap, sync::Arc};
use uuid::Uuid;

pub(crate) fn validate_code(raw: &str, field: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 32
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        return Err(AccountingError::Validation(format!(
            "invalid {field}: expected 1..=32 ASCII alphanumeric/.-_ characters"
        )));
    }
    Ok(trimmed.to_string())
}

pub(crate) fn validate_currency(raw: &str) -> Result<String> {
    let upper = raw.trim().to_ascii_uppercase();
    if upper.len() != 3 || !upper.bytes().all(|b| b.is_ascii_uppercase()) {
        return Err(AccountingError::Validation(
            "currency must be a 3-letter ISO 4217 code (e.g. VND, USD)".into(),
        ));
    }
    Ok(upper)
}

fn journal_key(key: Option<String>) -> Result<Option<String>> {
    let key = key.as_deref().map(str::trim).filter(|k| !k.is_empty());
    if key.is_some_and(|k| k.chars().count() > 200) {
        return Err(AccountingError::BadRequest(
            "idempotency key must be at most 200 characters".into(),
        ));
    }
    Ok(key.map(str::to_owned))
}

fn parse_non_negative_decimal(raw: &str, field: &str) -> Result<Decimal> {
    let trimmed = raw.trim();
    let val = Decimal::from_str_exact(trimmed)
        .map_err(|_| AccountingError::Validation(format!("invalid decimal for {field}")))?;
    // Match numeric(20,4) before aggregation. Even 200 maximal lines fit Decimal.
    if val.is_sign_negative() || val.scale() > 4 || val >= Decimal::from(10_000_000_000_000_000_i64) {
        return Err(AccountingError::Validation(format!(
            "{field} must be non-negative and fit numeric(20,4)"
        )));
    }
    Ok(val.normalize())
}

pub struct AccountingService {
    pub(crate) authorizer: Arc<AccountingAuthorizer>,
    pub(crate) store: Arc<dyn AccountingStore>,
}

impl AccountingService {
    pub fn new(authorizer: Arc<AccountingAuthorizer>, store: Arc<dyn AccountingStore>) -> Self {
        Self { authorizer, store }
    }

    pub async fn create_account(
        &self,
        actor: &Principal,
        input: CreateAccountInput,
    ) -> Result<Account> {
        let company = validate_code(&input.company_code, "company_code")?;
        let code = validate_code(&input.code, "code")?;
        let currency = validate_currency(&input.currency)?;
        if (code == "911") != (input.account_type == crate::AccountType::Closing) {
            return Err(AccountingError::Validation("TK 911 phải thuộc nhóm kết chuyển và nhóm này chỉ dùng cho 911.".into()));
        }
        let name = input.name.trim();
        if name.is_empty() || name.chars().count() > 200 {
            return Err(AccountingError::Validation(
                "account name must be 1..=200 characters".into(),
            ));
        }

        crate::access::check(self.store.as_ref(),actor,&company,AccountingAction::ManageAccounts).await?;
        self.authorizer.authorize(
            actor,
            actor.tenant_id(),
            &company,
            &code,
            AccountingAction::ManageAccounts,
        )?;

        self.store
            .create_account(CreateAccountParams {
                tenant_id: actor.tenant_id(),
                company_code: company,
                code,
                name: name.to_string(),
                account_type: input.account_type,
                currency,
            })
            .await
    }

    pub async fn list_accounts(
        &self,
        actor: &Principal,
        company_code: &str,
    ) -> Result<Vec<Account>> {
        let company = validate_code(company_code, "company_code")?;
        crate::access::check(self.store.as_ref(),actor,&company,AccountingAction::List).await?;
        self.authorizer.authorize(
            actor,
            actor.tenant_id(),
            &company,
            "accounts",
            AccountingAction::List,
        )?;
        self.store.list_accounts(actor.tenant_id(), &company).await
    }

    pub async fn create_journal_draft(
        &self,
        actor: &Principal,
        input: CreateJournalInput,
        idempotency_key: Option<String>,
    ) -> Result<JournalEntry> {
        let company = validate_code(&input.company_code, "company_code")?;
        let currency = validate_currency(&input.currency)?;
        let memo = input.memo.trim();
        if memo.is_empty() || memo.chars().count() > 500 {
            return Err(AccountingError::Validation(
                "memo must be 1..=500 non-blank characters".into(),
            ));
        }
        if input.lines.len() < 2 || input.lines.len() > 200 {
            return Err(AccountingError::Validation(
                "journal entry requires between 2 and 200 lines".into(),
            ));
        }

        crate::access::check(self.store.as_ref(),actor,&company,AccountingAction::CreateDraft).await?;
        self.authorizer.authorize(
            actor,
            actor.tenant_id(),
            &company,
            "journal",
            AccountingAction::CreateDraft,
        )?;

        let mut total_debit = Decimal::ZERO;
        let mut total_credit = Decimal::ZERO;
        let mut parsed_lines = Vec::with_capacity(input.lines.len());

        for (idx, line) in input.lines.iter().enumerate() {
            let acct_code = validate_code(&line.account_code, "account_code")?;
            let debit = parse_non_negative_decimal(&line.debit, "debit")?;
            let credit = parse_non_negative_decimal(&line.credit, "credit")?;
            let valid_side =
                (debit > Decimal::ZERO && credit == Decimal::ZERO)
                    || (credit > Decimal::ZERO && debit == Decimal::ZERO);
            if !valid_side {
                return Err(AccountingError::Validation(format!(
                    "line {} must have strictly positive debit OR credit, not both or neither",
                    idx + 1
                )));
            }
            total_debit += debit;
            total_credit += credit;
            parsed_lines.push(JournalLine {
                line_no: i32::try_from(idx + 1)
                    .map_err(|_| AccountingError::BadRequest("too many lines".into()))?,
                account_code: acct_code,
                debit,
                credit,
                description: line
                    .description
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
            });
        }

        if total_debit <= Decimal::ZERO || total_debit != total_credit {
            return Err(AccountingError::Validation(format!(
                "journal entry is not balanced: total debit ({total_debit}) != total credit ({total_credit})"
            )));
        }

        self.store
            .create_journal_draft(CreateJournalDraftParams {
                tenant_id: actor.tenant_id(),
                company_code: company,
                posting_date: input.posting_date,
                currency,
                memo: memo.to_string(),
                lines: parsed_lines,
                actor_id: actor.user_id().to_string(),
                idempotency_key: journal_key(idempotency_key)?,
            })
            .await
    }

    pub async fn list_journals(
        &self,
        actor: &Principal,
        company_code: &str,
    ) -> Result<Vec<JournalEntry>> {
        let company = validate_code(company_code, "company_code")?;
        crate::access::check(self.store.as_ref(),actor,&company,AccountingAction::List).await?;
        self.authorizer.authorize(
            actor,
            actor.tenant_id(),
            &company,
            "journals",
            AccountingAction::List,
        )?;
        self.store.list_journals(actor.tenant_id(), &company).await
    }

    /// Resolve a stock source independently of the paginated journal list.
    pub async fn stock_journal(&self, actor: &Principal, company: &str, movement: Uuid) -> Result<Option<JournalEntry>> {
        let code = validate_code(company, "company_code")?;
        crate::access::check(self.store.as_ref(), actor, &code, AccountingAction::Read).await?;
        self.authorizer.authorize(actor, actor.tenant_id(), &code, "journal", AccountingAction::Read)?;
        let key = format!("stock:{movement}");
        match self.store.journal_id_by_key(actor.tenant_id(), &code, &key).await? {
            None => Ok(None),
            Some(id) => self.read_journal(actor, &code, id).await.map(Some),
        }
    }

    pub async fn read_journal(
        &self,
        actor: &Principal,
        company_code: &str,
        id: Uuid,
    ) -> Result<JournalEntry> {
        let company = validate_code(company_code, "company_code")?;
        crate::access::check(self.store.as_ref(),actor,&company,AccountingAction::Read).await?;
        self.authorizer.authorize(
            actor,
            actor.tenant_id(),
            &company,
            &id.to_string(),
            AccountingAction::Read,
        )?;
        self.store
            .read_journal(actor.tenant_id(), &company, id)
            .await
    }

    pub async fn post_journal(
        &self,
        actor: &Principal,
        company_code: &str,
        id: Uuid,
        expected_version: i64,
    ) -> Result<JournalEntry> {
        let company = validate_code(company_code, "company_code")?;
        if expected_version <= 0 {
            return Err(AccountingError::BadRequest(
                "expected_version must be positive".into(),
            ));
        }
        crate::access::check(self.store.as_ref(),actor,&company,AccountingAction::Post).await?;
        self.authorizer.authorize(
            actor,
            actor.tenant_id(),
            &company,
            &id.to_string(),
            AccountingAction::Post,
        )?;
        self.store
            .post_journal(PostJournalParams {
                tenant_id: actor.tenant_id(),
                company_code: company,
                journal_id: id,
                expected_version,
                actor_id: actor.user_id().to_string(),
            })
            .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn reverse_journal(
        &self,
        actor: &Principal,
        company_code: &str,
        id: Uuid,
        expected_version: i64,
        reversal_date: NaiveDate,
        reason: &str,
        idempotency_key: Option<String>,
    ) -> Result<(JournalEntry, JournalEntry)> {
        let company = validate_code(company_code, "company_code")?;
        let trimmed_reason = reason.trim();
        if trimmed_reason.is_empty() || trimmed_reason.chars().count() > 300 {
            return Err(AccountingError::Validation(
                "reversal reason must be 1..=300 non-blank characters".into(),
            ));
        }
        if expected_version <= 0 {
            return Err(AccountingError::BadRequest(
                "expected_version must be positive".into(),
            ));
        }
        crate::access::check(self.store.as_ref(),actor,&company,AccountingAction::Reverse).await?;
        self.authorizer.authorize(
            actor,
            actor.tenant_id(),
            &company,
            &id.to_string(),
            AccountingAction::Reverse,
        )?;
        self.store
            .reverse_journal(ReverseJournalParams {
                tenant_id: actor.tenant_id(),
                company_code: company,
                journal_id: id,
                expected_version,
                reversal_date,
                reason: trimmed_reason.to_string(),
                actor_id: actor.user_id().to_string(),
                idempotency_key: journal_key(idempotency_key)?,
            })
            .await
    }

    pub async fn financial_report(
        &self,
        actor: &Principal,
        company_code: &str,
        currency: &str,
        from: NaiveDate,
        to: NaiveDate,
    ) -> Result<crate::financial::FinancialReport> {
        let company = validate_code(company_code, "company_code")?;
        let currency = validate_currency(currency)?;
        crate::access::check(self.store.as_ref(),actor,&company,AccountingAction::Report).await?;
        self.authorizer.authorize(
            actor,
            actor.tenant_id(),
            &company,
            "financial",
            AccountingAction::Report,
        )?;
        if from > to {
            return Err(AccountingError::Validation(
                "Ngày bắt đầu sau ngày kết thúc.".into(),
            ));
        }
        let ledger = self
            .store
            .list_gl_entries(actor.tenant_id(), &company, None, None, Some(to))
            .await?;
        let accounts = self
            .store
            .list_accounts(actor.tenant_id(), &company)
            .await?;
        crate::financial::report(&company, &currency, from, to, &ledger, &accounts)
    }

    pub async fn trial_balance_report(
        &self,
        actor: &Principal,
        company_code: &str,
        as_of: Option<NaiveDate>,
    ) -> Result<TrialBalanceReport> {
        let company = validate_code(company_code, "company_code")?;
        crate::access::check(self.store.as_ref(),actor,&company,AccountingAction::Report).await?;
        self.authorizer.authorize(
            actor,
            actor.tenant_id(),
            &company,
            "trial_balance",
            AccountingAction::Report,
        )?;

        let gl_entries = self
            .store
            .list_gl_entries(actor.tenant_id(), &company, None, None, as_of)
            .await?;
        // Accounts can only be added. Read them after the ledger so every selected
        // entry's account is visible even if a new account was posted concurrently.
        let accounts = self
            .store
            .list_accounts(actor.tenant_id(), &company)
            .await?;

        let mut sums: BTreeMap<String, (Decimal, Decimal)> = BTreeMap::new();
        for entry in gl_entries {
            let slot = sums
                .entry(entry.account_code)
                .or_insert((Decimal::ZERO, Decimal::ZERO));
            slot.0 += entry.debit;
            slot.1 += entry.credit;
        }

        let mut rows = Vec::new();
        let mut totals_by_currency = BTreeMap::<String, (Decimal, Decimal)>::new();

        for acct in accounts {
            let (debit, credit) = sums
                .remove(&acct.code)
                .unwrap_or((Decimal::ZERO, Decimal::ZERO));
            if debit == Decimal::ZERO && credit == Decimal::ZERO {
                continue;
            }
            let (currency_debit, currency_credit) =
                totals_by_currency.entry(acct.currency.clone()).or_default();
            *currency_debit += debit;
            *currency_credit += credit;
            rows.push(TrialBalanceRow {
                account_code: acct.code,
                account_name: acct.name,
                account_type: acct.account_type,
                currency: acct.currency,
                total_debit: debit.normalize(),
                total_credit: credit.normalize(),
                net_balance: (debit - credit).normalize(),
            });
        }

        let currency_totals: Vec<_> = totals_by_currency
            .into_iter()
            .map(|(currency, (debit, credit))| TrialBalanceCurrencyTotal {
                currency,
                total_debit: debit.normalize(),
                total_credit: credit.normalize(),
                net_balance: (debit - credit).normalize(),
                balanced: debit == credit,
            })
            .collect();
        let (grand_debit, grand_credit) = match currency_totals.as_slice() {
            [] => (Some(Decimal::ZERO), Some(Decimal::ZERO)),
            [total] => (Some(total.total_debit), Some(total.total_credit)),
            _ => (None, None),
        };
        Ok(TrialBalanceReport {
            tenant_id: actor.tenant_id(),
            company_code: company,
            as_of,
            rows,
            balanced: currency_totals.iter().all(|total| total.balanced),
            currency_totals,
            grand_debit,
            grand_credit,
        })
    }

    pub async fn account_ledger_report(
        &self,
        actor: &Principal,
        company_code: &str,
        account_code: &str,
        from_date: Option<NaiveDate>,
        to_date: Option<NaiveDate>,
    ) -> Result<AccountLedgerReport> {
        let company = validate_code(company_code, "company_code")?;
        let acct_code = validate_code(account_code, "account_code")?;
        if from_date.zip(to_date).is_some_and(|(from, to)| from > to) {
            return Err(AccountingError::BadRequest(
                "ledger start date must not be after end date".into(),
            ));
        }
        crate::access::check(self.store.as_ref(),actor,&company,AccountingAction::Report).await?;
        self.authorizer.authorize(
            actor,
            actor.tenant_id(),
            &company,
            &format!("ledger:{acct_code}"),
            AccountingAction::Report,
        )?;

        let ledger = self
            .store
            .account_ledger_data(actor.tenant_id(), &company, &acct_code, from_date, to_date)
            .await?;

        let mut running = ledger.opening_balance;
        let mut total_debit = Decimal::ZERO;
        let mut total_credit = Decimal::ZERO;
        let mut rows = Vec::with_capacity(ledger.entries.len());

        for e in ledger.entries {
            total_debit += e.debit;
            total_credit += e.credit;
            running += e.debit - e.credit;
            rows.push(AccountLedgerRow {
                entry_no: e.entry_no,
                journal_id: e.journal_id,
                posting_date: e.posting_date,
                line_no: e.line_no,
                debit: e.debit.normalize(),
                credit: e.credit.normalize(),
                running_balance: running.normalize(),
                description: e.description,
            });
        }

        Ok(AccountLedgerReport {
            tenant_id: actor.tenant_id(),
            company_code: company,
            account_code: ledger.account.code,
            account_name: ledger.account.name,
            currency: ledger.account.currency,
            from_date,
            to_date,
            rows,
            opening_balance: ledger.opening_balance.normalize(),
            total_debit: total_debit.normalize(),
            total_credit: total_credit.normalize(),
            closing_balance: running.normalize(),
        })
    }
}
