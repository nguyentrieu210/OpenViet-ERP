export type AccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense';

export interface AccountRecord {
  tenant_id: string;
  company_code: string;
  code: string;
  name: string;
  account_type: AccountType;
  currency: string;
  is_active: boolean;
  created_at: string;
}

export interface JournalLineRecord {
  line_no: number;
  account_code: string;
  debit: string;
  credit: string;
  description?: string;
}

export interface JournalEntryRecord {
  tenant_id: string;
  id: string;
  company_code: string;
  entry_no?: string;
  posting_date: string;
  currency: string;
  memo: string;
  status: 'draft' | 'posted' | 'reversed';
  version: number;
  reverses_id?: string;
  reversed_by_id?: string;
  created_by: string;
  posted_by?: string;
  created_at: string;
  posted_at?: string;
  lines: JournalLineRecord[];
}

export interface TrialBalanceRow {
  account_code: string;
  account_name: string;
  account_type: AccountType;
  currency: string;
  total_debit: string;
  total_credit: string;
  net_balance: string;
}

export interface TrialBalanceReport {
  tenant_id: string;
  company_code: string;
  as_of?: string;
  rows: TrialBalanceRow[];
  grand_debit: string;
  grand_credit: string;
  balanced: boolean;
}
