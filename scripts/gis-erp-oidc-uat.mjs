import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startGisStage } from './support/gis-real-stage.mjs';
import {
  erpOrigin, gisOrigin, issuer, organizationId, projectApiPath, projectId, projectLabel,
  providerKey, startErpOidcStage, workspacePath,
} from './support/erp-gis-oidc-stage.mjs';

const gisSource = process.env.ERP_GIS_BROWSER_SOURCE;
assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Requires a disposable GitHub Actions runner');
assert(gisSource);
assert.equal(process.env.ERP_GIS_BROWSER_ORIGIN, erpOrigin, 'The GIS bundle must use this isolated ERP origin');
const { chromium, expect } = createRequire(join(gisSource, 'package.json'))('@playwright/test');
const authOrigin = new URL(issuer).origin;
const allowedOrigins = new Set([erpOrigin, gisOrigin, authOrigin]);
const claimsPath = '/api/docs/erp_core/ExpenseClaim';
const workspaceUrl = gisOrigin + workspacePath;
const landingUrl = erpOrigin + '/?' + new URLSearchParams({ ovg_org: organizationId, ovg_project: projectId });
const catalogPath = projectApiPath + '/integration-hub/catalog';
const erpLinkName = 'Mở chi khảo sát trong OpenViet ERP (tab mới)';

async function newContext(browser) {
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

async function gisLogin(context, identity, returnTo) {
  const page = await context.newPage();
  const loginPath = `/api/v1/auth/login/${providerKey}?${new URLSearchParams({ return_to: returnTo })}`;
  await page.goto(gisOrigin + loginPath, { waitUntil: 'domcontentloaded' });
  assert.equal(new URL(page.url()).origin, authOrigin, 'GIS delegated login to the configured issuer');
  await page.locator('#username').fill(identity.username);
  await page.locator('#password').fill(identity.password);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(gisOrigin + returnTo);
  const profile = await context.request.get(gisOrigin + '/api/v1/me');
  assert.equal(profile.status(), 200, 'GIS established its own authenticated session');
  assert.equal((await profile.json()).id, identity.userId);
  return page;
}

async function erpLogin(page, identity, expectedAudience) {
  const banner = page.getByRole('banner');
  await banner.getByRole('button', { name: 'Đăng nhập JWT', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Phiên xác thực (Bearer JWT)' });
  const authorization = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.origin === authOrigin && url.pathname.endsWith('/protocol/openid-connect/auth');
  });
  const verified = page.waitForResponse(response => response.url() === erpOrigin + '/api/auth/me');
  await dialog.getByRole('button', { name: 'Đăng nhập bằng SSO (OIDC)', exact: true }).click();
  const authorizationQuery = new URL((await authorization).url()).searchParams;
  assert.equal(authorizationQuery.get('code_challenge_method'), 'S256');
  assert.equal(authorizationQuery.get('client_id'), 'openviet-erp');
  assert.equal(authorizationQuery.get('redirect_uri'), erpOrigin + '/');
  const principalResponse = await verified;
  assert.equal(principalResponse.status(), 200, 'ERP verified Keycloak access token against live JWKS');
  const principal = await principalResponse.json();
  assert.deepEqual(principal, { user_id: identity.subject, tenant_id: identity.tenant, roles: ['admin'] });
  const bearer = await principalResponse.request().headerValue('authorization');
  assert(bearer?.startsWith('Bearer '), 'ERP used a bearer header');
  const [encodedHeader, encodedClaims] = bearer.slice(7).split('.');
  const decode = part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  const header = decode(encodedHeader);
  const claims = decode(encodedClaims);
  assert.equal(header.alg, 'RS256');
  assert.equal(claims.typ, 'Bearer');
  assert.equal(claims.iss, issuer);
  assert([claims.aud].flat().includes(expectedAudience));
  assert(![claims.aud].flat().includes('openvietgis'), 'The ERP access token is app scoped');
  await expect(page).toHaveURL(erpOrigin + '/');
  await expect(banner.getByRole('button', { name: `${identity.subject} (admin)`, exact: true })).toBeVisible();
  return bearer;
}

async function erpRequest(context, method, path, expected, bearer, data) {
  const response = await context.request.fetch(erpOrigin + path, {
    method, data, headers: bearer ? { Authorization: bearer } : {}, maxRedirects: 0,
  });
  assert.equal(response.status(), expected, `${method} ${path}`);
  return response.json();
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
  stage = await startErpOidcStage(scratch, gisSource);
  gis = await startGisStage({
    gisSource, gisOrigin, issuer, caFile: stage.caFile, gisClientSecret: stage.gisClientSecret,
    identities: [stage.owner, stage.outsider], organizationId, projectId, providerKey, projectName: projectLabel,
  });
  browser = await chromium.launch({ args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const ownerContext = await newContext(browser);
  const foreignContext = await newContext(browser);
  const passwordSubmissions = [];
  const browserWrites = [];
  ownerContext.on('request', request => {
    const url = new URL(request.url());
    if (url.origin === authOrigin && url.pathname.includes('/login-actions/authenticate') && request.method() === 'POST') {
      passwordSubmissions.push(url.pathname);
    }
    if (url.origin === erpOrigin && url.pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(request.method())) {
      browserWrites.push({ method: request.method(), path: url.pathname });
    }
  });

  const ownerPage = await gisLogin(ownerContext, stage.owner, workspacePath);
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
  assert.equal(passwordSubmissions.length, 1);
  assert.deepEqual(browserWrites, []);
  console.log('PASS: GIS opened ERP without a cookie, bearer token or referrer and did not write');

  const ownerBearer = await erpLogin(erpPage, stage.owner, stage.erpAudience);
  assert.equal(passwordSubmissions.length, 1, 'ERP reused the genuine IdP login without resending GIS credentials');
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
  assert.equal((await readLink()).linked, null);
  await erpPage.getByRole('navigation', { name: 'Phân hệ và DocType' }).getByRole('button', { name: /Chi khảo sát GIS/ }).click();
  const claimPicker = erpPage.getByLabel(/Phiếu đề nghị thanh toán/);
  const projectPicker = erpPage.getByLabel(/Dự án GIS/);
  await expect(claimPicker).toHaveValue('');
  await claimPicker.selectOption(draft.id);
  await expect(projectPicker).toHaveValue(organizationId + '/' + projectId);
  assert.deepEqual(browserWrites, []);

  const confirmation = `Gắn tham chiếu "${projectLabel}" cho phiếu đã chọn?`;
  await attach(erpPage, confirmation, false);
  assert.equal((await readLink()).linked, null);
  assert.deepEqual(browserWrites, []);
  await attach(erpPage, confirmation, true);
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
  await expect(back.getByRole('button', { name: 'Kết nối phần mềm', exact: true })).toBeVisible();
  await gisProject(ownerContext, projectApiPath, 200);

  const outsideWorkspace = `/app/organizations/${gis.otherOrganization}/projects/${gis.otherProject}/map`;
  const outsiderPage = await gisLogin(foreignContext, stage.outsider, outsideWorkspace);
  await gisProject(foreignContext, projectApiPath, 'denied');
  await gisProject(foreignContext, catalogPath, 'denied');
  const outsideErp = await foreignContext.newPage();
  await outsideErp.goto(landingUrl, { waitUntil: 'domcontentloaded' });
  const outsideBearer = await erpLogin(outsideErp, stage.outsider, stage.erpAudience);
  await erpRequest(foreignContext, 'GET', referencePath, 404, outsideBearer);
  assert.equal((await erpRequest(foreignContext, 'GET', claimsPath, 200, outsideBearer)).total, 0);
  await outsiderPage.goto(workspaceUrl, { waitUntil: 'domcontentloaded' });
  await expect(outsiderPage.getByRole('alert').filter({ hasText: 'Không thể tải quyền truy cập dự án hiện tại' })).toBeVisible();
  await expect(outsiderPage.getByRole('link', { name: erpLinkName, exact: true })).toHaveCount(0);
  console.log('PASS: an authenticated identity from the other tenant could not read the GIS project or ERP draft');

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
  for (const secret of [stage?.owner.password, stage?.outsider.password, stage?.gisClientSecret].filter(Boolean)) {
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
