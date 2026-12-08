CREATE SCHEMA IF NOT EXISTS enterprise;

CREATE TABLE enterprise.approval_request (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL,
    requester_id text NOT NULL CHECK (length(requester_id) BETWEEN 1 AND 200),
    amount numeric(18,0) NOT NULL CHECK (amount > 0 AND amount <= 1000000000000),
    currency text NOT NULL CHECK (currency = 'VND'),
    required_role text NOT NULL CHECK (required_role IN ('manager','director')),
    rule_version integer NOT NULL CHECK (rule_version > 0),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    decided_by text,
    created_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz,
    PRIMARY KEY (tenant_id, id),
    CHECK ((status = 'pending' AND decided_by IS NULL AND decided_at IS NULL)
        OR (status IN ('approved','rejected') AND decided_by IS NOT NULL
            AND decided_by <> requester_id AND decided_at IS NOT NULL))
);

CREATE TABLE enterprise.approval_audit (
    tenant_id uuid NOT NULL,
    request_id uuid NOT NULL,
    version bigint NOT NULL,
    actor_id text NOT NULL,
    action text NOT NULL CHECK (action IN ('submit','approve','reject')),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, request_id, version),
    FOREIGN KEY (tenant_id, request_id) REFERENCES enterprise.approval_request(tenant_id,id)
);

CREATE TABLE enterprise.approval_outbox (
    tenant_id uuid NOT NULL,
    request_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    dispatched_at timestamptz,
    PRIMARY KEY (tenant_id, request_id),
    FOREIGN KEY (tenant_id, request_id) REFERENCES enterprise.approval_request(tenant_id,id)
);
CREATE INDEX approval_outbox_pending ON enterprise.approval_outbox (tenant_id,created_at)
    WHERE dispatched_at IS NULL;

ALTER TABLE enterprise.approval_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE enterprise.approval_request FORCE ROW LEVEL SECURITY;
ALTER TABLE enterprise.approval_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE enterprise.approval_audit FORCE ROW LEVEL SECURITY;
ALTER TABLE enterprise.approval_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE enterprise.approval_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_requests ON enterprise.approval_request
    USING (tenant_id = nullif(current_setting('app.tenant_id', true),'')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true),'')::uuid);
CREATE POLICY tenant_audit ON enterprise.approval_audit
    USING (tenant_id = nullif(current_setting('app.tenant_id', true),'')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true),'')::uuid);
CREATE POLICY tenant_outbox ON enterprise.approval_outbox
    USING (tenant_id = nullif(current_setting('app.tenant_id', true),'')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true),'')::uuid);
