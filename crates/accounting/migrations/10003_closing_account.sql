-- Extend the original check without rewriting existing company accounts.
ALTER TABLE ovf_acc.account DROP CONSTRAINT account_account_type_check;
ALTER TABLE ovf_acc.account ADD CONSTRAINT account_account_type_check
    CHECK (account_type IN ('asset', 'liability', 'equity', 'income', 'expense')
           OR (account_type = 'closing' AND code = '911'));
