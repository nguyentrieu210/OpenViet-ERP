CREATE SCHEMA IF NOT EXISTS ovf_acc;

CREATE TABLE ovf_acc.account (
    tenant_id uuid NOT NULL,
    company_code text NOT NULL CHECK (length(company_code) BETWEEN 1 AND 32),
    code text NOT NULL CHECK (length(code) BETWEEN 1 AND 32),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    account_type text NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'income', 'expense')),
    currency text NOT NULL CHECK (length(currency) = 3),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, company_code, code)
);

CREATE TABLE ovf_acc.journal_entry (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL,
    company_code text NOT NULL CHECK (length(company_code) BETWEEN 1 AND 32),
    entry_no text,
    posting_date date NOT NULL,
    currency text NOT NULL CHECK (length(currency) = 3),
    memo text NOT NULL CHECK (length(memo) BETWEEN 1 AND 500),
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'reversed')),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    idempotency_key text CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 1 AND 200),
    reverses_id uuid,
    reversed_by_id uuid,
    created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
    posted_by text,
    created_at timestamptz NOT NULL DEFAULT now(),
    posted_at timestamptz,
    PRIMARY KEY (tenant_id, id),
    CHECK (
        (status = 'draft' AND entry_no IS NULL AND posted_by IS NULL AND posted_at IS NULL)
        OR (status IN ('posted', 'reversed') AND entry_no IS NOT NULL AND posted_by IS NOT NULL AND posted_at IS NOT NULL)
    )
);

CREATE UNIQUE INDEX ovf_acc_journal_entry_no
    ON ovf_acc.journal_entry (tenant_id, company_code, entry_no)
    WHERE entry_no IS NOT NULL;

CREATE UNIQUE INDEX ovf_acc_journal_idempotency
    ON ovf_acc.journal_entry (tenant_id, company_code, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE TABLE ovf_acc.journal_line (
    tenant_id uuid NOT NULL,
    journal_id uuid NOT NULL,
    line_no integer NOT NULL CHECK (line_no > 0),
    company_code text NOT NULL,
    account_code text NOT NULL,
    debit numeric(20, 4) NOT NULL CHECK (debit >= 0),
    credit numeric(20, 4) NOT NULL CHECK (credit >= 0),
    description text,
    PRIMARY KEY (tenant_id, journal_id, line_no),
    FOREIGN KEY (tenant_id, journal_id) REFERENCES ovf_acc.journal_entry(tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, company_code, account_code) REFERENCES ovf_acc.account(tenant_id, company_code, code),
    CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
);

CREATE TABLE ovf_acc.gl_entry (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL,
    company_code text NOT NULL,
    journal_id uuid NOT NULL,
    entry_no text NOT NULL,
    line_no integer NOT NULL CHECK (line_no > 0),
    posting_date date NOT NULL,
    account_code text NOT NULL,
    currency text NOT NULL CHECK (length(currency) = 3),
    debit numeric(20, 4) NOT NULL CHECK (debit >= 0),
    credit numeric(20, 4) NOT NULL CHECK (credit >= 0),
    description text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, journal_id) REFERENCES ovf_acc.journal_entry(tenant_id, id),
    FOREIGN KEY (tenant_id, company_code, account_code) REFERENCES ovf_acc.account(tenant_id, company_code, code),
    CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
);

CREATE INDEX ovf_acc_gl_ledger
    ON ovf_acc.gl_entry (tenant_id, company_code, account_code, posting_date, created_at, line_no);

CREATE OR REPLACE FUNCTION ovf_acc.forbid_gl_mutation()
RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'posted GL entries are immutable; post a reversal entry instead';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ovf_acc_gl_immutable
    BEFORE UPDATE OR DELETE ON ovf_acc.gl_entry
    FOR EACH ROW EXECUTE FUNCTION ovf_acc.forbid_gl_mutation();

CREATE TABLE ovf_acc.naming_counter (
    tenant_id uuid NOT NULL,
    company_code text NOT NULL,
    series_key text NOT NULL,
    current_value bigint NOT NULL DEFAULT 0 CHECK (current_value >= 0),
    PRIMARY KEY (tenant_id, company_code, series_key)
);

CREATE TABLE ovf_acc.outbox (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL,
    journal_id uuid NOT NULL,
    event_type text NOT NULL CHECK (event_type IN ('accounting.journal_posted', 'accounting.journal_reversed')),
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    dispatched_at timestamptz,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, journal_id) REFERENCES ovf_acc.journal_entry(tenant_id, id)
);

ALTER TABLE ovf_acc.account ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.account FORCE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.journal_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.journal_entry FORCE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.journal_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.journal_line FORCE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.gl_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.gl_entry FORCE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.naming_counter ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.naming_counter FORCE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.outbox FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_acc_account ON ovf_acc.account
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY tenant_acc_journal ON ovf_acc.journal_entry
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY tenant_acc_line ON ovf_acc.journal_line
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY tenant_acc_gl ON ovf_acc.gl_entry
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY tenant_acc_counter ON ovf_acc.naming_counter
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY tenant_acc_outbox ON ovf_acc.outbox
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
