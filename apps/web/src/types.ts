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
  currency_totals: TrialBalanceCurrencyTotal[];
  grand_debit: string | null;
  grand_credit: string | null;
  balanced: boolean;
}

export interface TrialBalanceCurrencyTotal {
  currency: string;
  total_debit: string;
  total_credit: string;
  net_balance: string;
  balanced: boolean;
}

export interface AccountLedgerRow {
  entry_no: string;
  journal_id: string;
  posting_date: string;
  line_no: number;
  debit: string;
  credit: string;
  running_balance: string;
  description?: string;
}

export interface AccountLedgerReport {
  tenant_id: string;
  company_code: string;
  account_code: string;
  account_name: string;
  currency: string;
  from_date?: string;
  to_date?: string;
  rows: AccountLedgerRow[];
  opening_balance: string;
  total_debit: string;
  total_credit: string;
  closing_balance: string;
}
