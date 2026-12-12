-- The immutable receipt is also the durable internal signing event.
CREATE TABLE ovf.office_signature (
    tenant_id uuid NOT NULL,
    document_id uuid NOT NULL,
    version bigint NOT NULL CHECK (version > 0),
    proof jsonb NOT NULL,
    pdf bytea NOT NULL,
    event_type text NOT NULL DEFAULT 'office.signed',
    created_at timestamptz NOT NULL DEFAULT now(),
    dispatched_at timestamptz,
    PRIMARY KEY (tenant_id, document_id, version),
    FOREIGN KEY (tenant_id, document_id) REFERENCES ovf.document(tenant_id, id)
);
ALTER TABLE ovf.office_signature ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf.office_signature FORCE ROW LEVEL SECURITY;
CREATE POLICY office_signature_tenant ON ovf.office_signature
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
