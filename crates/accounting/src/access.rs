//! Company permissions only narrow existing Framework capabilities.
use crate::{
    AccountingAction as Action, AccountingError as Error, AccountingService, AccountingStore,
    Result,
};
use ovf_engine::Principal;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CompanyRole {
    Viewer,
    Accountant,
    Director,
}
impl CompanyRole {
    pub fn permits(self, action: Action) -> bool {
        match action {
            Action::Read | Action::List | Action::Report => true,
            Action::CreateDraft => self == Self::Accountant,
            Action::Post | Action::Reverse => self == Self::Director,
            Action::ManageAccounts => false,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UnitGrant {
    #[serde(default)]
    pub branches: Vec<uuid::Uuid>,
    #[serde(default)]
    pub departments: Vec<uuid::Uuid>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Policy {
    pub version: i64,
    pub rules: BTreeMap<String, Vec<ovf_engine::approval::ApprovalLevel>>,
}
pub struct DocumentContext {
    pub company: String,
    pub space: uuid::Uuid,
    pub role: Option<CompanyRole>,
    pub units: Option<UnitGrant>,
    pub policy: Policy,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rights {
    pub version: i64,
    pub companies: BTreeMap<String, CompanyRole>,
    #[serde(default)]
    pub units: BTreeMap<String, UnitGrant>,
}

pub fn is_admin(actor: &Principal) -> bool {
    actor.can_access_workbench() && actor.capability_role_names().contains(&"admin")
}

pub(crate) async fn check(
    store: &dyn AccountingStore,
    actor: &Principal,
    code: &str,
    action: Action,
) -> Result<()> {
    if !actor.can_access_workbench() {
        return Err(Error::Denied);
    }
    if is_admin(actor) {
        return Ok(());
    }
    let rows = store.companies(actor.tenant_id()).await?;
    let rights = store.rights(actor.tenant_id(), actor.user_id()).await?;
    evaluate(&rows, &rights, code, action)
}

pub(crate) fn evaluate(
    rows: &[crate::company::Company],
    rights: &Rights,
    code: &str,
    action: Action,
) -> Result<()> {
    // Company-wide financial data has no reliable unit ownership.
    if !rights.units.contains_key(code)
        && rows.iter().any(|r| r.code == code)
        && ((rows.len() == 1 && rights.version == 0)
            || rights
                .companies
                .get(code)
                .is_some_and(|r| r.permits(action)))
    {
        Ok(())
    } else {
        Err(Error::Denied)
    }
}

impl AccountingService {
    pub async fn member_rights(&self, actor: &Principal, user: &str) -> Result<Rights> {
        if !is_admin(actor) {
            return Err(Error::Denied);
        }
        self.store.rights(actor.tenant_id(), user).await
    }
    pub async fn set_member_rights(
        &self,
        actor: &Principal,
        user: &str,
        rights: Rights,
    ) -> Result<Rights> {
        if !is_admin(actor) {
            return Err(Error::Denied);
        }
        if user.trim().is_empty() || user.chars().count() > 200 || rights.version < 0 {
            return Err(Error::Validation(
                "Thành viên hoặc phiên bản không hợp lệ.".into(),
            ));
        }
        let rows = self.store.companies(actor.tenant_id()).await?;
        if rights
            .companies
            .keys()
            .any(|k| !rows.iter().any(|r| r.code == *k))
        {
            return Err(Error::NotFound);
        }
        for (code, unit) in &rights.units {
            if !rights.companies.contains_key(code)
                || !(1..=100).contains(&(unit.branches.len() + unit.departments.len()))
            {
                return Err(Error::Validation(
                    "Chọn chi nhánh hoặc phòng ban hợp lệ.".into(),
                ));
            }
        }
        self.store
            .save_rights(actor.tenant_id(), actor.user_id(), user, rights)
            .await
    }
    pub async fn set_approval_policy(
        &self,
        actor: &Principal,
        company: &str,
        policy: Policy,
    ) -> Result<Policy> {
        if !is_admin(actor) {
            return Err(Error::Denied);
        }
        if !self
            .store
            .companies(actor.tenant_id())
            .await?
            .iter()
            .any(|c| c.code == company)
        {
            return Err(Error::NotFound);
        }
        for levels in policy.rules.values() {
            ovf_engine::approval::ApprovalRule::validate(levels).map_err(|_| {
                Error::Validation("Kiểm tra ngưỡng tiền và người duyệt từng cấp.".into())
            })?;
        }
        self.store
            .save_policy(actor.tenant_id(), actor.user_id(), company, policy)
            .await
    }

    pub async fn document_scope(
        &self,
        actor: &Principal,
        selected: Option<&str>,
    ) -> Result<(uuid::Uuid, Option<CompanyRole>)> {
        let context = self.document_context(actor, selected).await?;
        Ok((context.space, context.role))
    }
    pub async fn document_context(
        &self,
        actor: &Principal,
        selected: Option<&str>,
    ) -> Result<DocumentContext> {
        if !actor.can_access_workbench() {
            return Err(Error::Denied);
        }
        let mut rows = self.store.companies(actor.tenant_id()).await?;
        let access = if is_admin(actor) {
            Rights::default()
        } else {
            let rights = self
                .store
                .rights(actor.tenant_id(), actor.user_id())
                .await?;
            if rows.len() > 1 || rights.version > 0 {
                rows.retain(|c| rights.companies.contains_key(&c.code))
            }
            rights
        };
        let row = match selected {
            Some(code) => rows.iter().find(|r| r.code == code),
            None if rows.len() == 1 => rows.first(),
            _ => None,
        }
        .ok_or(Error::Denied)?;
        self.authorizer
            .authorize(actor, actor.tenant_id(), &row.code, "company", Action::List)?;
        let role = access.companies.get(&row.code).copied();
        if access.version > 0 && role.is_none() {
            return Err(Error::Denied);
        }
        Ok(DocumentContext {
            company: row.code.clone(),
            space: self
                .store
                .document_space(actor.tenant_id(), &row.code)
                .await?,
            role,
            units: access.units.get(&row.code).cloned(),
            policy: self.store.policy(actor.tenant_id(), &row.code).await?,
        })
    }
}
