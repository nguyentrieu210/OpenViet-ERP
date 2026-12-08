use anyhow::{bail, Context};
use ovf_enterprise::{workflow, ApprovalStore};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if std::env::var("ERP_P0_DEMO").as_deref() != Ok("1") {
        bail!("set ERP_P0_DEMO=1 only for disposable local data");
    }
    let store =
        ApprovalStore::connect(&std::env::var("DATABASE_URL").context("DATABASE_URL required")?)
            .await?;
    let client = workflow::connect(
        &std::env::var("TEMPORAL_URL").unwrap_or("http://127.0.0.1:7233".into()),
        &std::env::var("TEMPORAL_NAMESPACE").unwrap_or("default".into()),
    )
    .await?;
    match args.first().map(String::as_str) {
        Some("worker") => workflow::run_worker(store, client).await?,
        Some("dispatch") => {
            let tenant = args.get(1).context("tenant UUID required")?.parse()?;
            while workflow::dispatch_one(&store, &client, tenant).await? {}
        }
        _ => bail!("worker | dispatch <tenant-uuid>"),
    }
    Ok(())
}
