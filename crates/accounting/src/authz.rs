use crate::error::{AccountingError, Result};
use cedar_policy::{
    Authorizer, Context, Decision, Entities, EntityId, EntityTypeName, EntityUid, PolicySet,
    Request,
};
use ovf_engine::Principal;
use serde_json::json;
use std::str::FromStr;
use uuid::Uuid;

const POLICY_SOURCE: &str = include_str!("../policies/accounting.cedar");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccountingAction {
    Read,
    List,
    Report,
    CreateDraft,
    Post,
    Reverse,
    ManageAccounts,
}

impl AccountingAction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::List => "list",
            Self::Report => "report",
            Self::CreateDraft => "create_draft",
            Self::Post => "post",
            Self::Reverse => "reverse",
            Self::ManageAccounts => "manage_accounts",
        }
    }
}

pub struct AccountingAuthorizer {
    policies: PolicySet,
}

impl AccountingAuthorizer {
    pub fn new() -> Result<Self> {
        let policies: PolicySet = POLICY_SOURCE
            .parse()
            .map_err(|e: cedar_policy::ParseErrors| AccountingError::Internal(e.to_string()))?;
        Ok(Self { policies })
    }

    pub fn authorize(
        &self,
        actor: &Principal,
        resource_tenant: Uuid,
        company_code: &str,
        resource_id: &str,
        action: AccountingAction,
    ) -> Result<()> {
        let uid = |kind: &str, id: &str| -> Result<EntityUid> {
            let ty = EntityTypeName::from_str(kind)
                .map_err(|e| AccountingError::Internal(e.to_string()))?;
            let eid = EntityId::from_str(id).expect("EntityId parsing is infallible");
            Ok(EntityUid::from_type_name_and_id(ty, eid))
        };

        let context = Context::from_json_value(
            json!({
                "actor_tenant": actor.tenant_id().to_string(),
                "resource_tenant": resource_tenant.to_string(),
                "roles": actor.capability_role_names(),
                "company_code": company_code,
                "action_name": action.as_str(),
            }),
            None,
        )
        .map_err(|e| AccountingError::Internal(e.to_string()))?;

        let request = Request::new(
            uid("User", actor.user_id())?,
            uid("Action", action.as_str())?,
            uid("LedgerResource", &format!("{resource_tenant}:{company_code}:{resource_id}"))?,
            context,
            None,
        )
        .map_err(|e| AccountingError::Internal(e.to_string()))?;

        let response = Authorizer::new().is_authorized(&request, &self.policies, &Entities::empty());
        if response.decision() == Decision::Allow
            && response.diagnostics().errors().next().is_none()
        {
            Ok(())
        } else {
            Err(AccountingError::Denied)
        }
    }
}

