//! Live PostgreSQL Accounting RLS & immutable GL trigger integration test.
use chrono::NaiveDate;
use ovf_accounting::{
    AccountType, AccountingAuthorizer, AccountingService, CreateAccountInput, CreateJournalInput,
    JournalLineInput, PgAccountingStore,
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
    let draft = svc
        .create_journal_draft(
            &admin_a,
            CreateJournalInput {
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
            },
            None,
        )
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
}

