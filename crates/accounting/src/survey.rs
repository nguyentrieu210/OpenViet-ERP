use crate::{
    service::validate_code,
    store::{CreateJournalDraftParams, PostJournalParams},
    AccountingAction, AccountingAuthorizer, AccountingError, JournalLine, PgAccountingStore,
    Result,
};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use ovf_engine::Principal;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sqlx::{Postgres, Transaction};
use std::sync::Arc;
use uuid::Uuid;

const CURRENCY: &str = "VND";

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SurveyEventKind {
    SurveyAssigned,
    SurveyCompleted,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SurveyEvent {
    pub version: u8,
    pub source_tenant_id: Uuid,
    pub id: Uuid,
    pub resource_id: Uuid,
    pub resource_version: i64,
    pub kind: SurveyEventKind,
    pub occurred_at: DateTime<Utc>,
}

impl SurveyEvent {
    pub fn validate(&self) -> Result<()> {
        if self.version != 1
            || self.source_tenant_id.is_nil()
            || self.id.is_nil()
            || self.resource_id.is_nil()
            || self.resource_version <= 0
        {
            return Err(validation("invalid GIS survey event v1"));
        }
        Ok(())
    }
}

#[derive(Serialize)]
pub struct SurveyEventReceipt {
    event_id: Uuid,
    survey_expense_id: Option<Uuid>,
    status: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RegisterSurveyExpense {
    pub source_tenant_id: Uuid,
    pub project_id: Uuid,
    pub assigned_revision: i64,
    pub company_code: String,
    pub requester_id: String,
    pub reviewer1_id: String,
    pub reviewer2_id: String,
    pub amount_vnd: String,
    pub expense_account_code: String,
    pub payable_account_code: String,
    pub posting_date: NaiveDate,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct SurveyExpense {
    pub id: Uuid,
    pub source_tenant_id: Uuid,
    pub project_id: Uuid,
    pub assignment_id: Uuid,
    pub assigned_revision: i64,
    pub company_code: String,
    pub requester_id: String,
    pub reviewer1_id: String,
    pub reviewer2_id: String,
    #[serde(serialize_with = "serialize_integer")]
    pub amount_vnd: i64,
    pub expense_account_code: String,
    pub payable_account_code: String,
    pub posting_date: NaiveDate,
    pub registered_by: String,
    pub registered_at: DateTime<Utc>,
    pub completion_event_id: Option<Uuid>,
    pub completed_revision: Option<i64>,
    pub journal_id: Option<Uuid>,
    pub status: String,
    pub version: i64,
}

fn serialize_integer<S: serde::Serializer>(
    amount: &i64,
    serializer: S,
) -> std::result::Result<S::Ok, S::Error> {
    serializer.collect_str(amount)
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SurveyExpenseAction {
    Submit,
    ApproveLevelOne,
    ApproveLevelTwo,
}

impl SurveyExpenseAction {
    fn transition(self, request: &SurveyExpense) -> (&str, i64, &str, AccountingAction, &str) {
        match self {
            Self::Submit => (
                "submit", 2, "awaiting_level_one", AccountingAction::CreateDraft,
                &request.requester_id,
            ),
            Self::ApproveLevelOne => (
                "approve_level_one", 3, "awaiting_level_two", AccountingAction::Post,
                &request.reviewer1_id,
            ),
            Self::ApproveLevelTwo => (
                "approve_level_two", 4, "posted", AccountingAction::Post,
                &request.reviewer2_id,
            ),
        }
    }
}

#[derive(Serialize)]
pub struct ProjectExpenseReport {
    project_id: Uuid,
    company_code: String,
    currency: &'static str,
    posted_claims: i64,
    expense_debit: String,
    expense_credit: String,
    actual_cost_vnd: String,
}

#[derive(Serialize)]
pub struct SurveyExpenseList {
    claims: Vec<SurveyExpenseListItem>,
    next_before: Option<Uuid>,
}

#[derive(Serialize)]
struct SurveyExpenseListItem {
    #[serde(flatten)]
    claim: SurveyExpense,
    allowed_actions: Vec<SurveyExpenseAction>,
}

pub struct SurveyExpenseService {
    authorizer: Arc<AccountingAuthorizer>,
    store: Arc<PgAccountingStore>,
}

fn validation(message: &str) -> AccountingError {
    AccountingError::Validation(message.into())
}

fn parse_vnd(raw: &str) -> Result<i64> {
    if raw.is_empty() || raw.len() > 13 || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return Err(validation("amount_vnd must be a positive whole number up to 1 trillion"));
    }
    raw.parse::<i64>()
        .ok()
        .filter(|amount| (1..=1_000_000_000_000).contains(amount))
        .ok_or_else(|| validation("amount_vnd must be a positive whole number up to 1 trillion"))
}

fn valid_subject(subject: &str) -> bool {
    subject == subject.trim()
        && (1..=200).contains(&subject.chars().count())
        && !subject.chars().any(char::is_control)
}

impl SurveyExpenseService {
    pub fn new(authorizer: Arc<AccountingAuthorizer>, store: Arc<PgAccountingStore>) -> Self {
        Self { authorizer, store }
    }

    async fn authorize(
        &self,
        actor: &Principal,
        company: &str,
        action: AccountingAction,
    ) -> Result<()> {
        crate::access::check(self.store.as_ref(),actor,company,action).await?;
        self.authorizer
            .authorize(actor, actor.tenant_id(), company, "survey_expense", action)
    }

    async fn authorize_locked(&self,tx:&mut Transaction<'_,Postgres>,actor:&Principal,company:&str,action:AccountingAction)->Result<()> {
        if !actor.can_access_workbench(){return Err(AccountingError::Denied)}
        if !crate::access::is_admin(actor){
            let rows=crate::store::pg_companies(tx,actor.tenant_id()).await?;
            let rights=crate::store::pg_rights(tx,actor.tenant_id(),actor.user_id()).await?;
            crate::access::evaluate(&rows,&rights,company,action)?;
        }
        self.authorizer.authorize(actor,actor.tenant_id(),company,"survey_expense",action)
    }

    pub async fn authorize_project_report(&self, actor: &Principal, company: &str) -> Result<String> {
        let company = validate_code(company, "company")?;
        self.authorize(actor, &company, AccountingAction::Report).await?;
        Ok(company)
    }

    pub async fn register(
        &self,
        actor: &Principal,
        assignment_id: Uuid,
        mut input: RegisterSurveyExpense,
    ) -> Result<SurveyExpense> {
        input.company_code = validate_code(&input.company_code, "company_code")?;
        self.authorize(actor, &input.company_code, AccountingAction::ManageAccounts).await?;
        input.expense_account_code = validate_code(&input.expense_account_code, "expense_account_code")?;
        input.payable_account_code = validate_code(&input.payable_account_code, "payable_account_code")?;
        let amount = parse_vnd(&input.amount_vnd)?;
        if assignment_id.is_nil() || input.source_tenant_id.is_nil() || input.project_id.is_nil()
            || input.assigned_revision <= 0 || !(1..=9999).contains(&input.posting_date.year())
        {
            return Err(validation("invalid GIS assignment or ERP posting date"));
        }
        if ![&input.requester_id, &input.reviewer1_id, &input.reviewer2_id]
            .into_iter().all(|id| valid_subject(id))
            || input.requester_id == input.reviewer1_id
            || input.requester_id == input.reviewer2_id
            || input.reviewer1_id == input.reviewer2_id
        {
            return Err(validation("requester and the two reviewers must be distinct verified user IDs"));
        }
        let tenant = actor.tenant_id();
        let mut tx = self.store.scoped(tenant).await?;
        Self::validate_chart(
            &mut tx, tenant, &input.company_code, &input.expense_account_code,
            &input.payable_account_code,
        ).await?;
        sqlx::query(
            "INSERT INTO ovf_acc.survey_expense
                (tenant_id, id, source_tenant_id, project_id, assignment_id, assigned_revision, company_code,
                 requester_id, reviewer1_id, reviewer2_id, amount_vnd, expense_account_code,
                 payable_account_code, posting_date, registered_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
             ON CONFLICT (tenant_id, source_tenant_id, assignment_id) DO NOTHING",
        )
        .bind(tenant).bind(Uuid::new_v4()).bind(input.source_tenant_id).bind(input.project_id)
        .bind(assignment_id).bind(input.assigned_revision).bind(&input.company_code)
        .bind(&input.requester_id).bind(&input.reviewer1_id).bind(&input.reviewer2_id)
        .bind(amount).bind(&input.expense_account_code).bind(&input.payable_account_code)
        .bind(input.posting_date).bind(actor.user_id())
        .execute(&mut *tx).await?;
        let request = Self::assignment(&mut tx, tenant, input.source_tenant_id, assignment_id).await?;
        if request.project_id != input.project_id
            || request.assigned_revision != input.assigned_revision
            || request.company_code != input.company_code
            || request.requester_id != input.requester_id
            || request.reviewer1_id != input.reviewer1_id
            || request.reviewer2_id != input.reviewer2_id
            || request.amount_vnd != amount
            || request.expense_account_code != input.expense_account_code
            || request.payable_account_code != input.payable_account_code
            || request.posting_date != input.posting_date
        {
            return Err(AccountingError::Conflict("assignment already registered for different ERP terms".into()));
        }
        tx.commit().await?;
        Ok(request)
    }

    async fn assignment(
        tx: &mut Transaction<'_, Postgres>,
        tenant: Uuid,
        source: Uuid,
        assignment: Uuid,
    ) -> Result<SurveyExpense> {
        sqlx::query_as(
            "SELECT * FROM ovf_acc.survey_expense
             WHERE tenant_id=$1 AND source_tenant_id=$2 AND assignment_id=$3 FOR UPDATE",
        )
        .bind(tenant).bind(source).bind(assignment)
        .fetch_optional(&mut **tx).await?
        .ok_or(AccountingError::NotFound)
    }

    /// The integration adapter determines the tenant from the verified directional event source.
    pub async fn receive_verified(
        &self,
        tenant: Uuid,
        event: SurveyEvent,
    ) -> Result<SurveyEventReceipt> {
        event.validate()?;
        let envelope = serde_json::to_value(&event)
            .map_err(|error| AccountingError::Internal(error.to_string()))?;
        let mut tx = self.store.scoped(tenant).await?;
        let inserted = sqlx::query(
            "INSERT INTO ovf_acc.survey_event_receipt (tenant_id, event_id, envelope)
             VALUES ($1,$2,$3) ON CONFLICT (tenant_id, event_id) DO NOTHING",
        )
        .bind(tenant).bind(event.id).bind(&envelope).execute(&mut *tx).await?;
        if inserted.rows_affected() == 0 {
            let existing: serde_json::Value = sqlx::query_scalar(
                "SELECT envelope FROM ovf_acc.survey_event_receipt WHERE tenant_id=$1 AND event_id=$2",
            )
            .bind(tenant).bind(event.id).fetch_one(&mut *tx).await?;
            if existing != envelope {
                return Err(AccountingError::Conflict("GIS event ID already used for a different payload".into()));
            }
        }
        let mut receipt = SurveyEventReceipt {
            event_id: event.id,
            survey_expense_id: None,
            status: "acknowledged".to_owned(),
        };
        if event.kind == SurveyEventKind::SurveyCompleted {
            let mut request = Self::assignment(
                &mut tx, tenant, event.source_tenant_id, event.resource_id,
            ).await?;
            match request.completion_event_id {
                Some(id) if id == event.id => {}
                Some(_) => return Err(AccountingError::Conflict("GIS assignment already completed".into())),
                None if event.resource_version <= request.assigned_revision => {
                    return Err(AccountingError::Conflict("GIS completion must follow the registered assignment revision".into()));
                }
                None => {
                    request = sqlx::query_as(
                        "UPDATE ovf_acc.survey_expense
                         SET completion_event_id=$3, completed_revision=$4, status='draft', version=2
                         WHERE tenant_id=$1 AND id=$2 RETURNING *",
                    )
                    .bind(tenant).bind(request.id).bind(event.id).bind(event.resource_version)
                    .fetch_one(&mut *tx).await?;
                }
            }
            receipt.survey_expense_id = Some(request.id);
            receipt.status = request.status;
        }
        tx.commit().await?;
        Ok(receipt)
    }

    pub async fn get(&self, actor: &Principal, id: Uuid) -> Result<SurveyExpense> {
        let tenant = actor.tenant_id();
        let mut tx = self.store.scoped(tenant).await?;
        let request: SurveyExpense =
            sqlx::query_as("SELECT * FROM ovf_acc.survey_expense WHERE tenant_id=$1 AND id=$2")
                .bind(tenant).bind(id).fetch_optional(&mut *tx).await?
                .ok_or(AccountingError::NotFound)?;
        self.authorize_locked(&mut tx, actor, &request.company_code, AccountingAction::Read).await?;
        if actor.user_id() != request.requester_id
            && actor.user_id() != request.reviewer1_id
            && actor.user_id() != request.reviewer2_id
        {
            self.authorize_locked(&mut tx, actor, &request.company_code, AccountingAction::ManageAccounts).await?;
        }
        tx.commit().await?;
        Ok(request)
    }

    pub async fn list(
        &self,
        actor: &Principal,
        company: &str,
        project_id: Uuid,
        before: Option<Uuid>,
    ) -> Result<SurveyExpenseList> {
        let company = validate_code(company, "company")?;
        self.authorize(actor, &company, AccountingAction::List).await?;
        let is_admin = self.authorize(actor, &company, AccountingAction::ManageAccounts).await.is_ok();
        let can_submit = self.authorize(actor, &company, AccountingAction::CreateDraft).await.is_ok();
        let can_approve = self.authorize(actor, &company, AccountingAction::Post).await.is_ok();
        let tenant = actor.tenant_id();
        let mut tx = self.store.scoped(tenant).await?;
        let mut requests: Vec<SurveyExpense> = sqlx::query_as(
            "SELECT * FROM ovf_acc.survey_expense
             WHERE tenant_id=$1 AND company_code=$2 AND project_id=$3
               AND ($4 OR $5 IN (requester_id, reviewer1_id, reviewer2_id))
               AND ($6::uuid IS NULL OR id < $6)
             ORDER BY id DESC LIMIT 101",
        )
        .bind(tenant).bind(&company).bind(project_id).bind(is_admin).bind(actor.user_id()).bind(before)
        .fetch_all(&mut *tx).await?;
        tx.commit().await?;
        let next_before = if requests.len() > 100 {
            requests.truncate(100);
            requests.last().map(|request| request.id)
        } else {
            None
        };
        let claims = requests.into_iter().map(|claim| {
            let action = match claim.version {
                2 if can_submit && claim.requester_id == actor.user_id() => Some(SurveyExpenseAction::Submit),
                3 if can_approve && claim.reviewer1_id == actor.user_id() => Some(SurveyExpenseAction::ApproveLevelOne),
                4 if can_approve && claim.reviewer2_id == actor.user_id() => Some(SurveyExpenseAction::ApproveLevelTwo),
                _ => None,
            };
            SurveyExpenseListItem { claim, allowed_actions: action.into_iter().collect() }
        }).collect();
        Ok(SurveyExpenseList { claims, next_before })
    }

    pub async fn act(
        &self,
        actor: &Principal,
        id: Uuid,
        action: SurveyExpenseAction,
        expected_version: i64,
    ) -> Result<SurveyExpense> {
        let tenant = actor.tenant_id();
        let mut tx = self.store.scoped(tenant).await?;
        let request: SurveyExpense = sqlx::query_as(
            "SELECT * FROM ovf_acc.survey_expense WHERE tenant_id=$1 AND id=$2 FOR UPDATE",
        )
        .bind(tenant).bind(id).fetch_optional(&mut *tx).await?
        .ok_or(AccountingError::NotFound)?;
        let (verb, version, status, capability, assignee) = action.transition(&request);
        self.authorize_locked(&mut tx, actor, &request.company_code, capability).await?;
        if actor.user_id() != assignee {
            return Err(AccountingError::Denied);
        }
        if expected_version != version || request.version < version {
            return Err(AccountingError::Conflict("survey expense version or state conflict".into()));
        }
        if request.version > version {
            let recorded: Option<(String, String)> = sqlx::query_as(
                "SELECT action, actor_id FROM ovf_acc.survey_expense_action
                 WHERE tenant_id=$1 AND expense_id=$2 AND expected_version=$3",
            )
            .bind(tenant).bind(id).bind(version).fetch_optional(&mut *tx).await?;
            if !recorded.is_some_and(|(name, user)| name == verb && user == actor.user_id()) {
                return Err(AccountingError::Conflict("survey expense transition replay conflict".into()));
            }
            tx.commit().await?;
            return Ok(request);
        }

        let journal_id = if matches!(action, SurveyExpenseAction::ApproveLevelTwo) {
            Some(Self::post_expense(&mut tx, tenant, &request, actor).await?)
        } else {
            None
        };
        sqlx::query(
            "INSERT INTO ovf_acc.survey_expense_action
                (tenant_id, expense_id, expected_version, action, actor_id) VALUES ($1,$2,$3,$4,$5)",
        )
        .bind(tenant).bind(id).bind(version).bind(verb).bind(actor.user_id())
        .execute(&mut *tx).await?;
        let updated = sqlx::query_as(
            "UPDATE ovf_acc.survey_expense SET status=$3, version=version+1, journal_id=$4
             WHERE tenant_id=$1 AND id=$2 RETURNING *",
        )
        .bind(tenant).bind(id).bind(status).bind(journal_id).fetch_one(&mut *tx).await?;
        tx.commit().await?;
        Ok(updated)
    }

    async fn validate_chart(
        tx: &mut Transaction<'_, Postgres>,
        tenant: Uuid,
        company: &str,
        expense_account: &str,
        payable_account: &str,
    ) -> Result<()> {
        let rows: Vec<String> = sqlx::query_scalar(
            "SELECT code FROM ovf_acc.account
             WHERE tenant_id=$1 AND company_code=$2 AND currency='VND' AND is_active
               AND ((code=$3 AND account_type='expense') OR (code=$4 AND account_type='liability'))
             ORDER BY code FOR SHARE",
        )
        .bind(tenant).bind(company).bind(expense_account).bind(payable_account)
        .fetch_all(&mut **tx).await?;
        if rows.len() != 2 {
            return Err(validation("survey expense requires active VND expense and liability accounts in the same company"));
        }
        Ok(())
    }

    async fn post_expense(
        tx: &mut Transaction<'_, Postgres>,
        tenant: Uuid,
        request: &SurveyExpense,
        actor: &Principal,
    ) -> Result<Uuid> {
        Self::validate_chart(
            tx, tenant, &request.company_code, &request.expense_account_code,
            &request.payable_account_code,
        ).await?;
        let amount = Decimal::from(request.amount_vnd);
        let draft = PgAccountingStore::create_journal_draft_in_tx(
            tx,
            CreateJournalDraftParams {
                tenant_id: tenant,
                company_code: request.company_code.clone(),
                posting_date: request.posting_date,
                currency: CURRENCY.into(),
                memo: format!("Chi phí khảo sát GIS {}", request.id),
                lines: vec![
                    JournalLine {
                        line_no: 1, account_code: request.expense_account_code.clone(),
                        debit: amount, credit: Decimal::ZERO, description: None,
                    },
                    JournalLine {
                        line_no: 2, account_code: request.payable_account_code.clone(),
                        debit: Decimal::ZERO, credit: amount, description: None,
                    },
                ],
                actor_id: actor.user_id().to_owned(),
                // The locked business record is the idempotency boundary, including for posting.
                idempotency_key: None,
            },
        ).await?;
        let posted = PgAccountingStore::post_journal_in_tx(
            tx,
            PostJournalParams {
                tenant_id: tenant,
                company_code: draft.company_code,
                journal_id: draft.id,
                expected_version: draft.version,
                actor_id: actor.user_id().to_owned(),
            },
        ).await?;
        Ok(posted.id)
    }

    pub async fn report(
        &self,
        actor: &Principal,
        company: &str,
        project_id: Uuid,
    ) -> Result<ProjectExpenseReport> {
        let company = self.authorize_project_report(actor, company).await?;
        let tenant = actor.tenant_id();
        let mut tx = self.store.scoped(tenant).await?;
        let (posted_claims, debit, credit): (i64, Decimal, Decimal) = sqlx::query_as(
            "SELECT count(DISTINCT s.id), coalesce(sum(g.debit),0), coalesce(sum(g.credit),0)
             FROM ovf_acc.survey_expense s
             JOIN ovf_acc.journal_entry j ON j.tenant_id=s.tenant_id AND j.id=s.journal_id
             LEFT JOIN ovf_acc.gl_entry g ON g.tenant_id=s.tenant_id AND g.company_code=s.company_code
               AND g.journal_id IN (j.id, j.reversed_by_id)
               AND g.currency='VND' AND g.account_code=s.expense_account_code
             WHERE s.tenant_id=$1 AND s.company_code=$2 AND s.project_id=$3",
        )
        .bind(tenant).bind(&company).bind(project_id).fetch_one(&mut *tx).await?;
        tx.commit().await?;
        Ok(ProjectExpenseReport {
            project_id,
            company_code: company,
            currency: CURRENCY,
            posted_claims,
            expense_debit: debit.normalize().to_string(),
            expense_credit: credit.normalize().to_string(),
            actual_cost_vnd: (debit - credit).normalize().to_string(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::parse_vnd;

    #[test]
    fn survey_pay_request_accepts_only_bounded_whole_vnd() {
        assert_eq!(parse_vnd("1").unwrap(), 1);
        assert_eq!(parse_vnd("1000000000000").unwrap(), 1_000_000_000_000);
        for invalid in ["", "0", "1000000000001", "-1", "0.5", "1e3", " 500", "10,000"] {
            assert!(parse_vnd(invalid).is_err(), "accepted {invalid}");
        }
    }
}
