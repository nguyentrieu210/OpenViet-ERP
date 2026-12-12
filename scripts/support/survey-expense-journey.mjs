import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const root = '/api/erp/survey-expenses';
const accountsPath = '/api/accounting/accounts';

export async function surveyRequest(erpOrigin, path, {
  identity, headers = {}, body, method = 'GET', status = 200,
} = {}) {
  if (identity) headers = { ...headers, Authorization: `Bearer ${identity.token}` };
  if (body !== undefined && typeof body !== 'string') {
    body = JSON.stringify(body);
    headers = { ...headers, 'Content-Type': 'application/json' };
  }
  const response = await fetch(new URL(path, erpOrigin), {
    method, headers, body, signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, status, `${method} ${path}: unexpected HTTP status`);
  return response.json();
}

async function ensureChart(erpOrigin, identity, companyCode, expenseAccountCode, payableAccountCode) {
  const existing = await surveyRequest(erpOrigin, `${accountsPath}?company=${encodeURIComponent(companyCode)}`, { identity });
  for (const [code, type, name] of [
    [expenseAccountCode, 'expense', 'Chi phí khảo sát'],
    [payableAccountCode, 'liability', 'Phải trả khảo sát'],
  ]) {
    const current = existing.find(account => account.code === code);
    if (current) {
      assert.equal(current.account_type, type);
      assert.equal(current.currency, 'VND');
      assert.equal(current.is_active, true);
      continue;
    }
    await surveyRequest(erpOrigin, accountsPath, {
      identity,
      method: 'POST',
      status: 201,
      body: { company_code: companyCode, code, name, account_type: type, currency: 'VND' },
    });
  }
}

export async function registerSurveyExpense({
  erpOrigin, tokens, witness, companyCode = 'OVF-VN', amountVnd = '120000',
  postingDate = '2026-12-11', expenseAccountCode = '642', payableAccountCode = '331',
}) {
  assert(witness.gis_assignment_id && witness.gis_organization_id && witness.gis_project_id);
  assert(Number.isSafeInteger(witness.assigned_revision) && witness.assigned_revision > 0);
  await ensureChart(erpOrigin, tokens.admin, companyCode, expenseAccountCode, payableAccountCode);
  const path = `${root}/assignments/${witness.gis_assignment_id}`;
  const body = {
    source_tenant_id: witness.gis_organization_id,
    project_id: witness.gis_project_id,
    assigned_revision: witness.assigned_revision,
    company_code: companyCode,
    requester_id: tokens.requester.subject,
    reviewer1_id: tokens.reviewer1.subject,
    reviewer2_id: tokens.reviewer2.subject,
    amount_vnd: amountVnd,
    expense_account_code: expenseAccountCode,
    payable_account_code: payableAccountCode,
    posting_date: postingDate,
  };
  await surveyRequest(erpOrigin, path, { identity: tokens.requester, method: 'PUT', body, status: 403 });
  await surveyRequest(erpOrigin, path, {
    identity: tokens.admin, method: 'PUT', body: { ...body, reviewer2_id: body.reviewer1_id }, status: 422,
  });
  const options = { identity: tokens.admin, method: 'PUT', body };
  const claim = await surveyRequest(erpOrigin, path, options);
  assert.equal(claim.status, 'awaiting_survey');
  assert.equal(claim.version, 1);
  assert.equal(claim.journal_id, null);
  assert.equal(claim.amount_vnd, amountVnd);
  assert.equal((await surveyRequest(erpOrigin, path, options)).id, claim.id);
  await surveyRequest(erpOrigin, path, {
    ...options, status: 409, body: { ...body, amount_vnd: amountVnd === '1' ? '2' : '1' },
  });
  console.log('PASS: admin bound ERP payment terms and three distinct actors to the exact GIS assignment');
  return claim;
}

export async function settleSurveyExpense({
  erpOrigin, tokens, witness, claimId, companyCode = 'OVF-VN', amountVnd = '120000',
}) {
  const claimPath = `${root}/${claimId}`;
  const actionPath = `${claimPath}/actions`;
  const query = new URLSearchParams({ project_id: witness.gis_project_id, company: companyCode });
  const reportPath = `${root}/report?${query}`;
  const act = (identity, action, version, status = 200) => surveyRequest(erpOrigin, actionPath, {
    identity, method: 'POST', status, body: { action, expected_version: version },
  });
  const requireStatus = (claim, status, version) => {
    assert.equal(claim.id, claimId);
    assert.equal(claim.status, status);
    assert.equal(claim.version, version);
  };
  const requireAction = async (identity, actions) => {
    const list = await surveyRequest(erpOrigin, `${root}?${query}`, { identity });
    assert.deepEqual(list.claims.find(row => row.id === claimId)?.allowed_actions, actions);
  };
  const report = () => surveyRequest(erpOrigin, reportPath, { identity: tokens.admin });

  let draft;
  const until = Date.now() + 60_000;
  do {
    draft = await surveyRequest(erpOrigin, claimPath, { identity: tokens.requester });
    if (draft.status !== 'awaiting_survey') break;
    await delay(500);
  } while (Date.now() < until);
  requireStatus(draft, 'draft', 2);
  assert.equal(draft.assignment_id, witness.gis_assignment_id);
  assert.equal(draft.completion_event_id, witness.completed_event_id);
  assert.equal(draft.completed_revision, witness.completed_revision);
  assert.equal(draft.journal_id, null);
  assert.equal(draft.amount_vnd, amountVnd);
  await requireAction(tokens.requester, ['submit']);
  await requireAction(tokens.reviewer1, []);
  await act(tokens.reviewer2, 'approve_level_two', 4, 409);
  await act(tokens.reviewer1, 'submit', 2, 403);
  assert.equal((await report()).actual_cost_vnd, '0');

  requireStatus(await act(tokens.requester, 'submit', 2), 'awaiting_level_one', 3);
  await requireAction(tokens.reviewer1, ['approve_level_one']);
  await requireAction(tokens.reviewer2, []);
  await act(tokens.admin, 'approve_level_one', 3, 403);
  await act(tokens.reviewer2, 'approve_level_one', 3, 403);
  await act(tokens.requester, 'approve_level_one', 3, 403);
  const levelOne = await act(tokens.reviewer1, 'approve_level_one', 3);
  requireStatus(levelOne, 'awaiting_level_two', 4);
  assert.equal(levelOne.journal_id, null);
  await requireAction(tokens.reviewer2, ['approve_level_two']);
  await act(tokens.reviewer1, 'approve_level_two', 4, 403);
  await act(tokens.reviewer2, 'approve_level_two', 3, 409);
  assert.equal((await report()).actual_cost_vnd, '0');

  const [claim, duplicate] = await Promise.all([
    act(tokens.reviewer2, 'approve_level_two', 4),
    act(tokens.reviewer2, 'approve_level_two', 4),
  ]);
  requireStatus(claim, 'posted', 5);
  assert.match(claim.journal_id, /^[\da-f-]{36}$/);
  assert.equal(duplicate.journal_id, claim.journal_id);
  await requireAction(tokens.reviewer2, []);
  const summary = await report();
  assert.deepEqual(summary, {
    project_id: witness.gis_project_id, company_code: companyCode, currency: 'VND',
    posted_claims: 1, expense_debit: amountVnd, expense_credit: '0', actual_cost_vnd: amountVnd,
  });
  const journals = await surveyRequest(erpOrigin, `/api/accounting/journals?company=${encodeURIComponent(companyCode)}`, {
    identity: tokens.admin,
  });
  const surveyJournals = journals.filter(journal => journal.memo.includes(claimId));
  assert.equal(surveyJournals.length, 1);
  const [journal] = surveyJournals;
  assert.equal(journal.id, claim.journal_id);
  assert.equal(journal.status, 'posted');
  assert.equal(journal.posted_by, tokens.reviewer2.subject);
  assert.deepEqual(journal.lines.map(line => [line.account_code, line.debit, line.credit]), [
    [claim.expense_account_code, amountVnd, '0'], [claim.payable_account_code, '0', amountVnd],
  ]);
  if (tokens.outsider) {
    await surveyRequest(erpOrigin, claimPath, { identity: tokens.outsider, status: 404 });
    await surveyRequest(erpOrigin, reportPath, { identity: tokens.outsider, status: 404 });
    await act(tokens.outsider, 'approve_level_two', 4, 404);
    const outsiderProjects = await surveyRequest(erpOrigin, `${root}/projects?company=${companyCode}`, {
      identity: tokens.outsider,
    });
    assert(!outsiderProjects.projects.some(project => project.project_id === witness.gis_project_id));
  }
  console.log('PASS: distinct two-level ERP approvals, one balanced journal after concurrent retries, project cost and tenant isolation');
  return { claim, report: summary };
}
