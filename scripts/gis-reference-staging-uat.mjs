import assert from 'node:assert/strict';

const {
  OVF_STAGING_URL,
  OVF_TENANT_A_TOKEN: admin,
  OVF_TENANT_B_TOKEN: foreignAdmin,
  ERP_GIS_TEST_EXPENSE_ID,
  ERP_GIS_VIEWER_TOKEN: viewer,
  ERP_GIS_ORIGIN,
  ERP_GIS_PROJECTS,
} = process.env;

assert(OVF_STAGING_URL && admin && foreignAdmin && viewer && ERP_GIS_ORIGIN && ERP_GIS_PROJECTS);
const mapped = JSON.parse(ERP_GIS_PROJECTS)[0].project;
const reference = mapped.reference;
const expectedUrl = ERP_GIS_ORIGIN + '/app/organizations/' + reference.organization_id + '/projects/' + reference.project_id + '/map';
const claimsPath = '/api/docs/erp_core/ExpenseClaim';

async function request(method, path, status, token, body) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(OVF_STAGING_URL + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json().catch(() => null);
  assert.equal(response.status, status, method + ' ' + path + ' ' + JSON.stringify(data));
  return data;
}

function linkPath(id) {
  return '/api/erp/expense-claims/' + id + '/gis-reference';
}

async function assertLink(id) {
  const view = await request('GET', linkPath(id), 200, viewer);
  assert.deepEqual(view.linked, { project: mapped, open_url: expectedUrl });
  assert.equal(view.can_attach, false);
  assert.deepEqual(view.project_options, []);
  await request('GET', linkPath(id), 404, foreignAdmin);
  await request('GET', linkPath(id), 401);
}

if (process.argv[2] === 'seed') {
  await request('POST', '/api/docs/erp_core/Employee', 201, admin, {
    data: { employee_code: 'GIS-FIXTURE', full_name: 'Synthetic Survey Operator', employment_type: 'full_time', active: true },
  });
  const claim = await request('POST', claimsPath, 201, admin, {
    data: {
      requester: 'GIS-FIXTURE', claim_date: '2026-12-11', category: 'travel', amount_vnd: '1000',
      items: [{ expense_type: 'travel', description: 'Synthetic survey expense', qty: 1, amount_vnd: '1000' }],
      justification: 'Synthetic GIS reference UAT',
    },
  });
  const path = linkPath(claim.id);
  const input = { expected_expense_version: claim.version, reference };
  const hint = new URLSearchParams({ ovg_org: reference.organization_id, ovg_project: reference.project_id });
  const landing = await fetch(OVF_STAGING_URL + '/?' + hint);
  assert.equal(landing.status, 200);
  assert.match(await landing.text(), /<script\b[^>]*type="module"/);
  const pending = await request('GET', path, 200, admin);
  assert.equal(pending.linked, null);
  assert.equal(pending.can_attach, true);
  assert.deepEqual(pending.project_options, [mapped]);
  await request('PUT', path, 403, viewer, input);
  await request('PUT', path, 404, foreignAdmin, input);
  await request('PUT', path, 404, admin, { ...input, reference: { ...reference, project_id: '55555555-5555-4555-8555-555555555555' } });
  await request('PUT', path, 409, admin, { ...input, expected_expense_version: claim.version + 1 });
  assert.deepEqual(await request('PUT', path, 200, admin, input), { project: mapped, open_url: expectedUrl });
  assert.deepEqual(await request('PUT', path, 200, admin, input), { project: mapped, open_url: expectedUrl });
  const unchanged = await request('GET', claimsPath + '/' + claim.id, 200, admin);
  assert.equal(unchanged.version, claim.version);
  assert.equal(unchanged.workflow_state, 'draft');
  await assertLink(claim.id);
  const pendingReview = await request('POST', claimsPath + '/' + claim.id + '/workflow', 200, admin, {
    expected_version: claim.version, action: 'request_approval',
  });
  assert.equal(pendingReview.workflow_state, 'pending_approval');
  await request('PUT', path, 409, admin, { ...input, expected_expense_version: pendingReview.version });
  console.error('PASS: authorized ERP GIS reference, replay, stale draft, tenant isolation and destination URL');
  console.log(claim.id);
} else {
  assert.equal(process.argv[2], 'restored');
  assert(ERP_GIS_TEST_EXPENSE_ID);
  await assertLink(ERP_GIS_TEST_EXPENSE_ID);
  console.log('PASS: restored ERP GIS reference with the normal application role');
}
