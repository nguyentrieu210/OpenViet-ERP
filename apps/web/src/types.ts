export type FieldType =
  | 'text'
  | 'textarea'
  | 'integer'
  | 'decimal'
  | 'boolean'
  | 'date'
  | 'select'
  | 'link'
  | 'table';

export type DocumentState = 'draft' | 'submitted' | 'cancelled';

export interface FieldMetadata {
  name: string;
  label: string;
  field_type: FieldType;
  required: boolean;
  description?: string;
  default?: unknown;
  read_only: boolean;
  in_list_view: boolean;
  unique: boolean;
  section?: string;
  options?: string[];
  target_doctype?: string;
  child_doctype?: string;
  scale?: number;
}

export interface WorkflowStateSpec {
  name: string;
  label: string;
  doc_status: DocumentState;
  is_initial: boolean;
  is_terminal: boolean;
}

export interface WorkflowTransitionSpec {
  action: string;
  label: string;
  from_state: string;
  to_state: string;
  allowed_roles: string[];
  forbid_creator: boolean;
  enforce_required_role: boolean;
  require_comment: boolean;
}

export interface WorkflowSpec {
  version: number;
  routing_rule?: string;
  states: WorkflowStateSpec[];
  transitions: WorkflowTransitionSpec[];
}

export interface DocTypeMetadata {
  name: string;
  label: string;
  version: number;
  description?: string;
  is_submittable: boolean;
  is_child: boolean;
  naming_series?: string;
  title_field?: string;
  workflow?: WorkflowSpec;
  fields: FieldMetadata[];
}

export interface RegisteredDocType extends DocTypeMetadata {
  app: string;
}

export interface AppManifest {
  id: string;
  label: string;
  version: number;
  description?: string;
  dependencies: string[];
  doctypes: DocTypeMetadata[];
}

export interface HealthInfo {
  status: string;
  mode: string;
  platform: string;
  apps: number;
  doctypes: number;
  plugins?: number;
  documents_enabled: boolean;
  storage_backend: 'postgres' | 'memory' | 'disabled';
  auth_mode?: 'oidc_jwks' | 'hs256_dev' | 'disabled';
}

export interface PrincipalInfo {
  tenant_id: string;
  user_id: string;
  roles: string[];
}

export interface DocumentRecord {
  tenant_id: string;
  id: string;
  doc_no?: string;
  app: string;
  doctype: string;
  doctype_version: number;
  data: Record<string, unknown>;
  status: DocumentState;
  workflow_state?: string;
  required_role?: string;
  workflow_rule_version?: number;
  version: number;
  idempotency_key?: string;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
  submitted_at?: string;
  cancelled_at?: string;
}

export interface AvailableAction {
  action: string;
  label: string;
  to_state: string;
  to_state_label: string;
  target_doc_status: DocumentState;
  require_comment: boolean;
}

export interface LinkOption {
  id: string;
  value: string;
  label: string;
  status: DocumentState;
}

export interface ListResult {
  items: DocumentRecord[];
  total: number;
  limit: number;
  offset: number;
}

export interface AuditEntry {
  tenant_id: string;
  document_id: string;
  version: number;
  actor_id: string;
  action: string;
  comment?: string;
  data_snapshot: Record<string, unknown>;
  created_at: string;
}

export interface OutboxEvent {
  tenant_id: string;
  id: string;
  document_id: string;
  app: string;
  doctype: string;
  version: number;
  event_type: string;
  payload: Record<string, unknown>;
  created_at: string;
  dispatched_at?: string;
}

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

export interface PluginManifestInfo {
  id: string;
  label: string;
  version: number;
  description?: string;
  capabilities: string[];
  hooks: string[];
  fuel_limit?: number;
}

export interface ValidationError {
  field?: string;
  code: string;
  message: string;
}

export interface ValidationResponse {
  valid: boolean;
  app: string;
  doctype: string;
  version: number;
  errors: ValidationError[];
}
