ALTER TABLE ovf_acc.company_rights ADD COLUMN unit_grants jsonb NOT NULL DEFAULT '{}';
CREATE TABLE ovf_acc.approval_policy (
    tenant_id uuid NOT NULL,
    company text NOT NULL,
    version bigint NOT NULL CHECK (version > 0),
    rules jsonb NOT NULL,
    updated_by text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id,company,version)
);
ALTER TABLE ovf_acc.approval_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.approval_policy FORCE ROW LEVEL SECURITY;
CREATE POLICY approval_policy_tenant ON ovf_acc.approval_policy
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
