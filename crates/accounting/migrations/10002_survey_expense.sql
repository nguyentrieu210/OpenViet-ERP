CREATE TABLE ovf_acc.survey_expense (
    tenant_id uuid NOT NULL,
    id uuid NOT NULL,
    source_tenant_id uuid NOT NULL,
    project_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    assigned_revision bigint NOT NULL CHECK (assigned_revision > 0),
    company_code text NOT NULL,
    requester_id text NOT NULL CHECK (length(requester_id) BETWEEN 1 AND 200),
    reviewer1_id text NOT NULL CHECK (length(reviewer1_id) BETWEEN 1 AND 200),
    reviewer2_id text NOT NULL CHECK (length(reviewer2_id) BETWEEN 1 AND 200),
    amount_vnd bigint NOT NULL CHECK (amount_vnd BETWEEN 1 AND 1000000000000),
    expense_account_code text NOT NULL,
    payable_account_code text NOT NULL,
    posting_date date NOT NULL,
    registered_by text NOT NULL,
    registered_at timestamptz NOT NULL DEFAULT now(),
    completion_event_id uuid,
    completed_revision bigint,
    journal_id uuid,
    status text NOT NULL DEFAULT 'awaiting_survey',
    version bigint NOT NULL DEFAULT 1,
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, source_tenant_id, assignment_id),
    UNIQUE (tenant_id, completion_event_id),
    UNIQUE (tenant_id, journal_id),
    FOREIGN KEY (tenant_id, journal_id) REFERENCES ovf_acc.journal_entry (tenant_id, id),
    FOREIGN KEY (tenant_id, company_code, expense_account_code) REFERENCES ovf_acc.account (tenant_id, company_code, code),
    FOREIGN KEY (tenant_id, company_code, payable_account_code) REFERENCES ovf_acc.account (tenant_id, company_code, code),
    CHECK (requester_id <> reviewer1_id AND requester_id <> reviewer2_id AND reviewer1_id <> reviewer2_id),
    CHECK (expense_account_code <> payable_account_code),
    CHECK ((completion_event_id IS NULL) = (completed_revision IS NULL)),
    CHECK (completed_revision IS NULL OR completed_revision > assigned_revision),
    CHECK ((version, status) IN ((1, 'awaiting_survey'), (2, 'draft'), (3, 'awaiting_level_one'),
                                 (4, 'awaiting_level_two'), (5, 'posted'))),
    CHECK ((completion_event_id IS NULL) = (version = 1)),
    CHECK ((journal_id IS NOT NULL) = (version = 5))
);

CREATE INDEX survey_expense_report
    ON ovf_acc.survey_expense (tenant_id, company_code, project_id)
    WHERE journal_id IS NOT NULL;
CREATE INDEX survey_expense_project
    ON ovf_acc.survey_expense (tenant_id, company_code, project_id, id);

CREATE TABLE ovf_acc.survey_event_receipt (
    tenant_id uuid NOT NULL,
    event_id uuid NOT NULL,
    envelope jsonb NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, event_id)
);

ALTER TABLE ovf_acc.survey_expense ADD CONSTRAINT survey_expense_completion_receipt
    FOREIGN KEY (tenant_id, completion_event_id) REFERENCES ovf_acc.survey_event_receipt (tenant_id, event_id);

CREATE TABLE ovf_acc.survey_expense_action (
    tenant_id uuid NOT NULL,
    expense_id uuid NOT NULL,
    expected_version bigint NOT NULL CHECK (expected_version BETWEEN 2 AND 4),
    action text NOT NULL,
    actor_id text NOT NULL,
    action_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, expense_id, expected_version),
    FOREIGN KEY (tenant_id, expense_id) REFERENCES ovf_acc.survey_expense (tenant_id, id),
    CHECK ((expected_version, action) IN ((2, 'submit'), (3, 'approve_level_one'), (4, 'approve_level_two')))
);

ALTER TABLE ovf_acc.survey_expense ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.survey_expense FORCE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.survey_event_receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.survey_event_receipt FORCE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.survey_expense_action ENABLE ROW LEVEL SECURITY;
ALTER TABLE ovf_acc.survey_expense_action FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_survey_expense ON ovf_acc.survey_expense
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_survey_receipt ON ovf_acc.survey_event_receipt
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_survey_action ON ovf_acc.survey_expense_action
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
