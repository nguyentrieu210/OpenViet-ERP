CREATE TABLE ovf.expense_gis_reference (
    tenant_id uuid NOT NULL,
    expense_id uuid NOT NULL,
    gis_organization_id uuid NOT NULL,
    gis_project_id uuid NOT NULL,
    linked_by text NOT NULL CHECK (length(linked_by) BETWEEN 1 AND 200),
    linked_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, expense_id),
    FOREIGN KEY (tenant_id, expense_id) REFERENCES ovf.document (tenant_id, id)
);

ALTER TABLE ovf.expense_gis_reference ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf.expense_gis_reference FORCE ROW LEVEL SECURITY;

CREATE POLICY expense_gis_reference_tenant ON ovf.expense_gis_reference
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
