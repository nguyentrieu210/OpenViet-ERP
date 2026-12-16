import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { request as forwardHttp } from 'node:http';
import { createServer } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const {
  ERP_GIS_BROWSER_SOURCE: gisSource,
  ERP_GIS_BROWSER_ORIGIN: configuredOrigin,
  OVF_STAGING_URL: stageUrl,
  OVF_TENANT_A_TOKEN: admin,
  ERP_GIS_VIEWER_TOKEN: viewer,
  ERP_GIS_ORIGIN: reverseOrigin,
  ERP_GIS_PROJECTS: projects,
} = process.env;

assert.equal(process.env.GITHUB_ACTIONS, 'true', 'This fixture requires an isolated Actions runner');
assert(gisSource && configuredOrigin && stageUrl && admin && viewer && reverseOrigin && projects);
const stage = new URL(stageUrl);
const erp = new URL(configuredOrigin);
assert(stage.origin === stageUrl && stage.protocol === 'http:' && stage.hostname === '127.0.0.1' && stage.port);
assert(erp.origin === configuredOrigin && erp.protocol === 'https:' && erp.hostname === '127.0.0.1' && erp.port);

const mapped = JSON.parse(projects)[0].project;
const { organization_id: organization, project_id: project } = mapped.reference;
const workspacePath = `/app/organizations/${organization}/projects/${project}/map`;
const projectApiPath = `/api/v1/organizations/${organization}/projects/${project}`;
const claimsPath = '/api/docs/erp_core/ExpenseClaim';
const expectedLanding = erp.origin + '/?' + new URLSearchParams({ ovg_org: organization, ovg_project: project });

async function erpRequest(method, path, token, expectedStatus, body) {
  const response = await fetch(stage.origin + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, expectedStatus, `${method} ${path}`);
  return response.json();
}

// This forwards browser traffic only to the loopback Caddy container started by
// test-accounting-staging.sh. The test certificate is confined to this runner.
async function serveErpHttps(directory) {
  const key = join(directory, 'key.pem');
  const cert = join(directory, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj',
    '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert],
  { stdio: 'ignore', timeout: 15_000 });
  const server = createServer({ key: await readFile(key), cert: await readFile(cert) }, (incoming, outgoing) => {
    const request = forwardHttp({
      hostname: stage.hostname, port: stage.port, method: incoming.method, path: incoming.url,
      headers: { ...incoming.headers, host: stage.host },
    }, response => {
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    });
    request.on('error', () => outgoing.destroy());
    outgoing.on('close', () => request.destroy());
    incoming.pipe(request);
  });
  await once(server.listen(Number(erp.port), erp.hostname), 'listening');
  return server;
}

function installGisFixture(context, gisOrigin, state) {
  const account = { id: 'synthetic-gis-viewer', display_name: 'GIS Browser Fixture', status: 'active' };
  const scope = { organization_id: organization, project_id: project };
  const workspace = { id: project, organization_id: organization, name: mapped.label, status: 'active' };
  const fixture = new Map([
    ['/api/v1/me', account],
    ['/api/v1/me/organizations', [{ id: organization, name: 'Synthetic Survey Team', role: 'viewer', status: 'active' }]],
    ['/api/v1/auth/providers', []],
    ['/api/v1/auth/csrf', { token: 'synthetic-csrf' }],
    [`/api/v1/organizations/${organization}/projects`, [workspace]],
    [projectApiPath, workspace],
    [projectApiPath + '/access/mine', { restricted: false, rules: [] }],
    [projectApiPath + '/effective-permissions', { permissions: ['project.read'] }],
    [projectApiPath + '/map', { configuration_revision: 1, configuration: { layers: [], basemap: 'grid', default_viewpoint: null } }],
  ]);
  return context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === erp.origin) return route.continue();
    if (url.origin !== gisOrigin) return route.abort();
    if (!url.pathname.startsWith('/api/v1/')) return route.continue();
    if (request.method() !== 'GET') return route.fulfill({ status: 405, json: { detail: 'Read-only fixture' } });
    if (url.pathname === projectApiPath + '/integration-hub/catalog') {
      if (!state.allowCatalog) return route.fulfill({ status: 403, json: { detail: 'Synthetic GIS project denial' } });
      return route.fulfill({ json: { ...scope, schema_version: 1, mode: 'catalog_read_only', default_write_policy: 'deny', scoped_access: false, adapters: [] } });
    }
    if (url.pathname.endsWith('/avatar')) return route.fulfill({ json: { data_url: null } });
    return route.fulfill({ json: fixture.get(url.pathname) ?? { items: [], next_after_id: null } });
  });
}

const loadGisDependency = createRequire(join(gisSource, 'package.json'));
const { chromium, expect } = loadGisDependency('@playwright/test');
const gisApp = join(gisSource, 'apps', 'frontend');
const { preview } = await import(pathToFileURL(join(gisApp, 'node_modules/vite/dist/node/index.js')).href);
const temp = await mkdtemp(join(tmpdir(), 'erp-gis-browser-'));
let gisServer;
let erpServer;
let browser;
try {
  erpServer = await serveErpHttps(temp);
  gisServer = await preview({ root: gisApp, preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
  const gisAddress = gisServer.httpServer.address();
  assert(gisAddress && gisAddress.address === '127.0.0.1');
  const gisOrigin = `http://127.0.0.1:${gisAddress.port}`;
  const gisWorkspace = gisOrigin + workspacePath;

  const draft = await erpRequest('POST', claimsPath, admin, 201, {
    data: {
      requester: 'GIS-FIXTURE', claim_date: '2026-12-11', category: 'travel', amount_vnd: '2000',
      items: [{ expense_type: 'travel', description: 'Synthetic browser survey expense', qty: 1, amount_vnd: '2000' }],
      justification: 'Isolated GIS to ERP browser UAT',
    },
  });
  assert.equal(draft.workflow_state, 'draft');
  const linkPath = `/api/erp/expense-claims/${draft.id}/gis-reference`;
  const readLink = () => erpRequest('GET', linkPath, admin, 200);
  assert.equal((await readLink()).linked, null);

  browser = await chromium.launch({ args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
  context.setDefaultTimeout(15_000);
  const gisState = { allowCatalog: false };
  await installGisFixture(context, gisOrigin, gisState);
  const writes = [];
  context.on('request', request => {
    const url = new URL(request.url());
    if (url.origin === erp.origin && url.pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(request.method())) {
      writes.push({ path: url.pathname, method: request.method() });
    }
  });

  const gisPage = await context.newPage();
  await gisPage.addInitScript(() => localStorage.setItem('ovg:chat-open', '0'));
  await gisPage.goto(gisWorkspace, { waitUntil: 'domcontentloaded' });
  const connections = gisPage.getByRole('button', { name: 'Kết nối phần mềm', exact: true });
  const link = gisPage.getByRole('link', { name: 'Mở chi khảo sát trong OpenViet ERP (tab mới)', exact: true });
  await connections.click();
  await expect(gisPage.getByText('Không thể đọc danh mục. Hãy kiểm tra quyền xem dự án.')).toBeVisible();
  await expect(link).toHaveCount(0);
  gisState.allowCatalog = true;
  await gisPage.reload({ waitUntil: 'domcontentloaded' });
  await connections.click();
  await expect(link).toHaveAttribute('href', expectedLanding);
  const [erpPage] = await Promise.all([context.waitForEvent('page'), link.click()]);
  await expect(erpPage).toHaveURL(expectedLanding);
  await expect(gisPage).toHaveURL(gisWorkspace);
  assert.equal(await erpPage.evaluate(() => window.opener === null), true);
  assert.equal((await readLink()).linked, null);

  const erpBanner = erpPage.getByRole('banner');
  await erpBanner.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  const sessionDialog = erpPage.getByRole('dialog', { name: 'Phiên xác thực (Bearer JWT)' });
  await sessionDialog.getByLabel('Bearer JWT Token', { exact: true }).fill(admin);
  await sessionDialog.getByRole('button', { name: 'Xác minh & Áp dụng', exact: true }).click();
  await expect(sessionDialog.getByText('staging-admin', { exact: true })).toBeVisible();
  await sessionDialog.getByRole('button', { name: 'Đóng (Esc)', exact: true }).click();
  await expect(erpBanner.getByRole('button', { name: 'staging-admin (admin)', exact: true })).toBeVisible();
  const modules = erpPage.getByRole('navigation', { name: 'Phân hệ và DocType' });
  const accounting = modules.getByRole('button', { name: 'Kế toán & Sổ cái', exact: true });
  const gisExpense = modules.getByRole('button', { name: 'Chi khảo sát GIS', exact: true });
  await accounting.click();
  await modules.getByRole('button', { name: 'Bút toán nhật ký', exact: true }).click();
  await expect(erpPage).toHaveTitle(/^Bút toán nhật ký /);
  await expect(modules.getByRole("button", { name: "Đối chiếu kho và sổ cái", exact: true })).toHaveCount(0);
  const memo = erpPage.getByPlaceholder('Diễn giải bút toán...');
  const newJournal = erpPage.getByRole('button',{name:'+ Tạo mới',exact:true});
  await newJournal.click();
  await memo.fill('Đối chiếu chi phí khảo sát');
  await memo.press('Escape');
  await gisExpense.click();
  await expect(erpPage.locator('.erp-expense:visible')).toBeVisible();
  await expect(memo).toBeHidden();
  await accounting.click();
  await newJournal.click();
  await expect(memo).toHaveValue('Đối chiếu chi phí khảo sát');
  await memo.press('Escape');
  await gisExpense.click();
  await expect(erpPage.getByRole('banner')).toHaveCount(1);
  const claimPicker = erpPage.getByLabel(/Phiếu đề nghị thanh toán/);
  const projectPicker = erpPage.getByLabel(/Dự án GIS/);
  await expect(claimPicker).toHaveValue('');
  await claimPicker.selectOption(draft.id);
  await expect(projectPicker).toHaveValue(organization + '/' + project);
  assert.equal((await readLink()).linked, null);
  assert.deepEqual(writes, []);

  const submit = erpPage.getByRole('button', { name: 'Gắn tham chiếu', exact: true });
  async function confirmAttachment(approve) {
    const dialogReady = erpPage.waitForEvent('dialog').then(async dialog => {
      const description = { type: dialog.type(), message: dialog.message() };
      if (approve) await dialog.accept();
      else await dialog.dismiss();
      return description;
    });
    const [dialog] = await Promise.all([dialogReady, submit.click()]);
    assert.deepEqual(dialog, { type: 'confirm', message: `Gắn tham chiếu "${mapped.label}" cho phiếu đã chọn?` });
  }

  await confirmAttachment(false);
  assert.equal((await readLink()).linked, null);
  assert.deepEqual(writes, []);
  await confirmAttachment(true);
  const reverseUrl = reverseOrigin + workspacePath;
  await expect(erpPage.getByRole('link', { name: `Mở dự án ${mapped.label} trong OpenVietGIS` })).toHaveAttribute('href', reverseUrl);
  const saved = await erpRequest('GET', linkPath, viewer, 200);
  assert.deepEqual(saved.linked, { project: mapped, open_url: reverseUrl });
  const current = await erpRequest('GET', claimsPath + '/' + draft.id, admin, 200);
  assert.equal(current.version, draft.version);
  assert.equal(current.workflow_state, 'draft');
  assert.deepEqual(writes, [{ path: linkPath, method: 'PUT' }]);
  console.log('PASS: compiled GIS handoff, ERP staging selection/cancel/confirm, PostgreSQL persistence');
  // Exercise the real ERP file route with an unsaved child row and no provider key.
  await modules.getByRole('button', { name: 'Đề nghị thanh toán', exact: true }).first().click();
  const button = name => erpPage.getByRole('button', { name, exact: true });
  await button('+ Tạo mới').first().click();
  await button('+ Thêm dòng').click();
  await erpPage.locator('.child-table input[name=description]').first().fill('Chi phí khảo sát');
  await button('Trợ lý bảng').click();
  const assistant = erpPage.getByRole('region', { name: 'Trợ lý bảng' });
  const command = assistant.getByLabel('Lệnh trên vùng chọn');
  await command.fill('tạo file Excel');
  await command.press('Enter');
  await expect(assistant.getByRole('list', { name: 'Nội dung vùng chọn' })).toContainText('Chi phí khảo sát');
  await assistant.getByRole('button', { name: 'Hủy', exact: true }).click();
  assert.deepEqual(writes, [{ path: linkPath, method: 'PUT' }]);
  await command.press('Enter');
  const [result] = await Promise.all([
    erpPage.waitForResponse(r => new URL(r.url()).pathname === '/api/ai/artifacts' && r.request().method() === 'POST'),
    button('Tạo Excel').click(),
  ]);
  assert.equal(result.status(), 200);
  const [download] = await Promise.all([
    erpPage.waitForEvent('download'),
    assistant.getByRole('link', { name: 'Tải xuống' }).click(),
  ]);
  assert.equal(download.suggestedFilename(), 'openviet.xlsx');
  const workbook = await readFile(await download.path());
  assert.equal(workbook.subarray(0, 2).toString(), 'PK');
  await button('Đóng tệp').click();
  await expect(assistant.getByRole('link', { name: 'Tải xuống' })).toHaveCount(0);
  assert.deepEqual(writes, [{ path: linkPath, method: 'PUT' }, { path: '/api/ai/artifacts', method: 'POST' }]);
  console.log('PASS: cancelled export sent nothing, confirmed XLSX downloaded without saving the draft');
} finally {
  await browser?.close();
  for (const server of [gisServer?.httpServer, erpServer]) {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections?.();
      await closed;
    }
  }
  await rm(temp, { recursive: true, force: true });
}
