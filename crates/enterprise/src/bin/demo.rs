//! Local fixture CLI only. Not an identity provider and not safe as an internet-facing API.
use anyhow::{bail, Context};
use ovf_enterprise::{vnd, Actor, ApprovalStore, RequestKey, Role};
use uuid::Uuid;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let cmd = args.first().map(String::as_str).unwrap_or("help");
    if cmd == "help" {
        println!("demo migrate | submit <tenant-uuid> <request-uuid> <VND> | read <tenant> <id> | approve|reject <tenant> <id> <version> <manager|director>");
        return Ok(());
    }
    if std::env::var("ERP_P0_DEMO").as_deref() != Ok("1") {
        bail!("set ERP_P0_DEMO=1 only for disposable local data");
    }
    let store =
        ApprovalStore::connect(&std::env::var("DATABASE_URL").context("DATABASE_URL required")?)
            .await?;
    if cmd == "migrate" {
        store.migrate().await?;
        return Ok(());
    }
    if args.len() < 3 {
        bail!("tenant UUID and request UUID required");
    }
    let key = RequestKey {
        tenant_id: args[1].parse::<Uuid>()?,
        id: args[2].parse::<Uuid>()?,
    };
    let employee =
        Actor::from_trusted_claims(key.tenant_id, "demo-employee".into(), Role::Employee)?;
    let row = match cmd {
        "submit" => {
            store
                .submit(&employee, key, vnd(args.get(3).context("amount")?)?)
                .await?
        }
        "read" => store.read(&employee, key).await?,
        "approve" | "reject" => {
            let role = match args.get(4).map(String::as_str) {
                Some("manager") => Role::Manager,
                Some("director") => Role::Director,
                _ => bail!("manager or director required"),
            };
            let actor =
                Actor::from_trusted_claims(key.tenant_id, format!("demo-{}", args[4]), role)?;
            store
                .decide(
                    &actor,
                    key,
                    args.get(3).context("version")?.parse()?,
                    cmd == "approve",
                )
                .await?
        }
        _ => bail!("unknown command"),
    };
    println!("{}", serde_json::to_string_pretty(&row)?);
    Ok(())
}
