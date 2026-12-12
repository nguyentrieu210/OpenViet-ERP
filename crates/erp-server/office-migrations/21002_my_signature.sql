CREATE TABLE ovf.office_personal_ink (
    tenant_id uuid NOT NULL,
    user_id text NOT NULL,
    sealed bytea NOT NULL CHECK (octet_length(sealed) = 97228),
    PRIMARY KEY (tenant_id, user_id)
);
ALTER TABLE ovf.office_personal_ink ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf.office_personal_ink FORCE ROW LEVEL SECURITY;
CREATE POLICY personal_ink_owner ON ovf.office_personal_ink
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
           AND user_id = current_setting('app.office_user', true))
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
                AND user_id = current_setting('app.office_user', true));
