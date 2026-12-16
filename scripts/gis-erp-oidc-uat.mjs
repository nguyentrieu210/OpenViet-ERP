import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startGisStage } from './support/gis-real-stage.mjs';
import {
  erpOrigin, gisOrigin, organizationId, projectApiPath, projectId, projectLabel,
  startErpOidcStage, workspacePath,
} from './support/erp-gis-oidc-stage.mjs';

const gisSource = process.env.ERP_GIS_BROWSER_SOURCE;
const provider = process.argv[2] || 'keycloak';
assert(['rauthy', 'keycloak'].includes(provider));
assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Requires a disposable GitHub Actions runner');
assert(gisSource);
assert.equal(process.env.ERP_GIS_BROWSER_ORIGIN, erpOrigin, 'The GIS bundle must use this isolated ERP origin');
const { chromium, expect } = createRequire(join(gisSource, 'package.json'))('@playwright/test');
const claimsPath = '/api/docs/erp_core/ExpenseClaim';
const workspaceUrl = gisOrigin + workspacePath;
const landingUrl = erpOrigin + '/?' + new URLSearchParams({ ovg_org: organizationId, ovg_project: projectId });
const catalogPath = projectApiPath + '/integration-hub/catalog';
const erpLinkName = 'Mở chi khảo sát trong OpenViet ERP (tab mới)';

async function newContext(browser, { issuer }) {
  const allowedOrigins = new Set([erpOrigin, gisOrigin, new URL(issuer).origin]);
  const context = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
  context.setDefaultTimeout(20_000);
  await context.route('**/*', route => {
    if (allowedOrigins.has(new URL(route.request().url()).origin)) return route.continue();
    return route.abort();
  });
  await context.addInitScript(origin => {
    if (location.origin === origin) localStorage.setItem('ovg:chat-open', '0');
  }, gisOrigin);
  return context;
}

async function signInAtProvider(page, identity) {
  if (provider === 'rauthy') {
    await page.waitForLoadState('networkidle', { timeout: 15_000 });
    const email = page.locator('input[type="email"], input[name="email"]').first();
    const password = page.locator('input[type="password"]').first();
    await email.fill(identity.email);
    if (!(await password.isVisible())) await email.press('Enter');
    await password.fill(identity.password);
    await password.press('Enter');
    return;
  }
  await page.locator('#username').fill(identity.username);
  await page.locator('#password').fill(identity.password);
  await page.locator('#kc-login').click();
}

async function gisLogin(context, identity, returnTo, { issuer, providerKey }) {
  const page = await context.newPage();
  const loginPath = `/api/v1/auth/login/${providerKey}?${new URLSearchParams({ return_to: returnTo })}`;
  await page.goto(gisOrigin + loginPath, { waitUntil: 'domcontentloaded' });
  assert.equal(new URL(page.url()).origin, new URL(issuer).origin, 'GIS delegated login to the configured issuer');
  await signInAtProvider(page, identity);
  await expect(page).toHaveURL(gisOrigin + returnTo);
  const profile = await context.request.get(gisOrigin + '/api/v1/me');
  assert.equal(profile.status(), 200, 'GIS established its own authenticated session');
  assert.equal((await profile.json()).id, identity.userId);
  return page;
}

async function erpLogin(page, identity, { issuer, erpAudience, authorizeUrl, tokenUrl }, { fresh = false, permitted = true } = {}) {
  const banner = page.getByRole('banner');
  await banner.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Phiên xác thực (Bearer JWT)' });
  const authorization = page.waitForRequest(request => {
    const url = new URL(request.url());
    return request.method() === 'GET' && url.origin + url.pathname === authorizeUrl;
  });
  const exchange = Promise.all([
    page.waitForResponse(response => response.url() === tokenUrl && response.request().method() === 'POST', { timeout: 60_000 }),
    page.waitForResponse(response => response.url() === erpOrigin + '/api/auth/me', { timeout: 60_000 }),
  ]);
  // A failed login action can exit before the independent waits finish.
  void authorization.catch(() => {});
  void exchange.catch(() => {});
  await dialog.getByRole('button', { name: 'Đăng nhập bằng SSO (OIDC)', exact: true }).click();
  const authorizationQuery = new URL((await authorization).url()).searchParams;
  assert.equal(authorizationQuery.get('code_challenge_method'), 'S256');
  assert.equal(authorizationQuery.get('client_id'), 'openviet-erp');
  assert.equal(authorizationQuery.get('redirect_uri'), erpOrigin + '/');
  if (provider === 'rauthy') assert(authorizationQuery.get('scope').split(' ').includes('ovf_tenant'));
  if (fresh) {
    await page.waitForURL(url => url.origin + url.pathname === authorizeUrl, { waitUntil: 'load' });
    await signInAtProvider(page, identity);
  }
  const [tokenResponse, principalResponse] = await exchange;
  assert.equal(tokenResponse.status(), 200, 'The provider exchanged the PKCE code');
  const { access_token: accessToken, id_token: idToken } = await tokenResponse.json();
  assert(accessToken && idToken, 'OIDC returned distinct access and ID tokens');
  assert.equal(principalResponse.status(), permitted ? 200 : 403, 'ERP checked the access token against live JWKS and tenant roles');
  const principal = await principalResponse.json();
  const bearer = await principalResponse.request().headerValue('authorization');
  assert(bearer === 'Bearer ' + accessToken, 'ERP used the access token in its bearer header');
  const [encodedHeader, encodedClaims] = bearer.slice(7).split('.');
  const decode = part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  const header = decode(encodedHeader);
  const claims = decode(encodedClaims);
  assert.equal(header.alg, 'RS256');
  assert.equal(claims.typ, 'Bearer');
  assert.equal(claims.iss, issuer);
  assert([claims.aud].flat().includes(erpAudience));
  assert(![claims.aud].flat().includes('openvietgis'), 'The ERP access token is app scoped');
  if (provider === 'rauthy') assert.equal(claims.custom?.tenant_id, identity.tenant ?? undefined);
  await expect(page).toHaveURL(erpOrigin + '/');
  if (permitted) {
    assert.equal(principal.user_id, identity.subject);
    assert.equal(principal.tenant_id, identity.tenant);
    assert.deepEqual(principal.roles, [identity.erpRole]);
    await expect(banner.getByRole('button', { name: `${identity.subject} (${identity.erpRole})`, exact: true })).toBeVisible();
  } else {
    assert.equal(principal.error, 'identity_access_pending');
  }
  return { bearer, idToken };
}

async function erpRequest(context, method, path, expected, bearer, data) {
  const response = await context.request.fetch(erpOrigin + path, {
    method, data, headers: bearer ? { Authorization: bearer } : {}, maxRedirects: 0,
  });
  assert.equal(response.status(), expected, `${method} ${path}`);
  return expected === 204 ? null : response.json();
}

async function gisProject(context, path, expectedStatus) {
  const response = await context.request.get(gisOrigin + path, { maxRedirects: 0 });
  if (expectedStatus === 'denied') assert([403, 404].includes(response.status()), `Expected GIS denial, received ${response.status()}`);
  else assert.equal(response.status(), expectedStatus, `GIS ${path}`);
  return response;
}

async function attach(page, expectedConfirmation, approve) {
  const confirmation = page.waitForEvent('dialog').then(async dialog => {
    const info = { type: dialog.type(), message: dialog.message() };
    if (approve) await dialog.accept();
    else await dialog.dismiss();
    return info;
  });
  const [info] = await Promise.all([confirmation, page.getByRole('button', { name: 'Gắn tham chiếu', exact: true }).click()]);
  assert.deepEqual(info, { type: 'confirm', message: expectedConfirmation });
}

const scratch = await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), 'erp-gis-oidc-'));
let stage;
let gis;
let browser;
try {
  stage = await startErpOidcStage(scratch, gisSource, provider);
  gis = await startGisStage({
    gisSource, gisOrigin, issuer: stage.issuer, caFile: stage.caFile, gisClientSecret: stage.gisClientSecret,
    identities: [stage.owner, stage.outsider], organizationId, projectId, providerKey: stage.providerKey, projectName: projectLabel,
  });
  browser = await chromium.launch({ args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const ownerContext = await newContext(browser, stage);
  const foreignContext = await newContext(browser, stage);
  const passwordSubmissions = [];
  const browserWrites = [];
  ownerContext.on('request', request => {
    const url = new URL(request.url());
    const sendsPassword = provider === 'rauthy'
      ? request.postData()?.includes(stage.owner.password)
      : url.pathname.includes('/login-actions/authenticate');
    if (url.origin === new URL(stage.issuer).origin && sendsPassword && request.method() === 'POST') {
      passwordSubmissions.push(url.pathname);
    }
    if (url.origin === erpOrigin && url.pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(request.method())) {
      browserWrites.push({ method: request.method(), path: url.pathname });
    }
  });

  const ownerPage = await gisLogin(ownerContext, stage.owner, workspacePath, stage);
  await gisProject(ownerContext, projectApiPath, 200);
  const catalog = await (await gisProject(ownerContext, catalogPath, 200)).json();
  assert.equal(catalog.organization_id, organizationId);
  assert.equal(catalog.project_id, projectId);
  assert.equal(catalog.default_write_policy, 'deny');
  console.log('PASS: real GIS session established with OIDC; authorized project catalog loaded from PostGIS');
  await ownerPage.getByRole('button', { name: 'Kết nối phần mềm', exact: true }).click();
  const handoff = ownerPage.getByRole('link', { name: erpLinkName, exact: true });
  await expect(handoff).toHaveAttribute('href', landingUrl);
  const landing = ownerContext.waitForEvent('request', { predicate: request => request.url() === landingUrl });
  const [erpPage] = await Promise.all([ownerContext.waitForEvent('page'), handoff.click()]);
  const landingHeaders = await (await landing).allHeaders();
  assert(!landingHeaders.cookie && !landingHeaders.authorization && !landingHeaders.referer, 'The ERP handoff forwarded only public reference IDs');
  assert.equal(await erpPage.evaluate(() => window.opener === null), true);
  await expect(erpPage).toHaveURL(landingUrl);
  const gisPasswordSubmissions = passwordSubmissions.length;
  if (provider === 'keycloak') assert.equal(gisPasswordSubmissions, 1);
  assert.deepEqual(browserWrites, []);
  console.log('PASS: GIS opened ERP without a cookie, bearer token or referrer and did not write');

  const { bearer: ownerBearer, idToken } = await erpLogin(erpPage, stage.owner, stage);
  assert.equal(passwordSubmissions.length, gisPasswordSubmissions, 'ERP reused the genuine IdP login without resending GIS credentials');
  console.log('PASS: GIS and ERP established independent sessions from the same RS256 OIDC login');

  await erpRequest(ownerContext, 'POST', '/api/docs/erp_core/Employee', 201, ownerBearer, {
    data: { employee_code: 'OIDC-FIXTURE', full_name: 'Synthetic Survey Operator', employment_type: 'full_time', active: true },
  });
  const draft = await erpRequest(ownerContext, 'POST', claimsPath, 201, ownerBearer, {
    data: {
      requester: 'OIDC-FIXTURE', claim_date: '2026-12-11', category: 'travel', amount_vnd: '1000',
      items: [{ expense_type: 'travel', description: 'Synthetic GIS survey', qty: 1, amount_vnd: '1000' }],
      justification: 'Isolated GIS and ERP OIDC acceptance',
    },
  });
  assert.equal(draft.workflow_state, 'draft');
  const referencePath = `/api/erp/expense-claims/${draft.id}/gis-reference`;
  const readLink = () => erpRequest(ownerContext, 'GET', referencePath, 200, ownerBearer);
  await erpRequest(ownerContext, 'GET', referencePath, 401);
  const initialReference = await readLink();
  assert.equal(initialReference.linked, null);
  assert.equal(initialReference.can_attach, true, 'The owner can attach to the clean ERP draft');
  if (provider === 'rauthy') {
    const editorContext = await newContext(browser, stage);
    const editorPage = await editorContext.newPage();
    await editorPage.goto(erpOrigin + '/');
    const { bearer: editorBearer } = await erpLogin(editorPage, stage.sharedEditor, stage, { fresh: true });
    await erpRequest(ownerContext, 'GET', '/api/organizations', 200, ownerBearer);
    await erpRequest(editorContext, 'GET', '/api/organizations', 200, editorBearer);
    await erpRequest(ownerContext, 'PUT', '/api/permissions', 200, ownerBearer, {
      app: 'erp_core', doctype: 'ExpenseClaim', role: 'editor', allow_read: true, allow_create: true,
      allow_update: true, allow_submit: false, allow_cancel: false, owner_only: true,
    });
    await erpRequest(ownerContext, 'POST', `${claimsPath}/${draft.id}/shares`, 200, ownerBearer, {
      user_id: stage.sharedEditor.subject, enabled: true, expires_at: null, expected_revision: null,
    });
    await erpRequest(editorContext, 'GET', `${claimsPath}/${draft.id}`, 200, editorBearer);
    const shared = await erpRequest(editorContext, 'GET', referencePath, 200, editorBearer);
    assert.equal(shared.linked, null);
    assert.equal(shared.can_attach, false);
    assert.deepEqual(shared.project_options, []);
    await erpRequest(editorContext, 'PUT', referencePath, 403, editorBearer, {
      expected_expense_version: draft.version, reference: stage.mapped.reference,
    });
    await editorContext.close();
    console.log('PASS: an editor with a read share cannot attach to a draft owned by someone else');
  }
  await erpPage.getByRole('navigation', { name: 'Phân hệ và DocType' }).getByRole('button', { name: 'Chi khảo sát GIS', exact: true }).click();
  const claimPicker = erpPage.getByLabel(/Phiếu đề nghị thanh toán/);
  const projectPicker = erpPage.getByLabel(/Dự án GIS/);
  await expect(claimPicker).toHaveValue('');
  await expect(claimPicker).toBeEnabled({ timeout: 20_000 });
  const [browserReference] = await Promise.all([
    erpPage.waitForResponse(response => response.url() === erpOrigin + referencePath && response.request().method() === 'GET', { timeout: 25_000 }),
    claimPicker.selectOption(draft.id),
  ]);
  assert.equal(browserReference.status(), 200, 'The selected draft reference request succeeded in the ERP browser');
  const browserView = await browserReference.json();
  assert.equal(browserView.can_attach, true, 'The selected draft offers its authorized GIS mapping');
  assert.deepEqual(browserView.project_options, [stage.mapped]);
  await expect(projectPicker).toHaveValue(organizationId + '/' + projectId, { timeout: 20_000 });
  assert.deepEqual(browserWrites, []);

  const confirmation = `Gắn tham chiếu "${projectLabel}" cho phiếu đã chọn?`;
  await attach(erpPage, confirmation, false);
  assert.equal((await readLink()).linked, null);
  assert.deepEqual(browserWrites, []);
  // The confirmation dialog closes before the ERP write and panel update finish.
  const [savedReference] = await Promise.all([
    erpPage.waitForResponse(response =>
      response.url() === erpOrigin + referencePath && response.request().method() === 'PUT',
    { timeout: 25_000 }),
    attach(erpPage, confirmation, true),
  ]);
  assert.equal(savedReference.status(), 200, 'ERP accepted the confirmed GIS reference');
  assert.deepEqual(await savedReference.json(), { project: stage.mapped, open_url: workspaceUrl });
  const openGis = erpPage.getByRole('link', { name: `Mở dự án ${projectLabel} trong OpenVietGIS` });
  await expect(openGis).toHaveAttribute('href', workspaceUrl);
  assert.deepEqual((await readLink()).linked, { project: stage.mapped, open_url: workspaceUrl });
  assert.deepEqual(browserWrites, [{ method: 'PUT', path: referencePath }]);
  const unchanged = await erpRequest(ownerContext, 'GET', `${claimsPath}/${draft.id}`, 200, ownerBearer);
  assert.equal(unchanged.version, draft.version);
  assert.equal(unchanged.workflow_state, 'draft');
  console.log('PASS: mapped GIS reference survived ERP PKCE; cancel wrote nothing and confirm wrote exactly one ERP reference');

  const [back] = await Promise.all([ownerContext.waitForEvent('page'), openGis.click()]);
  await expect(back).toHaveURL(workspaceUrl);
  await back.waitForLoadState('domcontentloaded');
  const returnAccess = await back.evaluate(async path => {
    const [profile, project] = await Promise.all([fetch('/api/v1/me'), fetch(path)]);
    return { profile: profile.status, project: project.status, userId: profile.ok ? (await profile.json()).id : null };
  }, projectApiPath);
  assert.deepEqual(returnAccess, { profile: 200, project: 200, userId: stage.owner.userId });
  await expect(back.getByRole('button', { name: 'Kết nối phần mềm', exact: true })).toBeVisible({ timeout: 20_000 });
  console.log('PASS: the ERP return tab loaded the authorized GIS project and its own browser session');

  const outsideWorkspace = `/app/organizations/${gis.otherOrganization}/projects/${gis.otherProject}/map`;
  const outsiderPage = await gisLogin(foreignContext, stage.outsider, outsideWorkspace, stage);
  await gisProject(foreignContext, projectApiPath, 'denied');
  await gisProject(foreignContext, catalogPath, 'denied');
  const outsideErp = await foreignContext.newPage();
  await outsideErp.goto(landingUrl, { waitUntil: 'domcontentloaded' });
  const { bearer: outsideBearer } = await erpLogin(outsideErp, stage.outsider, stage);
  await erpRequest(foreignContext, 'GET', referencePath, 404, outsideBearer);
  assert.equal((await erpRequest(foreignContext, 'GET', claimsPath, 200, outsideBearer)).total, 0);
  await outsiderPage.goto(workspaceUrl, { waitUntil: 'domcontentloaded' });
  await expect(outsiderPage.getByRole('alert').filter({ hasText: 'Không thể tải quyền truy cập dự án hiện tại' })).toBeVisible();
  await expect(outsiderPage.getByRole('link', { name: erpLinkName, exact: true })).toHaveCount(0);
  console.log('PASS: an authenticated identity from the other tenant could not read the GIS project or ERP draft');

  if (provider === 'rauthy') {
    await erpRequest(ownerContext, 'GET', referencePath, 401, 'Bearer ' + idToken);
    for (const identity of [stage.unassigned, stage.unmappedRole]) {
      const denied = await newContext(browser, stage);
      const page = await denied.newPage();
      await page.goto(erpOrigin + '/');
      const { bearer } = await erpLogin(page, identity, stage, { fresh: true, permitted: false });
      await erpRequest(denied, 'GET', referencePath, 403, bearer);
      await erpRequest(denied, 'GET', '/api/accounting/accounts?company=OVF-VN', 403, bearer);
      await denied.close();
    }
    console.log('PASS: Rauthy ID token and access tokens missing an ERP tenant or ERP role were denied');
    const approvalContext = await newContext(browser, stage);
    const approvalPage = await approvalContext.newPage();
    await approvalPage.goto(erpOrigin + '/');
    const { bearer: approverBearer } = await erpLogin(approvalPage, stage.approver, stage, { fresh: true });
    await erpRequest(approvalContext, 'GET', '/api/accounting/accounts?company=QA', 403, approverBearer);
    await erpRequest(approvalContext, 'GET', '/api/accounting/accounts?company=OVF-VN', 200, approverBearer);
    assert.equal((await erpRequest(approvalContext, 'GET', referencePath, 200, approverBearer)).can_attach, false);
    await erpRequest(approvalContext, 'PUT', referencePath, 403, approverBearer, {
      expected_expense_version: draft.version, reference: stage.mapped.reference,
    });
    const workflow = `${claimsPath}/${draft.id}/workflow`;
    const pending = await erpRequest(ownerContext, 'POST', workflow, 200, ownerBearer, {
      expected_version: draft.version, action: 'request_approval',
    });
    assert.equal(pending.workflow_state, 'pending_approval');
    const approval = { expected_version: pending.version, action: 'approve' };
    await erpRequest(foreignContext, 'POST', workflow, 404, outsideBearer, approval);
    await erpRequest(ownerContext, 'POST', workflow, 403, ownerBearer, approval);
    const approved = await erpRequest(approvalContext, 'POST', workflow, 200, approverBearer, approval);
    assert.equal(approved.workflow_state, 'approved');
    assert.equal(approved.version, pending.version + 1);
    assert.deepEqual((await readLink()).linked, { project: stage.mapped, open_url: workspaceUrl });
    console.log('PASS: Rauthy ExpenseClaim creator and other tenant rejected; assigned same-tenant approver approved');

    // Register both genuine issuer/subject pairs before exercising directory revocation.
    await erpRequest(ownerContext, 'GET', '/api/organizations', 200, ownerBearer);
    await erpRequest(approvalContext, 'GET', '/api/organizations', 200, approverBearer);
    await erpRequest(ownerContext, 'DELETE', `/api/organization/members/${stage.approver.subject}`, 204, ownerBearer);
    await erpRequest(approvalContext, 'GET', '/api/auth/me', 403, approverBearer);
    await erpRequest(approvalContext, 'GET', referencePath, 403, approverBearer);
    await erpRequest(approvalContext, 'GET', '/api/accounting/accounts?company=OVF-VN', 403, approverBearer);
    await approvalContext.close();
    console.log('PASS: ERP directory revocation denied the same signed Rauthy token across document, GIS reference and accounting routes');
  }

  gis.revokeOwnerProjectAccess();
  const [revoked] = await Promise.all([ownerContext.waitForEvent('page'), openGis.click()]);
  await expect(revoked).toHaveURL(workspaceUrl);
  await expect(revoked.getByRole('alert').filter({ hasText: 'Không thể tải quyền truy cập dự án hiện tại' })).toBeVisible();
  await gisProject(ownerContext, projectApiPath, 'denied');
  await expect(revoked.getByRole('link', { name: erpLinkName, exact: true })).toHaveCount(0);
  const stillSignedIn = await ownerContext.request.get(gisOrigin + '/api/v1/me');
  assert.equal(stillSignedIn.status(), 200, 'The same session remains authenticated after project access changes');
  assert.equal((await stillSignedIn.json()).id, stage.owner.userId);
  assert.deepEqual((await readLink()).linked, { project: stage.mapped, open_url: workspaceUrl });
  console.log('PASS: withdrawing GIS membership blocked the same authenticated user on the ERP-to-GIS return trip');
} catch (error) {
  let diagnostic = error instanceof Error ? error.message : String(error);
  const identities = [stage?.owner, stage?.outsider, stage?.unassigned, stage?.unmappedRole, stage?.approver, stage?.sharedEditor];
  for (const secret of [...identities.map(identity => identity?.password), stage?.gisClientSecret].filter(Boolean)) {
    diagnostic = diagnostic.replaceAll(secret, '[redacted]');
  }
  diagnostic = diagnostic.replace(/([?&](?:code|session_code|state|session_state)=)[^&\s"']+/gi, '$1[redacted]');
  throw new Error(diagnostic);
} finally {
  try {
    await browser?.close();
    await gis?.stop();
  } finally {
    try { await stage?.stop(); } finally { await rm(scratch, { recursive: true, force: true }); }
  }
}
