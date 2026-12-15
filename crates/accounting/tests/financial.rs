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
    let reader = Principal::from_verified(t, "reader".into(), [Role::Viewer]).unwrap();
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

    use ovf_accounting::company::{Adjustment, Change, Period};
    let change = |code: &str, parent: Option<&str>| Change {
        code: code.into(),
        name: code.into(),
        parent: parent.map(String::from),
        expected_version: None,
    };
    assert_eq!(svc.companies(&reader).await.unwrap().len(), 1);
    assert!(svc
        .save_company(&reader, change("SUB", Some("VN")))
        .await
        .is_err());
    assert!(svc
        .save_company(&other, change("SUB", Some("VN")))
        .await
        .is_err());
    svc.save_company(&a, change("SUB", Some("VN")))
        .await
        .unwrap();
    svc.save_company(&a, change("LEAF", Some("SUB")))
        .await
        .unwrap();
    svc.save_company(&a, change("SIBLING", None)).await.unwrap();
    let mut cycle = change("VN", Some("LEAF"));
    cycle.expected_version = Some(1);
    assert!(matches!(
        svc.save_company(&a, cycle).await,
        Err(AccountingError::Validation(_))
    ));
    assert!(svc.save_company(&a, change("SUB", None)).await.is_err());
    for (code, kind) in [("111", Asset), ("511", Income)] {
        let mut input = account(code, kind);
        input.company_code = "LEAF".into();
        svc.create_account(&a, input).await.unwrap();
    }
    let mut sale = draft(vec![line("111", "80.01", "0"), line("511", "0", "80.01")]);
    sale.company_code = "LEAF".into();
    let sale = svc.create_journal_draft(&a, sale, None).await.unwrap();
    svc.post_journal(&a, "LEAF", sale.id, 1).await.unwrap();
    let period = Period {
        company: "VN".into(),
        from,
        to: end,
        currency: "USD".into(),
    };
    use ovf_accounting::access::{CompanyRole, Rights};
    let mut access = Rights::default();
    assert!(svc.companies(&reader).await.unwrap().is_empty());
    assert!(matches!(
        svc.list_accounts(&reader, "VN").await,
        Err(AccountingError::Denied)
    ));
    access.companies.insert("SUB".into(), CompanyRole::Viewer);
    assert!(svc
        .set_member_rights(&reader, "reader", access.clone())
        .await
        .is_err());
    let mut changed = svc
        .set_member_rights(&a, "reader", access.clone())
        .await
        .unwrap();
    assert!(svc.set_member_rights(&a, "reader", access).await.is_err());
    let visible = svc.companies(&reader).await.unwrap();
    assert_eq!(visible.len(), 1);
    assert!(visible[0].parent.is_none());
    assert!(svc.list_accounts(&reader, "SUB").await.is_ok());
    let space = svc.document_scope(&reader, None).await.unwrap().0;
    assert_ne!(space, t);
    assert_eq!(svc.document_scope(&a, Some("SUB")).await.unwrap().0, space);
    assert!(svc.document_scope(&a, None).await.is_err());
    assert!(svc.document_scope(&reader, Some("VN")).await.is_err());
    assert_eq!(
        svc.member_rights(&other, "reader").await.unwrap().version,
        0
    );
    use ovf_accounting::access::{Policy, UnitGrant};
    let unit_id = Uuid::new_v4();
    changed.units.insert(
        "SUB".into(),
        UnitGrant {
            branches: vec![unit_id],
            departments: vec![],
        },
    );
    changed = svc.set_member_rights(&a, "reader", changed).await.unwrap();
    assert!(matches!(
        svc.list_accounts(&reader, "SUB").await,
        Err(AccountingError::Denied)
    ));
    let ctx = svc.document_context(&reader, Some("SUB")).await.unwrap();
    assert_eq!(ctx.units.unwrap().branches, [unit_id]);
    let mut policy = Policy::default();
    policy.rules.insert(
        "purchasing.PurchaseOrder".into(),
        vec![ovf_engine::approval::ApprovalLevel {
            minimum: "0".into(),
            reviewer: "reviewer".into(),
        }],
    );
    assert!(svc
        .set_approval_policy(&reader, "SUB", policy.clone())
        .await
        .is_err());
    svc.set_approval_policy(&a, "SUB", policy.clone())
        .await
        .unwrap();
    assert!(svc.set_approval_policy(&a, "SUB", policy).await.is_err());
    assert_eq!(
        svc.document_context(&reader, Some("SUB"))
            .await
            .unwrap()
            .policy
            .version,
        1
    );
    assert_eq!(
        svc.document_context(&a, Some("VN"))
            .await
            .unwrap()
            .policy
            .version,
        0
    );
    changed.units.clear();
    changed.companies.insert("VN".into(), CompanyRole::Director);
    changed = svc.set_member_rights(&a, "reader", changed).await.unwrap();
    assert!(matches!(
        svc.group_report(&reader, period.clone(), None).await,
        Err(AccountingError::Denied)
    ));
    changed
        .companies
        .insert("LEAF".into(), CompanyRole::Accountant);
    svc.set_member_rights(&a, "reader", changed).await.unwrap();
    let dual = Principal::from_verified(t, "dual".into(), [Role::Editor, Role::Approver]).unwrap();
    let mut grant = Rights::default();
    grant
        .companies
        .insert("VN".to_owned(), CompanyRole::Director);
    grant
        .companies
        .insert("SUB".to_owned(), CompanyRole::Accountant);
    let mut grant = svc.set_member_rights(&a, "dual", grant).await.unwrap();
    let posting = || draft(vec![line("111", "1", "0"), line("511", "0", "1")]);
    assert!(matches!(
        svc.create_journal_draft(&dual, posting(), None).await,
        Err(AccountingError::Denied)
    ));
    assert!(matches!(
        svc.post_journal(&dual, "SUB", Uuid::new_v4(), 1).await,
        Err(AccountingError::Denied)
    ));
    assert!(matches!(
        svc.list_accounts(&dual, "SIBLING").await,
        Err(AccountingError::Denied)
    ));
    grant
        .companies
        .insert("VN".to_owned(), CompanyRole::Accountant);
    grant = svc.set_member_rights(&a, "dual", grant).await.unwrap();
    let created = svc
        .create_journal_draft(&dual, posting(), None)
        .await
        .unwrap();
    assert!(matches!(
        svc.post_journal(&dual, "VN", created.id, 1).await,
        Err(AccountingError::Denied)
    ));
    grant.companies.clear();
    svc.set_member_rights(&a, "dual", grant).await.unwrap();
    assert!(matches!(
        svc.read_journal(&dual, "VN", created.id).await,
        Err(AccountingError::Denied)
    ));
    assert!(svc.companies(&dual).await.unwrap().is_empty());
    let group = svc
        .group_report(&reader, period.clone(), None)
        .await
        .unwrap();
    assert_eq!(group.sheet.members, ["VN", "SUB", "LEAF"]);
    assert_eq!(group.report.income["net_sales"], "1230.05");
    assert!(group.report.closing.is_empty());
    assert!(svc
        .group_report(&other, period.clone(), None)
        .await
        .is_err());
    assert!(svc
        .group_report(
            &a,
            Period {
                company: "LEAF".into(),
                ..period.clone()
            },
            None
        )
        .await
        .is_err());
    let mut sheet = group.sheet;
    sheet.adjustments.push(Adjustment {
        debit: "511".into(),
        credit: "642".into(),
        amount: "80.01".into(),
        reason: "Loại trừ dịch vụ nội bộ".into(),
    });
    assert!(svc
        .group_report(&reader, period.clone(), Some(sheet.clone()))
        .await
        .is_err());
    let adjusted = svc
        .group_report(&a, period.clone(), Some(sheet.clone()))
        .await
        .unwrap();
    assert_eq!(adjusted.report.income["net_sales"], "1150.04");
    assert_eq!(
        adjusted.report.income["profit"],
        group.report.income["profit"]
    );
    assert!(svc
        .group_report(&a, period.clone(), Some(sheet))
        .await
        .is_err());
    assert_eq!(
        svc.group_report(&reader, period.clone(), None)
            .await
            .unwrap()
            .sheet
            .version,
        1
    );
    assert_eq!(
        svc.group_report(
            &reader,
            Period {
                currency: "VND".into(),
                ..period.clone()
            },
            None
        )
        .await
        .unwrap()
        .sheet
        .version,
        0
    );
    svc.save_company(&a, change("NEW", Some("VN")))
        .await
        .unwrap();
    let changed = svc.group_report(&a, period, None).await.unwrap();
    assert!(changed.scope_changed && changed.sheet.adjustments.is_empty());
    assert_eq!(
        svc.financial_report(&reader, "VN", "USD", from, end)
            .await
            .unwrap()
            .income,
        report.income
    );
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
