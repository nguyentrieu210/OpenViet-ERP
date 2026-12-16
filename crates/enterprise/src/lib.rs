//! Internal application services. Actor claims must come from a trusted identity adapter.
use cedar_policy::{
    Authorizer, Context, Decision, Entities, EntityId, EntityTypeName, EntityUid, PolicySet,
    Request,
};
use rust_decimal::{prelude::ToPrimitive, Decimal};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{postgres::PgPoolOptions, PgPool, Postgres, Transaction};
use std::{str::FromStr, sync::Arc};
use uuid::Uuid;
use zen_engine::{model::DecisionContent, DecisionEngine};

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("access denied")]
    Denied,
    #[error("invalid amount: expected positive whole VND <= 1 trillion")]
    Amount,
    #[error("invalid actor")]
    Actor,
    #[error("request not found")]
    NotFound,
    #[error("conflicting request ID, version or state")]
    Conflict,
    #[error("engine: {0}")]
    Engine(String),
    #[error(transparent)]
    Db(#[from] sqlx::Error),
    #[error(transparent)]
    Migration(#[from] sqlx::migrate::MigrateError),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Employee,
    Manager,
    Director,
}
impl Role {
    fn as_str(self) -> &'static str {
        match self {
            Self::Employee => "employee",
            Self::Manager => "manager",
            Self::Director => "director",
        }
    }
}

/// Construct exclusively in an authenticated application adapter, not from untrusted HTTP JSON.
#[derive(Debug, Clone)]
pub struct Actor {
    tenant_id: Uuid,
    user_id: String,
    role: Role,
}
impl Actor {
    pub fn from_trusted_claims(tenant_id: Uuid, user_id: String, role: Role) -> Result<Self> {
        if user_id.trim().is_empty() || user_id.chars().count() > 200 {
            return Err(Error::Actor);
        }
        Ok(Self {
            tenant_id,
            user_id,
            role,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct RequestKey {
    pub tenant_id: Uuid,
    pub id: Uuid,
}
impl RequestKey {
    pub fn workflow_id(self) -> String {
        format!("erp-approval-{}-{}", self.tenant_id, self.id)
    }
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Approval {
    pub tenant_id: Uuid,
    pub id: Uuid,
    pub requester_id: String,
    #[serde(with = "rust_decimal::serde::str")]
    pub amount: Decimal,
    pub currency: String,
    pub required_role: String,
    pub rule_version: i32,
    pub status: String,
    pub version: i64,
    pub decided_by: Option<String>,
}

pub fn vnd(raw: &str) -> Result<Decimal> {
    let value = Decimal::from_str_exact(raw).map_err(|_| Error::Amount)?;
    if value.fract() != Decimal::ZERO
        || value <= Decimal::ZERO
        || value > Decimal::from(1_000_000_000_000_i64)
    {
        return Err(Error::Amount);
    }
    Ok(value.normalize())
}

const RULE_VERSION: i32 = 1;
const POLICY_SOURCE: &str = include_str!("../policies/approval.cedar");
const RULE_SOURCE: &str = include_str!("../rules/approval-v1.json");

fn authorize(
    actor: &Actor,
    key: RequestKey,
    requester: &str,
    required_role: &str,
    action: &str,
) -> Result<()> {
    let uid = |kind: &str, id: &str| -> Result<EntityUid> {
        let ty = EntityTypeName::from_str(kind).map_err(|e| Error::Engine(e.to_string()))?;
        let id = EntityId::from_str(id).expect("EntityId parsing is infallible");
        Ok(EntityUid::from_type_name_and_id(ty, id))
    };
    let policy: PolicySet = POLICY_SOURCE
        .parse()
        .map_err(|e: cedar_policy::ParseErrors| Error::Engine(e.to_string()))?;
    let context = Context::from_json_value(
        json!({
            "actor_tenant":actor.tenant_id.to_string(),
            "resource_tenant":key.tenant_id.to_string(),
            "actor_id":actor.user_id,
            "requester_id":requester,
            "role":actor.role.as_str(),
            "required_role":required_role,
        }),
        None,
    )
    .map_err(|e| Error::Engine(e.to_string()))?;
    let request = Request::new(
        uid("User", &actor.user_id)?,
        uid("Action", action)?,
        uid("Approval", &key.workflow_id())?,
        context,
        None,
    )
    .map_err(|e| Error::Engine(e.to_string()))?;
    let result = Authorizer::new().is_authorized(&request, &policy, &Entities::empty());
    if result.decision() == Decision::Allow && result.diagnostics().errors().next().is_none() {
        Ok(())
    } else {
        Err(Error::Denied)
    }
}

pub async fn approval_role(amount: Decimal) -> Result<String> {
    let amount = vnd(&amount.to_string())?.to_i64().ok_or(Error::Amount)?;
    let content: DecisionContent =
        serde_json::from_str(RULE_SOURCE).map_err(|e| Error::Engine(e.to_string()))?;
    let engine = DecisionEngine::default();
    let decision = engine
        .create_decision(Arc::new(content))
        .map_err(|e| Error::Engine(e.to_string()))?;
    let result = decision
        .evaluate(json!({"amount_vnd":amount}).into())
        .await
        .map_err(|e| Error::Engine(e.to_string()))?;
    let value = serde_json::to_value(&result.result).map_err(|e| Error::Engine(e.to_string()))?;
    match value.get("required_role").and_then(|v| v.as_str()) {
        Some("manager") => Ok("manager".into()),
        Some("director") => Ok("director".into()),
        _ => Err(Error::Engine("invalid decision output".into())),
    }
}

#[derive(Clone)]
pub struct ApprovalStore {
    pool: PgPool,
}
impl ApprovalStore {
    pub async fn connect(url: &str) -> Result<Self> {
        let pool = PgPoolOptions::new().max_connections(8).connect(url).await?;
        let bypass: bool = sqlx::query_scalar(
            "SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user",
        )
        .fetch_one(&pool)
        .await?;
        if bypass {
            return Err(Error::Engine("database role must not bypass RLS".into()));
        }
        Ok(Self { pool })
    }
    pub async fn migrate(&self) -> Result<()> {
        sqlx::migrate!("./migrations").run(&self.pool).await?;
        Ok(())
    }
    async fn scoped(&self, tenant_id: Uuid) -> Result<Transaction<'_, Postgres>> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
            .bind(tenant_id.to_string())
            .execute(&mut *tx)
            .await?;
        Ok(tx)
    }
    async fn row(
        tx: &mut Transaction<'_, Postgres>,
        key: RequestKey,
        lock: bool,
    ) -> Result<Approval> {
        let query = if lock {
            "SELECT * FROM enterprise.approval_request WHERE tenant_id=$1 AND id=$2 FOR UPDATE"
        } else {
            "SELECT * FROM enterprise.approval_request WHERE tenant_id=$1 AND id=$2"
        };
        sqlx::query_as(query)
            .bind(key.tenant_id)
            .bind(key.id)
            .fetch_optional(&mut **tx)
            .await?
            .ok_or(Error::NotFound)
    }
    pub async fn submit(
        &self,
        actor: &Actor,
        key: RequestKey,
        amount: Decimal,
    ) -> Result<Approval> {
        authorize(actor, key, &actor.user_id, "manager", "submit")?;
        let amount = vnd(&amount.to_string())?;
        let mut tx = self.scoped(actor.tenant_id).await?;
        let existing = match Self::row(&mut tx, key, true).await {
            Ok(row) => Some(row),
            Err(Error::NotFound) => None,
            Err(e) => return Err(e),
        };
        if let Some(row) = existing {
            if row.requester_id != actor.user_id || row.amount != amount {
                return Err(Error::Conflict);
            }
            tx.commit().await?;
            return Ok(row);
        }
        let role = approval_role(amount).await?;
        let inserted = sqlx::query("INSERT INTO enterprise.approval_request (tenant_id,id,requester_id,amount,currency,required_role,rule_version) VALUES ($1,$2,$3,$4,'VND',$5,$6) ON CONFLICT DO NOTHING")
            .bind(key.tenant_id).bind(key.id).bind(&actor.user_id).bind(amount).bind(role).bind(RULE_VERSION)
            .execute(&mut *tx).await?.rows_affected();
        let row = Self::row(&mut tx, key, true).await?;
        if row.requester_id != actor.user_id || row.amount != amount {
            return Err(Error::Conflict);
        }
        if inserted == 1 {
            sqlx::query("INSERT INTO enterprise.approval_audit (tenant_id,request_id,version,actor_id,action) VALUES ($1,$2,1,$3,'submit')")
                .bind(key.tenant_id).bind(key.id).bind(&actor.user_id).execute(&mut *tx).await?;
            sqlx::query(
                "INSERT INTO enterprise.approval_outbox (tenant_id,request_id) VALUES ($1,$2)",
            )
            .bind(key.tenant_id)
            .bind(key.id)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(row)
    }
    pub async fn read(&self, actor: &Actor, key: RequestKey) -> Result<Approval> {
        if actor.tenant_id != key.tenant_id {
            return Err(Error::Denied);
        }
        let mut tx = self.scoped(actor.tenant_id).await?;
        let row = Self::row(&mut tx, key, false).await?;
        authorize(actor, key, &row.requester_id, &row.required_role, "read")?;
        tx.commit().await?;
        Ok(row)
    }
    pub async fn decide(
        &self,
        actor: &Actor,
        key: RequestKey,
        expected_version: i64,
        approve: bool,
    ) -> Result<Approval> {
        if actor.tenant_id != key.tenant_id {
            return Err(Error::Denied);
        }
        let mut tx = self.scoped(actor.tenant_id).await?;
        let row = Self::row(&mut tx, key, true).await?;
        authorize(actor, key, &row.requester_id, &row.required_role, "decide")?;
        let status = if approve { "approved" } else { "rejected" };
        let action = if approve { "approve" } else { "reject" };
        if row.status == status
            && row.decided_by.as_deref() == Some(&actor.user_id)
            && expected_version.checked_add(1) == Some(row.version)
        {
            tx.commit().await?;
            return Ok(row);
        }
        if row.status != "pending" || row.version != expected_version {
            return Err(Error::Conflict);
        }
        let updated: Approval = sqlx::query_as("UPDATE enterprise.approval_request SET status=$3, version=version+1, decided_by=$4, decided_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *")
            .bind(key.tenant_id).bind(key.id).bind(status).bind(&actor.user_id).fetch_one(&mut *tx).await?;
        sqlx::query("INSERT INTO enterprise.approval_audit (tenant_id,request_id,version,actor_id,action) VALUES ($1,$2,$3,$4,$5)")
            .bind(key.tenant_id).bind(key.id).bind(updated.version).bind(&actor.user_id).bind(action).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(updated)
    }
    /// Internal worker API: trusted task queue and database credentials, never public API.
    #[cfg(feature = "temporal")]
    pub(crate) async fn workflow_status(&self, key: RequestKey) -> Result<String> {
        let mut tx = self.scoped(key.tenant_id).await?;
        let row = Self::row(&mut tx, key, false).await?;
        tx.commit().await?;
        Ok(row.status)
    }
}

#[cfg(feature = "temporal")]
pub mod workflow;

#[cfg(test)]
mod tests {
    use super::*;
    fn actor(tenant: Uuid, name: &str, role: Role) -> Actor {
        Actor::from_trusted_claims(tenant, name.into(), role).unwrap()
    }
    #[test]
    fn exact_vnd_and_bounds() {
        assert_eq!(vnd("10000000.00").unwrap(), Decimal::from(10_000_000));
        for bad in ["0", "-1", "1.25", "1000000000001", "NaN",
            "1.00000000000000000000000000001", "9999999.999999999999999999999999999999"] {
            assert!(vnd(bad).is_err(), "unexpected amount {bad}");
        }
        assert_eq!(
            Decimal::from_str("0.1").unwrap() + Decimal::from_str("0.2").unwrap(),
            Decimal::from_str("0.3").unwrap()
        );
    }
    #[test]
    fn cedar_tenant_role_and_separation_of_duties() {
        let tenant = Uuid::new_v4();
        let key = RequestKey {
            tenant_id: tenant,
            id: Uuid::new_v4(),
        };
        assert!(authorize(
            &actor(tenant, "alice", Role::Employee),
            key,
            "alice",
            "manager",
            "submit"
        )
        .is_ok());
        assert!(authorize(
            &actor(tenant, "bob", Role::Manager),
            key,
            "alice",
            "manager",
            "decide"
        )
        .is_ok());
        assert!(authorize(
            &actor(tenant, "bob", Role::Manager),
            key,
            "alice",
            "director",
            "decide"
        )
        .is_err());
        assert!(authorize(
            &actor(tenant, "alice", Role::Director),
            key,
            "alice",
            "director",
            "decide"
        )
        .is_err());
        assert!(authorize(
            &actor(Uuid::new_v4(), "bob", Role::Director),
            key,
            "alice",
            "manager",
            "decide"
        )
        .is_err());
        assert!(authorize(
            &actor(tenant, "bob", Role::Employee),
            key,
            "alice",
            "manager",
            "read"
        )
        .is_err());
        assert!(authorize(
            &actor(tenant, "bob", Role::Director),
            key,
            "alice",
            "director",
            "unknown"
        )
        .is_err());
    }
    #[tokio::test]
    async fn zen_threshold() {
        assert_eq!(
            approval_role(vnd("9999999").unwrap()).await.unwrap(),
            "manager"
        );
        assert_eq!(
            approval_role(vnd("10000000").unwrap()).await.unwrap(),
            "director"
        );
        assert_eq!(
            approval_role(vnd("1000000000000").unwrap()).await.unwrap(),
            "director"
        );
    }

    #[tokio::test]
    #[ignore = "requires separate PostgreSQL DATABASE_URL with NOBYPASSRLS"]
    async fn approval_retries_and_competing_decisions() {
        let store = ApprovalStore::connect(&std::env::var("DATABASE_URL").unwrap())
            .await
            .unwrap();
        store.migrate().await.unwrap();
        let tenant = Uuid::new_v4();
        let key = RequestKey { tenant_id: tenant, id: Uuid::new_v4() };
        let alice = actor(tenant, "alice", Role::Director);
        let bob = actor(tenant, "bob", Role::Manager);
        let carol = actor(tenant, "carol", Role::Director);
        let outsider = actor(Uuid::new_v4(), "carol", Role::Director);
        let amount = vnd("10000000").unwrap();
        let (a, b) = tokio::join!(
            store.submit(&alice, key, amount),
            store.submit(&alice, key, amount)
        );
        assert_eq!(a.unwrap().required_role, "director");
        assert_eq!(b.unwrap().rule_version, RULE_VERSION);
        assert!(matches!(store.submit(&bob, key, amount).await, Err(Error::Conflict)));
        assert!(matches!(store.submit(&alice, key, Decimal::ONE).await, Err(Error::Conflict)));
        for user in [&alice, &bob, &outsider] {
            assert!(matches!(store.decide(user, key, 1, true).await, Err(Error::Denied)));
        }
        assert!(matches!(store.read(&outsider, key).await, Err(Error::Denied)));
        let (yes, no) = tokio::join!(
            store.decide(&carol, key, 1, true),
            store.decide(&carol, key, 1, false)
        );
        let approved = match (yes, no) {
            (Ok(_), Err(Error::Conflict)) => true,
            (Err(Error::Conflict), Ok(_)) => false,
            other => panic!("expected one decision: {other:?}"),
        };
        let replay = store.decide(&carol, key, 1, approved).await.unwrap();
        assert_eq!(replay.version, 2);
        assert_eq!(replay.status, if approved { "approved" } else { "rejected" });
        assert_eq!(store.submit(&alice, key, amount).await.unwrap().status, replay.status);
        for (scope, expected) in [(tenant, (1, 2, 1)), (outsider.tenant_id, (0, 0, 0))] {
            let mut tx = store.scoped(scope).await.unwrap();
            let counts: (i64, i64, i64) = sqlx::query_as(
                "SELECT (SELECT count(*) FROM enterprise.approval_request WHERE id=$1),
                        (SELECT count(*) FROM enterprise.approval_audit WHERE request_id=$1),
                        (SELECT count(*) FROM enterprise.approval_outbox WHERE request_id=$1)"
            ).bind(key.id).fetch_one(&mut *tx).await.unwrap();
            assert_eq!(counts, expected);
            tx.commit().await.unwrap();
        }
    }
}
