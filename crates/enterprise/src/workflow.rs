//! Durable workflow observes the authoritative database decision. No approval via untrusted signal.
use super::{ApprovalStore, RequestKey};
use std::{sync::Arc, time::Duration};
use temporalio_client::{
    Client, ClientOptions, Connection, ConnectionOptions, Url, WorkflowIdConflictPolicy,
    WorkflowIdReusePolicy, WorkflowStartOptions,
};
use temporalio_macros::{activities, workflow, workflow_methods};
use temporalio_sdk::{
    activities::{ActivityContext, ActivityError},
    ActivityOptions, Runtime, Worker, WorkerOptions, WorkflowContext, WorkflowResult,
};
use uuid::Uuid;

const QUEUE: &str = "ovf-approval-v1";

#[derive(Clone)]
pub struct ApprovalActivities {
    store: ApprovalStore,
}

#[activities]
impl ApprovalActivities {
    #[activity]
    pub async fn status(
        self: Arc<Self>,
        _ctx: ActivityContext,
        key: RequestKey,
    ) -> std::result::Result<String, ActivityError> {
        self.store
            .workflow_status(key)
            .await
            .map_err(|e| anyhow::anyhow!(e).into())
    }
}

#[workflow]
#[derive(Default)]
pub struct ApprovalWorkflow;

#[workflow_methods]
impl ApprovalWorkflow {
    #[run]
    pub async fn run(ctx: &mut WorkflowContext<Self>, key: RequestKey) -> WorkflowResult<String> {
        // Database I/O is an activity; the workflow only uses replay-safe timers.
        // Bound history to one week; pending timeout is not a rejection or approval.
        for _ in 0..(7 * 24 * 60 / 5) {
            let status = ctx
                .execute_activity(
                    ApprovalActivities::status,
                    key,
                    ActivityOptions::start_to_close_timeout(Duration::from_secs(30)),
                )
                .await?;
            if status != "pending" {
                return Ok(status);
            }
            ctx.timer(Duration::from_secs(300)).await;
        }
        Ok("pending_timeout".into())
    }
}

pub async fn connect(endpoint: &str, namespace: &str) -> anyhow::Result<Client> {
    let connection =
        Connection::connect(ConnectionOptions::new(Url::parse(endpoint)?).build()).await?;
    Ok(Client::new(
        connection,
        ClientOptions::new(namespace).build(),
    )?)
}

pub async fn run_worker(store: ApprovalStore, client: Client) -> anyhow::Result<()> {
    let runtime = Runtime::from_current_tokio(Default::default())?;
    let options = WorkerOptions::new(QUEUE)
        .register_workflow::<ApprovalWorkflow>()?
        .register_activities(ApprovalActivities { store })
        .build();
    let mut worker = Worker::new(&runtime, client, options)?;
    worker.run().await?;
    Ok(())
}

/// Dispatch one durable outbox record, per trusted tenant. Keep it pending on errors.
/// Stable workflow ID prevents duplicate execution when a process crashes after start.
pub async fn dispatch_one(
    store: &ApprovalStore,
    client: &Client,
    tenant: Uuid,
) -> anyhow::Result<bool> {
    let mut tx = store.scoped(tenant).await?;
    let id: Option<Uuid> = sqlx::query_scalar("SELECT request_id FROM enterprise.approval_outbox WHERE tenant_id=$1 AND dispatched_at IS NULL ORDER BY created_at,request_id LIMIT 1 FOR UPDATE SKIP LOCKED")
        .bind(tenant).fetch_optional(&mut *tx).await?;
    let Some(id) = id else {
        tx.commit().await?;
        return Ok(false);
    };
    let key = RequestKey {
        tenant_id: tenant,
        id,
    };
    let options = WorkflowStartOptions::new(QUEUE, key.workflow_id())
        .id_reuse_policy(WorkflowIdReusePolicy::RejectDuplicate)
        .id_conflict_policy(WorkflowIdConflictPolicy::UseExisting)
        .build();
    // On a closed duplicate, fail safely and keep the outbox pending for reconciliation.
    tokio::time::timeout(
        Duration::from_secs(15),
        client.start_workflow(ApprovalWorkflow::run, key, options),
    )
    .await??;
    sqlx::query("UPDATE enterprise.approval_outbox SET dispatched_at=now() WHERE tenant_id=$1 AND request_id=$2")
        .bind(tenant).bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(true)
}
