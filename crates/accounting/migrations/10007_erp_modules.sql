-- An empty owner identifies company settings. Per-member rows store ordered pins.
CREATE TABLE ovf_acc.erp_modules (
    tenant_id uuid NOT NULL,
    company text NOT NULL,
    owner_id text NOT NULL,
    version bigint NOT NULL CHECK (version > 0),
    ids text[] NOT NULL,
    updated_by text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, company, owner_id, version),
    FOREIGN KEY (tenant_id, company) REFERENCES ovf_acc.company_space(tenant_id, code),
    CHECK (owner_id = '' OR owner_id = updated_by)
);
ALTER TABLE ovf_acc.erp_modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.erp_modules FORCE ROW LEVEL SECURITY;
CREATE POLICY erp_modules_tenant ON ovf_acc.erp_modules
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
