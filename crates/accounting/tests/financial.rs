use chrono::NaiveDate;
use ovf_accounting::{
    AccountType::*, AccountingAuthorizer, AccountingError, AccountingService, AccountingStore,
    CreateAccountInput, CreateJournalInput, JournalLineInput, MemoryAccountingStore,
    PgAccountingStore,
};
use ovf_engine::{Principal, Role};
use std::sync::Arc;
use uuid::Uuid;

#[tokio::test]
async fn closing_in_memory() {
    exercise(Arc::new(MemoryAccountingStore::new())).await;
}

#[tokio::test]
#[ignore = "requires isolated DATABASE_URL with NOBYPASSRLS"]
async fn closing_in_postgres() {
    let store = PgAccountingStore::connect(&std::env::var("DATABASE_URL").unwrap())
        .await
        .unwrap();
    store.migrate().await.unwrap();
    exercise(Arc::new(store)).await;
}

async fn exercise(store: Arc<dyn AccountingStore>) {
    let svc = AccountingService::new(Arc::new(AccountingAuthorizer::new().unwrap()), store);
    let t = Uuid::new_v4();
    let principal = |id, r| Principal::from_verified(id, "test".into(), [r]).unwrap();
    let a = principal(t, Role::Admin);
    let reader = principal(t, Role::Viewer);
    let other = principal(Uuid::new_v4(), Role::Admin);
    let from = NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
    let end = NaiveDate::from_ymd_opt(2026, 1, 31).unwrap();
    let account = |code: &str, account_type| CreateAccountInput {
        company_code: "VN".into(),
        code: code.into(),
        name: code.into(),
        currency: "USD".into(),
        account_type,
    };
    assert!(svc
        .create_account(&a, account("911", Income))
        .await
        .is_err());
    assert!(svc
        .create_account(&a, account("112", Closing))
        .await
        .is_err());
    for (code, kind) in [
        ("111", Asset),
        ("511", Income),
        ("521", Income),
        ("642", Expense),
        ("821", Expense),
        ("911", Closing),
        ("4212", Equity),
    ] {
        svc.create_account(&a, account(code, kind)).await.unwrap();
    }
    let draft = |lines| CreateJournalInput {
        company_code: "VN".into(),
        posting_date: end,
        currency: "USD".into(),
        memo: "kỳ 1".into(),
        lines,
    };
    let line = |c: &str, d: &str, k: &str| JournalLineInput {
        account_code: c.into(),
        debit: d.into(),
        credit: k.into(),
        description: None,
    };
    let post = async |d: &str, k: &str, n: &str| {
        let j = svc
            .create_journal_draft(&a, draft(vec![line(d, n, "0"), line(k, "0", n)]), None)
            .await
            .unwrap();
        svc.post_journal(&a, "VN", j.id, 1).await.unwrap();
    };
    post("111", "511", "1200.05").await;
    post("521", "111", "50.01").await;
    post("642", "111", "150.12").await;
    post("821", "111", "10.02").await;
    let report = svc
        .financial_report(&reader, "VN", "USD", from, end)
        .await
        .unwrap();
    assert_eq!(report.income["profit"], "989.9");
    assert_eq!(report.income["net_sales"], "1150.04");
    assert!(svc
        .create_journal_draft(&reader, draft(report.closing.clone()), None)
        .await
        .is_err());
    for (who, company, currency) in [
        (&other, "VN", "USD"),
        (&a, "VN", "VND"),
        (&a, "OTHER", "USD"),
    ] {
        assert_eq!(
            svc.financial_report(who, company, currency, from, end)
                .await
                .unwrap()
                .entries,
            0
        );
    }
    assert!(svc
        .financial_report(&a, "VN", "USD", end, from)
        .await
        .is_err());
    let stale = svc
        .create_journal_draft(&a, draft(report.closing), None)
        .await
        .unwrap();
    post("642", "111", "1000.01").await;
    assert!(matches!(
        svc.post_journal(&a, "VN", stale.id, 1).await,
        Err(AccountingError::Conflict(_))
    ));
    let get = async || {
        svc.financial_report(&a, "VN", "USD", from, end)
            .await
            .unwrap()
    };
    let loss = get().await;
    assert_eq!(loss.income["profit"], "-10.11");
    let result_line = loss
        .closing
        .iter()
        .find(|line| line.account_code == "4212")
        .unwrap();
    assert_eq!(result_line.debit, "10.11");
    assert_eq!(result_line.credit, "0");
    let create = async || {
        svc.create_journal_draft(&a, draft(loss.closing.clone()), None)
            .await
            .unwrap()
    };
    let first = create().await;
    let second = create().await;
    let (one, two) = tokio::join!(
        svc.post_journal(&a, "VN", first.id, 1),
        svc.post_journal(&a, "VN", second.id, 1)
    );
    assert_ne!(one.is_ok(), two.is_ok());
    let posted = one.or(two).unwrap();
    let closed = get().await;
    assert_eq!(closed.income, loss.income);
    assert_eq!(closed.position["equity"], "-10.11");
    assert_eq!(closed.position["transit"], "0");
    assert_eq!(closed.position["outstanding"], "0");
    assert!(closed.closing.is_empty());
    svc.reverse_journal(&a, "VN", posted.id, posted.version, end, "đảo", None)
        .await
        .unwrap();
    let reopened = get().await;
    assert_eq!(reopened.income, loss.income);
    assert_eq!(reopened.position, loss.position);
    assert!(!reopened.closing.is_empty());
    let feb = end.succ_opt().unwrap();
    let late = svc
        .financial_report(&a, "VN", "USD", feb, feb)
        .await
        .unwrap();
    assert_eq!(late.income["profit"], "0");
    assert!(late.closing.is_empty() && late.warning.is_some());
}
