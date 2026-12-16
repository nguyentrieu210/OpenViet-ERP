CREATE TABLE ovf_acc.company_space (
    tenant_id uuid NOT NULL,
    code text NOT NULL,
    space_id uuid NOT NULL UNIQUE,
    PRIMARY KEY (tenant_id,code)
);
ALTER TABLE ovf_acc.company_space ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.company_space FORCE ROW LEVEL SECURITY;
CREATE POLICY company_space_tenant ON ovf_acc.company_space
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE ovf_acc.company_rights (
    tenant_id uuid NOT NULL,
    user_id text NOT NULL,
    version bigint NOT NULL CHECK (version > 0),
    grants jsonb NOT NULL,
    updated_by text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, user_id, version)
);
ALTER TABLE ovf_acc.company_rights ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.company_rights FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rights_tenant ON ovf_acc.company_rights
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
