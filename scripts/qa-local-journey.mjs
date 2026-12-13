#!/usr/bin/env node
// Local counterpart to qa-journey.mjs. No external services or production identities.
// Set OVF_SERVER_BIN, OVF_ERP_BIN and two disposable PostgreSQL URLs on 127.0.0.1
// named fwtest and erptest (or containing a test, journey or qa segment) in
// OVF_TEST_DATABASE_URL and ERP_TEST_DATABASE_URL.
// Run node scripts/qa-local-journey.mjs [--browser] [--gis-relay] from the ERP root. The optional
// browser stage uses ERP_WEB_DIST (default apps/web/dist) and local Playwright.
// --gis-relay needs OVG_OPS_BIN, OVG_GIS_ROOT and OVG_TEST_DATABASE_URL for a
// separate, empty loopback gistest database with permission to create a login.
// Override psql and openssl paths via OVG_TEST_PSQL and OVG_TEST_OPENSSL.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { accessSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { exerciseSuite, suiteApps } from './support/erp-suite-journey.mjs';
import {
  registerSurveyExpense, settleSurveyExpense, surveyRequest,
} from './support/survey-expense-journey.mjs';

const host = '127.0.0.1';
assert(process.argv.slice(2).every(arg => ['--browser', '--gis-relay', '--gis-workbench'].includes(arg)), 'Invalid QA option');
let relay;
const browser = process.argv.includes('--browser');
const workbench = process.argv.includes('--gis-workbench');
assert(!workbench || browser, 'The GIS handoff requires --browser');
const dist = resolve(process.env.ERP_WEB_DIST || 'apps/web/dist');
const childEnv = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LOCALAPPDATA']
  .filter(key => process.env[key]).map(key => [key, process.env[key]]));
function testDatabase(name) {
  let url;
  try { url = new URL(process.env[name]); } catch { throw Error('Missing test URL in ' + name); }
  assert(['postgres:', 'postgresql:'].includes(url.protocol) && url.hostname === host && url.port &&
    !url.search && !url.hash && /^\/[a-z0-9_-]+$/i.test(url.pathname) &&
    /(?:^\/|[_-])(?:fwtest|erptest|test|journey|qa)(?:[_-]|$)/i.test(url.pathname),
    'Expected an isolated test database in ' + name);
  return url;
}
const hubDb = testDatabase('OVF_TEST_DATABASE_URL');
const erpDb = testDatabase('ERP_TEST_DATABASE_URL');
assert(hubDb.port !== erpDb.port || hubDb.pathname !== erpDb.pathname, 'Use separate databases');
for (const key of ['OVF_SERVER_BIN', 'OVF_ERP_BIN']) {
  assert(process.env[key], 'Missing ' + key);
  accessSync(process.env[key]);
}
if (browser) accessSync(join(dist, 'index.html'));
async function localOrigin() {
  const server = createServer().listen(0, host);
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolveClose => server.close(resolveClose));
  return 'http://' + host + ':' + port;
}
const hub = await localOrigin(), erpOrigin = await localOrigin();
assert.notEqual(hub, erpOrigin);
const secret = () => randomBytes(32).toString('hex');
const tenant = randomUUID(), outside = randomUUID();
const org = workbench ? process.env.OVG_TEST_ORG : randomUUID();
const project = workbench ? process.env.OVG_TEST_PROJECT : randomUUID();
for (const id of [org, project]) assert(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id), 'Expected GIS test UUIDs');
const binding = 'gis-' + randomUUID();
const ingressKey = secret(), forwardKey = secret();
const hubAuth = { OVF_AUTH_SECRET: secret(), OVF_AUTH_AUDIENCE: 'openviet-framework' };
const erpAuth = { OVF_AUTH_SECRET: secret(), OVF_AUTH_AUDIENCE: 'openviet-erp' };
const witness = {
  gis_organization_id: org, gis_project_id: project, gis_assignment_id: randomUUID(),
  assigned_event_id: randomUUID(), completed_event_id: randomUUID(),
  assigned_revision: 1, completed_revision: 2,
};
const companyCode = 'OVF-VN', amountVnd = '120000';
const gisOrigin = 'https://gis.openviet.test';
const label = 'Khảo sát thử nghiệm';
const reference = { version: 1, organization_id: org, project_id: project };
const mapping = JSON.stringify([{ tenant_id: tenant, project: { label, reference } }]);
const link = gisOrigin + '/app/organizations/' + org + '/projects/' + project + '/map';

function identities(auth) {
  return Object.fromEntries(Object.entries({
    admin: 'admin', requester: 'editor', reviewer1: 'approver', reviewer2: 'approver',
    viewer: 'viewer', outsider: 'admin',
  }).map(([name, role]) => {
    const subject = 'qa-' + name;
    const token = execFileSync(process.execPath, ['scripts/mint-dev-jwt.mjs',
      name === 'outsider' ? outside : tenant, subject, role, '900'], {
      env: { ...childEnv, ...auth }, encoding: 'utf8', windowsHide: true,
    }).trim();
    return [name, { subject, token }];
  }));
}
const work = identities(hubAuth), tokens = identities(erpAuth);
const scratch = mkdtempSync(join(tmpdir(), 'ov-survey-local-'));
const processes = new Set();
function launch(file, args, env) {
  const child = spawn(file, args, {
    env: { ...childEnv, ...env }, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.on('data', data => {
    for (const line of data.toString().split('\n')) {
      if (/error|invalid|missing|failed|required/i.test(line) &&
          !/postgres:|secret|password|token|cookie|authorization|eyJ/i.test(line)) {
        console.error(line.slice(0, 240).replace(/[\w.-]{50,}/g, '[redacted]'));
      }
    }
  });
  child.on('error', error => { child.startupError = error; });
  processes.add(child);
  return child;
}
async function stop(child) {
  if (!processes.delete(child) || child.exitCode !== null || child.signalCode || child.startupError) return;
  const stopped = once(child, 'exit');
  child.kill();
  const guard = setTimeout(() => child.kill('SIGKILL'), 5000);
  try { await stopped; } finally { clearTimeout(guard); }
}
async function until(description, check) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    for (const child of processes) {
      if (child.startupError) throw child.startupError;
      if (child.exitCode !== null || child.signalCode) throw Error('Service exited during ' + description);
    }
    const value = await check();
    if (value) return value;
    await delay(200);
  }
  throw Error('Timed out during ' + description);
}
async function waitFor(origin, platform) {
  const health = await until(platform + ' startup', async () => {
    const res = await fetch(origin + '/api/health', {
      signal: AbortSignal.timeout(2000), redirect: 'error',
    }).catch(() => null);
    return res?.ok && res.json();
  });
  assert.equal(health.platform, platform);
  assert.equal(health.mode, 'development');
  assert.equal(health.storage_backend, 'postgres');
  assert.equal(health.auth_mode, 'hs256_dev');
  assert.equal((await surveyRequest(origin, '/api/ready')).ready, true);
}
async function start(origin, migrate, worker = false) {
  const framework = origin === hub;
  const service = launch(framework ? process.env.OVF_SERVER_BIN : process.env.OVF_ERP_BIN, [], {
    OVF_ENV: 'development', OVF_AUTO_MIGRATE: migrate ? '1' : '0',
    OVF_BIND_ADDR: new URL(origin).host, OVF_OUTBOX_WORKER: worker ? '1' : '0',
    OVF_BLOB_DIR: join(scratch, framework ? 'fw' : 'erp'),
    ...(framework ? {
      ...hubAuth, DATABASE_URL: hubDb.href,
      OVF_ECOSYSTEM_SOURCES: JSON.stringify([{
        id: binding, tenant_id: tenant, source: 'gis', source_tenant_id: org, signing_secret: ingressKey,
      }]),
      OVF_ECOSYSTEM_FORWARDING: JSON.stringify([{
        source_binding_id: binding, signing_secret: forwardKey,
        endpoint: erpOrigin + '/api/erp/integrations/survey-events',
      }]),
    } : {
      ...erpAuth, DATABASE_URL: erpDb.href,
      ERP_APPS: suiteApps.join(','),
      ERP_GIS_ORIGIN: gisOrigin, ERP_GIS_PROJECTS: mapping,
      ERP_SURVEY_COMPLETION_HMAC_KEY: forwardKey,
      ERP_SURVEY_OVERVIEW_POINTS: JSON.stringify([{
        tenant_id: tenant, organization_id: org, project_id: project, longitude: 106.6, latitude: 10.7,
      }]),
    }),
  });
  await waitFor(origin, framework ? 'OpenVietFramework' : 'OpenVietERP');
  return service;
}

// Same wire format as OpenVietGis tools/ovg-ops/src/survey_relay.rs.
// The fixture substitutes only the emitting GIS service, never the two receivers.
const assigned = {
  version: 1, source_tenant_id: org, id: witness.assigned_event_id,
  resource_id: witness.gis_assignment_id, resource_version: 1, kind: 'survey_assigned',
  occurred_at: new Date().toISOString(),
};
const completed = { ...assigned, id: witness.completed_event_id, resource_version: 2, kind: 'survey_completed' };
const sign = (key, input) => 'sha256=' + createHmac('sha256', key).update(input).digest('hex');
const scope = '/api/admin/ecosystem/sources/' + binding;
const inbox = '/api/work/ecosystem';
const timeline = inbox + '/' + binding + '/' + witness.gis_assignment_id + '/timeline';
const workspace = scope + '/workspace/' + witness.gis_assignment_id;
const hubCall = (path, identity, status = 200, body) => surveyRequest(hub, path, {
  identity, status, body, method: body ? 'PUT' : 'GET',
});
async function receive(event, status, key = ingressKey) {
  const body = JSON.stringify(event);
  const result = await surveyRequest(hub, '/api/ecosystem/sources/' + binding + '/events', {
    method: 'POST', status, body, headers: { 'x-ovf-signature': sign(key, body) },
  });
  if (status === 201 || status === 200) {
    assert.deepEqual(result, { status: status === 201 ? 'recorded' : 'replay' });
  }
}
function sendToLedger(status, key, changes = {}, skew = 0) {
  const body = JSON.stringify({ ...completed, ...changes });
  const timestamp = String(Math.floor(Date.now() / 1000) + skew);
  return surveyRequest(erpOrigin, '/api/erp/integrations/survey-events', {
    method: 'POST', status, body, headers: {
      'x-ovf-signature': sign(key, timestamp + '.' + body), 'x-ovf-timestamp': timestamp,
    },
  });
}

async function run() {
  const receiver = await start(hub, true);
  const erp = await start(erpOrigin, true);
  for (const [origin, users] of [[hub, work], [erpOrigin, tokens]]) {
    for (const [name, identity] of Object.entries(users)) {
      const me = await surveyRequest(origin, '/api/auth/me', { identity });
      assert.equal(me.user_id, identity.subject);
      assert.equal(me.tenant_id, name === 'outsider' ? outside : tenant);
    }
    await surveyRequest(origin, '/api/auth/me', { identity: origin === hub ? tokens.admin : work.admin, status: 401 });
  }
  console.log('PASS two PostgreSQL services, new readiness API and distinct local identities');
  await hubCall('/api/admin/users', work.admin, 200, {
    user_id: work.requester.subject, display_name: 'Survey assignee', roles: ['editor'],
    status: 'active', user_type: 'system',
  });
  await receive(assigned, 401, forwardKey);
  await receive({ ...assigned, source_tenant_id: outside }, 403);
  if (process.argv.includes('--gis-relay')) {
    const { startRelay } = await import('./support/local-gis-relay.mjs');
    relay = await startRelay({ hub, binding, ingressKey, org, scratch, childEnv });
  }
  if (relay) await relay.deliver(assigned);
  else await receive(assigned, 201);
  await receive(assigned, 200);
  await receive({ ...assigned, id: randomUUID() }, 409);
  const assignment = { assignee_user_id: work.requester.subject, expected_revision: null };
  assert.equal((await hubCall(workspace, work.admin, 200, assignment)).revision, 1);
  await hubCall(workspace, work.admin, 409, assignment);
  await hubCall(workspace, work.viewer, 403, assignment);
  assert.deepEqual((await hubCall(inbox, work.requester)).map(row => row.event.id), [assigned.id]);
  assert.deepEqual(await hubCall(inbox, work.viewer), []);
  await hubCall(timeline, work.outsider, 404);
  await hubCall(timeline, work.viewer, 404);
  await hubCall(scope + '/deliveries', work.requester, 403);
  await hubCall(scope + '/receipts', work.outsider, 404);
  console.log('PASS signed GIS assignment fixture, replay, version conflict and private workspace');

  const expense = await registerSurveyExpense({ erpOrigin, tokens, witness, companyCode, amountVnd });
  const expensePath = '/api/erp/survey-expenses/' + expense.id;
  await sendToLedger(401, ingressKey);
  await sendToLedger(401, forwardKey, {}, -360);
  await sendToLedger(403, forwardKey, { source_tenant_id: outside });
  await sendToLedger(409, forwardKey, { resource_version: witness.assigned_revision });
  if (relay) await relay.deliver(completed);
  else await receive(completed, 201);
  await receive(completed, 200);
  const rows = await hubCall(scope + '/deliveries', work.admin);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].event_id, completed.id);
  assert.equal(rows[0].status, 'pending');
  assert.equal(rows[0].attempts, 0);
  const readExpense = () => surveyRequest(erpOrigin, expensePath, { identity: tokens.requester });
  assert.equal((await readExpense()).status, 'awaiting_survey');
  await stop(receiver);
  await start(hub, false, true);
  const delivery = await until('signed delivery to ERP', async () =>
    (await hubCall(scope + '/deliveries', work.admin)).find(row => row.status === 'delivered'));
  assert.equal(delivery.event_id, completed.id);
  assert.equal(delivery.http_status, 200);
  assert.equal(delivery.attempts, 1);
  await receive(completed, 200);
  assert.equal((await hubCall(scope + '/deliveries', work.admin)).length, 1);
  const receipts = await hubCall(scope + '/receipts', work.admin);
  assert.deepEqual(receipts.map(r => r.event_id).sort(), [assigned.id, completed.id].sort());
  const history = await hubCall(timeline, work.requester);
  assert.deepEqual(history.map(row => row.event.id), [completed.id, assigned.id]);
  assert.deepEqual((await hubCall(inbox, work.requester)).map(row => row.event.id), [completed.id]);
  assert.equal((await readExpense()).completion_event_id, completed.id);
  console.log('PASS two receipts, restart with worker enabled, one signed completion and one ERP draft');

  const { claim } = await settleSurveyExpense({
    erpOrigin, tokens, witness, claimId: expense.id, companyCode, amountVnd,
  });
  const ack = await sendToLedger(200, forwardKey);
  assert.deepEqual(ack, { status: 'posted', event_id: completed.id, survey_expense_id: claim.id });
  await sendToLedger(409, forwardKey, { resource_version: witness.completed_revision + 1 });
  await sendToLedger(409, forwardKey, { id: randomUUID() });
  assert.deepEqual(await sendToLedger(200, forwardKey), ack);
  console.log('PASS ERP rejected stale, cross-tenant and conflicting completions without changing the posted claim');
  const verifySuite = await exerciseSuite(erpOrigin, tokens);
  let webOrigin, env, expenseId;
  if (browser) {
    webOrigin = await localOrigin();
    launch(process.execPath, ['scripts/serve-web-local.mjs', dist, new URL(webOrigin).port, erpOrigin], {});
    await waitFor(webOrigin, 'OpenVietERP');
    env = {
      ...childEnv, OVF_STAGING_URL: webOrigin, OVF_TENANT_A_TOKEN: tokens.admin.token,
      OVF_TENANT_B_TOKEN: tokens.outsider.token, OVF_APPROVER_TOKEN: tokens.reviewer1.token,
      ERP_GIS_VIEWER_TOKEN: tokens.viewer.token, ERP_GIS_ORIGIN: gisOrigin, ERP_GIS_PROJECTS: mapping,
    };
    const seed = file => execFileSync(process.execPath, ['scripts/' + file, 'seed'], {
      encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true, timeout: 90000,
    }).trim();
    console.log(seed('accounting-staging-uat.mjs'));
    expenseId = seed('gis-reference-staging-uat.mjs');
    const { inspectCostMap } = await import('./support/local-cost-map.mjs');
    await inspectCostMap({ webOrigin, tokens, amountVnd, label, link, claimId: claim.id, workbench });
  }
  await stop(erp);
  await start(erpOrigin, false);
  await verifySuite();
  assert.equal((await readExpense()).journal_id, claim.journal_id);
  if (browser) {
    for (const file of ['accounting-staging-uat.mjs', 'gis-reference-staging-uat.mjs']) {
      execFileSync(process.execPath, ['scripts/' + file, 'restored'], {
        env: { ...env, ERP_GIS_TEST_EXPENSE_ID: expenseId }, stdio: 'inherit', windowsHide: true, timeout: 90000,
      });
    }
  }
  const reverse = '/api/accounting/journals/' + claim.journal_id + '/reverse';
  const request = {
    method: 'POST', body: { company_code: companyCode, expected_version: 2,
      reason: 'Synthetic QA reversal', reversal_date: '2026-12-12' },
  };
  await surveyRequest(erpOrigin, reverse, { ...request, identity: tokens.requester, status: 403 });
  await surveyRequest(erpOrigin, reverse, { ...request, identity: tokens.reviewer2 });
  await surveyRequest(erpOrigin, reverse, { ...request, identity: tokens.reviewer2, status: 409 });
  const report = await surveyRequest(erpOrigin,
    '/api/erp/survey-expenses/report?company=' + companyCode + '&project_id=' + project,
    { identity: tokens.admin });
  assert.equal(report.posted_claims, 1);
  assert.equal(report.expense_debit, amountVnd);
  assert.equal(report.expense_credit, amountVnd);
  assert.equal(report.actual_cost_vnd, '0');
  await hubCall(workspace, work.admin, 200, { assignee_user_id: null, expected_revision: 1 });
  assert.deepEqual(await hubCall(inbox, work.requester), []);
  await hubCall(timeline, work.requester, 404);
  console.log('PASS durable posting after ERP restart, reversal to zero, repeated reversal denied, workspace revoked');
  console.log(JSON.stringify({ fixture: relay ? 'ovg-ops with synthetic outbox' : 'synthetic GIS relay v1', project, assignment: assigned.resource_id,
    event: completed.id, claim: claim.id, journal: claim.journal_id, browser }));
}

try {
  await run();
} finally {
  await Promise.all([...processes].map(stop));
  rmSync(scratch, { recursive: true, force: true });
  relay?.close();
}
