pub mod authz;
pub mod error;
pub mod model;
pub mod reports;
pub mod service;
pub mod store;

pub use authz::{AccountingAction, AccountingAuthorizer};
pub use error::{AccountingError, Result};
pub use model::{
    Account, AccountLedgerReport, AccountLedgerRow, AccountType, CreateAccountInput,
    CreateJournalInput, GlEntry, JournalEntry, JournalLine, JournalLineInput, JournalStatus,
    TrialBalanceReport, TrialBalanceRow,
};
pub use reports::{account_ledger_to_csv, trial_balance_to_csv};
pub use service::AccountingService;
pub use store::{AccountingStore, MemoryAccountingStore, PgAccountingStore};

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;
    use ovf_engine::{Principal, Role};
    use rust_decimal::Decimal;
    use std::sync::Arc;
    use uuid::Uuid;

    fn test_service() -> AccountingService {
        AccountingService::new(
            Arc::new(AccountingAuthorizer::new().unwrap()),
            Arc::new(MemoryAccountingStore::new()),
        )
    }

    #[tokio::test]
    async fn balanced_posting_reversal_trial_balance_and_ledger_reports() {
        let svc = test_service();
        let tenant = Uuid::new_v4();
        let other_tenant = Uuid::new_v4();

        let admin = Principal::from_verified(tenant, "cfo".into(), [Role::Admin]).unwrap();
        let editor = Principal::from_verified(tenant, "acct".into(), [Role::Editor]).unwrap();
        let approver = Principal::from_verified(tenant, "mgr".into(), [Role::Approver]).unwrap();
        let outsider = Principal::from_verified(other_tenant, "x".into(), [Role::Admin]).unwrap();

        // Create Chart of Accounts (VND)
        svc.create_account(
            &admin,
            CreateAccountInput {
                company_code: "OVF-VN".into(),
                code: "111".into(),
                name: "Tiền mặt".into(),
                account_type: AccountType::Asset,
                currency: "VND".into(),
            },
        )
        .await
        .unwrap();
        svc.create_account(
            &admin,
            CreateAccountInput {
                company_code: "OVF-VN".into(),
                code: "642".into(),
                name: "Chi phí quản lý doanh nghiệp".into(),
                account_type: AccountType::Expense,
                currency: "VND".into(),
            },
        )
        .await
        .unwrap();

        // Editor cannot manage accounts
        assert!(matches!(
            svc.create_account(
                &editor,
                CreateAccountInput {
                    company_code: "OVF-VN".into(),
                    code: "112".into(),
                    name: "Tiền gửi".into(),
                    account_type: AccountType::Asset,
                    currency: "VND".into(),
                }
            )
            .await,
            Err(AccountingError::Denied)
        ));

        let date = NaiveDate::from_ymd_opt(2026, 12, 8).unwrap();

        // Unbalanced journal rejected
        assert!(matches!(
            svc.create_journal_draft(
                &editor,
                CreateJournalInput {
                    company_code: "OVF-VN".into(),
                    posting_date: date,
                    currency: "VND".into(),
                    memo: "Unbalanced".into(),
                    lines: vec![
                        JournalLineInput {
                            account_code: "642".into(),
                            debit: "1000000".into(),
                            credit: "0".into(),
                            description: None,
                        },
                        JournalLineInput {
                            account_code: "111".into(),
                            debit: "0".into(),
                            credit: "900000".into(),
                            description: None,
                        },
                    ],
                },
                None
            )
            .await,
            Err(AccountingError::Validation(_))
        ));

        // Create balanced draft
        let draft = svc
            .create_journal_draft(
                &editor,
                CreateJournalInput {
                    company_code: "OVF-VN".into(),
                    posting_date: date,
                    currency: "VND".into(),
                    memo: "Thanh toán chi phí văn phòng".into(),
                    lines: vec![
                        JournalLineInput {
                            account_code: "642".into(),
                            debit: "2500000".into(),
                            credit: "0".into(),
                            description: Some("Văn phòng phẩm".into()),
                        },
                        JournalLineInput {
                            account_code: "111".into(),
                            debit: "0".into(),
                            credit: "2500000".into(),
                            description: Some("Chi tiền mặt".into()),
                        },
                    ],
                },
                Some("je-idem-1".into()),
            )
            .await
            .unwrap();
        assert_eq!(draft.status, JournalStatus::Draft);

        // Editor cannot post; approver posts
        assert!(matches!(
            svc.post_journal(&editor, "OVF-VN", draft.id, 1).await,
            Err(AccountingError::Denied)
        ));
        let posted = svc.post_journal(&approver, "OVF-VN", draft.id, 1).await.unwrap();
        assert_eq!(posted.status, JournalStatus::Posted);
        assert_eq!(posted.entry_no.as_deref(), Some("JE-2026-0001"));

        // Outsider tenant cannot read journal or see GL entries
        assert!(matches!(
            svc.read_journal(&outsider, "OVF-VN", posted.id).await,
            Err(AccountingError::NotFound)
        ));
        let tb_outsider = svc.trial_balance_report(&outsider, "OVF-VN", None).await.unwrap();
        assert!(tb_outsider.rows.is_empty());

        // Trial Balance is balanced at 2,500,000 VND
        let tb = svc
            .trial_balance_report(&admin, "OVF-VN", Some(date))
            .await
            .unwrap();
        assert!(tb.balanced);
        assert_eq!(tb.grand_debit, Decimal::from(2_500_000));
        assert_eq!(tb.grand_credit, Decimal::from(2_500_000));
        assert!(trial_balance_to_csv(&tb).contains("642,Chi phí quản lý doanh nghiệp"));

        // Reverse posted journal -> offsetting entry nets accounts to zero
        let (orig_rev, reversal) = svc
            .reverse_journal(&approver, "OVF-VN", posted.id, posted.version, date, "Nhập sai số tiền", None)
            .await
            .unwrap();
        assert_eq!(orig_rev.status, JournalStatus::Reversed);
        assert_eq!(orig_rev.reversed_by_id, Some(reversal.id));
        assert_eq!(reversal.reverses_id, Some(orig_rev.id));
        assert_eq!(reversal.entry_no.as_deref(), Some("JE-2026-0002"));

        // Second reversal is forbidden
        assert!(matches!(
            svc.reverse_journal(&approver, "OVF-VN", orig_rev.id, orig_rev.version, date, "Again", None)
                .await,
            Err(AccountingError::Conflict(_))
        ));

        // Account ledger for 642 has 2 rows (debit 2.5M, credit 2.5M) -> closing balance 0
        let ledger = svc
            .account_ledger_report(&admin, "OVF-VN", "642", None, None)
            .await
            .unwrap();
        assert_eq!(ledger.rows.len(), 2);
        assert_eq!(ledger.closing_balance, Decimal::ZERO);
        assert!(account_ledger_to_csv(&ledger).contains("JE-2026-0002"));
    }
}
