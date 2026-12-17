//! Live PostgreSQL Accounting RLS & immutable GL trigger integration test.
use chrono::NaiveDate;
use ovf_accounting::{
    AccountType, AccountingAuthorizer, AccountingError, AccountingService, CreateAccountInput,
    CreateJournalInput, JournalLineInput, PgAccountingStore,
};
use ovf_engine::{Principal, Role};
use rust_decimal::Decimal;
use std::{env, sync::Arc};
use uuid::Uuid;

#[tokio::test]
#[ignore = "requires live PostgreSQL DATABASE_URL with a NOBYPASSRLS role"]
async fn live_postgres_accounting_rls_and_immutable_gl() {
    let db_url = env::var("DATABASE_URL").expect("DATABASE_URL must be set");
    let store = PgAccountingStore::connect(&db_url)
        .await
        .expect("connect with NOBYPASSRLS role");
    store.migrate().await.expect("apply accounting migrations");

    let svc = AccountingService::new(
        Arc::new(AccountingAuthorizer::new().unwrap()),
        Arc::new(store),
    );

    let tenant_a = Uuid::new_v4();
    let tenant_b = Uuid::new_v4();
    let admin_a = Principal::from_verified(tenant_a, "cfo_a".into(), [Role::Admin]).unwrap();
    let admin_b = Principal::from_verified(tenant_b, "cfo_b".into(), [Role::Admin]).unwrap();

    use ovf_accounting::modules::Update;
    let installed = vec!["accounting".to_owned(), "inventory".to_owned()];
    let update = || Some(Update::Enabled(0, vec!["inventory".to_owned()]));
    let (first, second) = tokio::join!(
        svc.module_settings(&admin_a, "OVF-VN", &installed, update()),
        svc.module_settings(&admin_a, "OVF-VN", &installed, update())
    );
    assert!(matches!(
        (first, second),
        (Ok(_), Err(ovf_accounting::AccountingError::Conflict(_)))
            | (Err(ovf_accounting::AccountingError::Conflict(_)), Ok(_))
    ));
    let pins = Some(Update::Pins(0, vec!["inventory".to_owned()]));
    svc.module_settings(&admin_a, " OVF-VN ", &installed, pins).await.unwrap();
    let saved = svc.module_settings(&admin_a, "OVF-VN", &installed, None).await.unwrap();
    assert_eq!(saved.pins, ["inventory"]);
    assert_eq!(saved.enabled, ["inventory"]);
    let other = svc.module_settings(&admin_b, "OVF-VN", &installed, None).await.unwrap();
    assert!(other.pins.is_empty());
    assert_eq!(other.enabled, installed);

    for (code, name, ty) in [
        ("111", "Tiền mặt", AccountType::Asset),
        ("642", "Chi phí quản lý", AccountType::Expense),
    ] {
        svc.create_account(
            &admin_a,
            CreateAccountInput {
                company_code: "OVF-VN".into(),
                code: code.into(),
                name: name.into(),
                account_type: ty,
                currency: "VND".into(),
            },
        )
        .await
        .unwrap();
    }

    let date = NaiveDate::from_ymd_opt(2026, 12, 8).unwrap();
    let input = CreateJournalInput {
        company_code: "OVF-VN".into(),
        posting_date: date,
        currency: "VND".into(),
        memo: "Bút toán kiểm thử RLS".into(),
        lines: vec![
            JournalLineInput {
                account_code: "642".into(),
                debit: "3000000".into(),
                credit: "0".into(),
                description: None,
            },
            JournalLineInput {
                account_code: "111".into(),
                debit: "0".into(),
                credit: "3000000".into(),
                description: None,
            },
        ],
    };
    let draft = svc
        .create_journal_draft(&admin_a, input.clone(), None)
        .await
        .unwrap();

    let posted = svc
        .post_journal(&admin_a, "OVF-VN", draft.id, 1)
        .await
        .unwrap();
    assert_eq!(posted.entry_no.as_deref(), Some("JE-2026-0001"));

    // Tenant B sees empty Trial Balance due to PostgreSQL RLS
    let tb_b = svc.trial_balance_report(&admin_b, "OVF-VN", None).await.unwrap();
    assert!(tb_b.rows.is_empty());

    // Tenant A sees balanced 3,000,000 VND
    let tb_a = svc
        .trial_balance_report(&admin_a, "OVF-VN", None)
        .await
        .unwrap();
    assert!(tb_a.balanced);
    assert_eq!(tb_a.grand_debit, Some(Decimal::from(3_000_000)));

    // Reversal nets closing balance back to 0
    let reversal_date = date.succ_opt().unwrap();
    let (_orig, rev) = svc
        .reverse_journal(
            &admin_a,
            "OVF-VN",
            posted.id,
            posted.version,
            reversal_date,
            "Đảo bút toán test",
            None,
        )
        .await
        .unwrap();
    assert_eq!(rev.entry_no.as_deref(), Some("JE-2026-0002"));

    let ledger = svc
        .account_ledger_report(&admin_a, "OVF-VN", "642", None, None)
        .await
        .unwrap();
    assert_eq!(ledger.rows.len(), 2);
    assert_eq!(ledger.closing_balance, Decimal::ZERO);

    let reversal_period = svc
        .account_ledger_report(
            &admin_a,
            "OVF-VN",
            "642",
            Some(reversal_date),
            Some(reversal_date),
        )
        .await
        .unwrap();
    assert_eq!(reversal_period.opening_balance, Decimal::from(3_000_000));
    assert_eq!(reversal_period.total_credit, Decimal::from(3_000_000));
    assert_eq!(reversal_period.rows.len(), 1);
    assert_eq!(reversal_period.rows[0].running_balance, Decimal::ZERO);
    assert_eq!(reversal_period.closing_balance, Decimal::ZERO);

    // SPEC 010 FR-004: posted GL rows reject UPDATE and DELETE under the tenant's own scope.
    let pool = sqlx::PgPool::connect(&db_url).await.unwrap();
    for sql in [
        "UPDATE ovf_acc.gl_entry SET description = 'sửa' WHERE journal_id = $1",
        "DELETE FROM ovf_acc.gl_entry WHERE journal_id = $1",
    ] {
        let mut tx = tenant_tx(&pool, tenant_a).await;
        let err = sqlx::query(sql)
            .bind(posted.id)
            .execute(&mut *tx)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("immutable"), "{sql}: {err}");
    }
    // One outbox event per post and per reversal, both keyed to the original journal.
    let before = snapshot(&pool, tenant_a).await;
    let expected = vec![
        (posted.id, "accounting.journal_posted".to_owned()),
        (posted.id, "accounting.journal_reversed".to_owned()),
    ];
    assert_eq!(before, (expected, 4));

    // An account deactivated after the draft was saved blocks posting; the ledger is unchanged.
    let blocked = svc
        .create_journal_draft(&admin_a, input, None)
        .await
        .unwrap();
    let mut tx = tenant_tx(&pool, tenant_a).await;
    sqlx::query(
        "UPDATE ovf_acc.account SET is_active = false WHERE company_code = 'OVF-VN' AND code = '642'",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let err = svc
        .post_journal(&admin_a, "OVF-VN", blocked.id, 1)
        .await
        .unwrap_err();
    assert!(matches!(err, AccountingError::Validation(_)), "{err}");
    assert_eq!(snapshot(&pool, tenant_a).await, before);
}

/// Outbox events in event order and the GL row count visible to one tenant.
async fn snapshot(pool: &sqlx::PgPool, tenant: Uuid) -> (Vec<(Uuid, String)>, i64) {
    let mut tx = tenant_tx(pool, tenant).await;
    let events = sqlx::query_as("SELECT journal_id, event_type FROM ovf_acc.outbox ORDER BY event_type")
        .fetch_all(&mut *tx)
        .await
        .unwrap();
    let gl = sqlx::query_scalar("SELECT count(*) FROM ovf_acc.gl_entry")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    (events, gl)
}

async fn tenant_tx(pool: &sqlx::PgPool, tenant: Uuid) -> sqlx::Transaction<'_, sqlx::Postgres> {
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    tx
}

