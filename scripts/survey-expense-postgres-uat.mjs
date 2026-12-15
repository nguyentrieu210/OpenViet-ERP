import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { registerSurveyExpense, settleSurveyExpense, surveyRequest } from './support/survey-expense-journey.mjs';

const erpOrigin = process.env.OVF_STAGING_URL;
const key = process.env.ERP_SURVEY_COMPLETION_HMAC_KEY;
const tenant = '11111111-1111-4111-8111-111111111111';
const otherTenant = '22222222-2222-4222-8222-222222222222';
const organization = '33333333-3333-4333-8333-333333333333';
const project = '44444444-4444-4444-8444-444444444444';
const companyCode = 'OVF-VN';
const amountVnd = '120000';
assert(erpOrigin && key);

const tokens = Object.fromEntries([
  ['admin', tenant, 'survey-uat-admin', 'admin'],
  ['requester', tenant, 'survey-uat-requester', 'editor'],
  ['reviewer1', tenant, 'survey-uat-review-1', 'approver'],
  ['reviewer2', tenant, 'survey-uat-review-2', 'approver'],
  ['outsider', otherTenant, 'survey-uat-outsider', 'admin'],
].map(([name, tenantId, subject, role]) => {
  const token = execFileSync(process.execPath, ['scripts/mint-dev-jwt.mjs', tenantId, subject, role, '600'], {
    encoding: 'utf-8',
  }).trim();
  return [name, { subject, token }];
}));

const witness = {
  gis_organization_id: organization, gis_project_id: project, gis_assignment_id: randomUUID(),
  assigned_revision: 1, completed_revision: 2, assigned_event_id: randomUUID(), completed_event_id: randomUUID(),
};
const assigned = {
  version: 1, source_tenant_id: organization, id: witness.assigned_event_id,
  resource_id: witness.gis_assignment_id, resource_version: witness.assigned_revision,
  kind: 'survey_assigned', occurred_at: new Date().toISOString(),
};
const completed = {
  ...assigned, id: witness.completed_event_id, resource_version: witness.completed_revision, kind: 'survey_completed',
};

function deliver(event, status = 200, { keyOverride = key, skew = 0 } = {}) {
  const body = JSON.stringify(event);
  const stamp = String(Math.floor(Date.now() / 1000) + skew);
  const tag = createHmac('sha256', keyOverride).update(stamp + '.').update(body).digest('hex');
  return surveyRequest(erpOrigin, '/api/erp/integrations/survey-events', {
    method: 'POST', status, body,
    headers: { 'X-OVF-Timestamp': stamp, 'X-OVF-Signature': 'sha256=' + tag },
  });
}

await surveyRequest(erpOrigin, '/api/erp/survey-expenses/projects?company=SURVEY-UAT', {
  identity: tokens.requester, status: 403,
});
const projectCatalog = await surveyRequest(erpOrigin, `/api/erp/survey-expenses/projects?company=${companyCode}`, {
  identity: tokens.requester,
});
assert.deepEqual(projectCatalog.projects, [{
  project_id: project, organization_id: organization, label: 'Survey fixture',
  open_url: `https://gis.example.org/app/organizations/${organization}/projects/${project}/map`,
  longitude: 106, latitude: 10,
}]);
assert.deepEqual(projectCatalog.overview.markers, [{ project_id: project, x: 280, y: 128 }]);
assert.equal(projectCatalog.overview.meridians[2].degrees, 106);
assert.equal(projectCatalog.overview.parallels[2].degrees, 10);
await deliver(assigned, 401, { keyOverride: 'different-direction-key' });
await deliver(assigned, 401, { skew: -301 });
await deliver({ ...assigned, source_tenant_id: randomUUID() }, 403);
const assignedAck = await deliver(assigned);
assert.deepEqual(assignedAck, { event_id: assigned.id, survey_expense_id: null, status: 'acknowledged' });
await deliver({ ...assigned, resource_version: 2 }, 409);
await deliver(completed, 404);

const draft = await registerSurveyExpense({ erpOrigin, tokens, witness, companyCode, amountVnd });
await surveyRequest(erpOrigin, `/api/erp/survey-expenses/${draft.id}/actions`, {
  identity: tokens.requester, method: 'POST', status: 409,
  body: { action: 'submit', expected_version: 2 },
});
await deliver({ ...completed, resource_version: 1 }, 409);
const [first, second] = await Promise.all([deliver(completed), deliver(completed)]);
assert.deepEqual(first, second);
assert.deepEqual(first, { event_id: completed.id, survey_expense_id: draft.id, status: 'draft' });
await deliver({ ...completed, id: randomUUID(), resource_version: 3 }, 409);
const { claim } = await settleSurveyExpense({ erpOrigin, tokens, witness, claimId: draft.id, companyCode, amountVnd });
assert.deepEqual(await deliver(completed), { event_id: completed.id, survey_expense_id: draft.id, status: 'posted' });

const journalPath = `/api/accounting/journals/${claim.journal_id}/reverse`;
await surveyRequest(erpOrigin, journalPath, {
  identity: tokens.reviewer2, method: 'POST', body: {
    company_code: companyCode, expected_version: 2, reason: 'Isolated reversal acceptance', reversal_date: '2026-12-12',
  },
});
const report = await surveyRequest(erpOrigin, `/api/erp/survey-expenses/report?company=${companyCode}&project_id=${project}`, {
  identity: tokens.admin,
});
assert.equal(report.posted_claims, 1);
assert.equal(report.expense_debit, amountVnd);
assert.equal(report.expense_credit, amountVnd);
assert.equal(report.actual_cost_vnd, '0');
console.log('PASS: source authentication, freshness, missing binding retry, version conflict, event deduplication and reversal-aware net expense');
