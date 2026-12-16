use chrono::NaiveDate;
use ovf_accounting::{
    AccountType, AccountingAuthorizer, AccountingError, AccountingService, AccountingStore,
    CreateAccountInput, CreateJournalInput, JournalLineInput, MemoryAccountingStore,
    PgAccountingStore,
};
use ovf_engine::{Principal, Role};
use std::sync::Arc;
use uuid::Uuid;

#[tokio::test]
async fn memory_journal_keys() {
    exercise(Arc::new(MemoryAccountingStore::new())).await;
}

#[tokio::test]
#[ignore = "requires a dedicated DATABASE_URL with a NOBYPASSRLS role"]
async fn postgres_journal_keys() {
    let store = PgAccountingStore::connect(&std::env::var("DATABASE_URL").unwrap())
        .await
        .unwrap();
    store.migrate().await.unwrap();
    exercise(Arc::new(store)).await;
}

async fn exercise(store: Arc<dyn AccountingStore>) {
    let service = AccountingService::new(Arc::new(AccountingAuthorizer::new().unwrap()), store);
    let tenant = Uuid::new_v4();
    let actor = Principal::from_verified(tenant, "alice".into(), [Role::Admin]).unwrap();
    let other = Principal::from_verified(tenant, "bob".into(), [Role::Admin]).unwrap();
    let company = "DEMO";
    for (code, account_type) in [("111", AccountType::Asset), ("642", AccountType::Expense)] {
        service
            .create_account(
                &actor,
                CreateAccountInput {
                    company_code: company.into(),
                    code: code.into(),
                    name: format!("Account {code}"),
                    account_type,
                    currency: "VND".into(),
                },
            )
            .await
            .unwrap();
    }

    let date = NaiveDate::from_ymd_opt(2026, 12, 1).unwrap();
    let input = CreateJournalInput {
        company_code: company.into(),
        posting_date: date,
        currency: "VND".into(),
        memo: "Purchase".into(),
        lines: vec![
            JournalLineInput {
                account_code: "642".into(),
                debit: "100".into(),
                credit: "0".into(),
                description: None,
            },
            JournalLineInput {
                account_code: "111".into(),
                debit: "0".into(),
                credit: "100".into(),
                description: None,
            },
        ],
    };
    let create = |data, key: &str| service.create_journal_draft(&actor, data, Some(key.to_owned()));
    // Reject before storage, even when the in-memory ledger could represent the sum.
    for amount in ["10000000000000000", "79228162514264337593543950335", "0.00001"] {
        let mut invalid = input.clone();
        invalid.lines[0].debit = amount.into();
        invalid.lines[1].credit = amount.into();
        assert!(matches!(
            create(invalid, "draft").await,
            Err(AccountingError::Validation(_))
        ), "amount outside numeric(20,4): {amount}");
    }
    let different_currency = CreateJournalInput {
        currency: "USD".into(),
        ..input.clone()
    };
    let different_date = CreateJournalInput {
        posting_date: date.succ_opt().unwrap(),
        ..input.clone()
    };
    assert!(matches!(
        create(input.clone(), &"k".repeat(201)).await,
        Err(AccountingError::BadRequest(_))
    ));
    // A failed account check must roll back the provisional claim.
    assert!(matches!(
        create(different_currency.clone(), "draft").await,
        Err(AccountingError::Validation(_))
    ));

    let mut normalized = input.clone();
    normalized.currency = " vnd ".into();
    normalized.lines[0].debit = "100.00".into();
    let (a, b, c) = tokio::join!(
        create(input.clone(), "draft"),
        create(input.clone(), "draft"),
        create(normalized, " draft "),
    );
    let draft = a.unwrap();
    assert_eq!(draft, b.unwrap());
    assert_eq!(draft, c.unwrap());
    assert_eq!(
        service.list_journals(&actor, company).await.unwrap().len(),
        1
    );

    let mut different_amount = input.clone();
    different_amount.lines[0].debit = "101".into();
    different_amount.lines[1].credit = "101".into();
    for changed in [different_date.clone(), different_currency, different_amount] {
        assert!(matches!(
            create(changed, "draft").await,
            Err(AccountingError::Conflict(_))
        ));
    }
    assert!(matches!(
        service
            .create_journal_draft(&other, input.clone(), Some("draft".into()))
            .await,
        Err(AccountingError::Conflict(_))
    ));

    let posted = service
        .post_journal(&actor, company, draft.id, draft.version)
        .await
        .unwrap();
    assert_eq!(create(input.clone(), "draft").await.unwrap(), posted);
    let reverse = |key: &str| {
        service.reverse_journal(
            &actor,
            company,
            posted.id,
            posted.version,
            date,
            "Refund",
            Some(key.into()),
        )
    };
    assert!(matches!(
        reverse("draft").await,
        Err(AccountingError::Conflict(_))
    ));
    let (_, reversal) = reverse("reverse").await.unwrap();
    assert_eq!(reversal.entry_no.as_deref(), Some("JE-2026-0002"));
    let mut mirror = input.clone();
    mirror.memo = reversal.memo;
    for line in &mut mirror.lines {
        std::mem::swap(&mut line.credit, &mut line.debit);
    }
    // Even a byte-for-byte match to a reversal is not a draft replay.
    assert!(matches!(
        create(mirror, "reverse").await,
        Err(AccountingError::Conflict(_))
    ));

    let (a, b) = tokio::join!(create(input.clone(), "race"), create(different_date, "race"));
    assert!(matches!(
        (a, b),
        (Ok(_), Err(AccountingError::Conflict(_))) | (Err(AccountingError::Conflict(_)), Ok(_))
    ));
    assert_eq!(
        service.list_journals(&actor, company).await.unwrap().len(),
        3
    );

    let mut boundary = input.clone();
    boundary.lines[0].debit = "9999999999999999.9999".into();
    boundary.lines[1].credit = "9999999999999999.9999".into();
    create(boundary, "limit").await.unwrap();
}
