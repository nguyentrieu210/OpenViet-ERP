CREATE TABLE ovf_acc.company (
    tenant_id uuid NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    parent text,
    version bigint NOT NULL CHECK (version > 0),
    updated_by text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, code),
    CHECK (code <> parent),
    FOREIGN KEY (tenant_id, parent) REFERENCES ovf_acc.company (tenant_id, code)
);

CREATE TABLE ovf_acc.consolidation (
    tenant_id uuid NOT NULL,
    root text NOT NULL,
    start_date date NOT NULL,
    end_date date NOT NULL,
    currency text NOT NULL,
    version bigint NOT NULL CHECK (version > 0),
    worksheet jsonb NOT NULL,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, root, start_date, end_date, currency, version),
    FOREIGN KEY (tenant_id, root) REFERENCES ovf_acc.company (tenant_id, code),
    CHECK (start_date <= end_date)
);

ALTER TABLE ovf_acc.company ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.company FORCE ROW LEVEL SECURITY;
CREATE POLICY company_tenant ON ovf_acc.company
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE ovf_acc.consolidation ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.consolidation FORCE ROW LEVEL SECURITY;
CREATE POLICY consolidation_tenant ON ovf_acc.consolidation
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
