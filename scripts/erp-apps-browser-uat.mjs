#!/usr/bin/env node
// Run against a local ERP web build with its real /api proxy. No browser request mocks.
// Set OVF_STAGING_URL and provide @playwright/test locally or via NODE_PATH.
// OVF_TENANT_A_TOKEN enables draft and lifecycle checks on the ephemeral memory backend.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const { chromium, expect } = createRequire(import.meta.url)('@playwright/test');
const { OVF_TENANT_A_TOKEN: token, ERP_BROWSER_CHANNEL: channel } = process.env;
const url = new URL(process.env.OVF_STAGING_URL ?? 'http://127.0.0.1:4173');
assert(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && url.href === url.origin + '/',
  'Use a loopback ERP web origin with /api proxied to a disposable local server');
const health = await (await fetch(url.origin + '/api/health', { redirect: 'error' })).json();
assert.equal(health.status, 'ok');
if (token) {
  assert.equal(health.storage_backend, 'memory', 'Browser writes require OVF_DEV_MEMORY_STORE=1');
  assert.equal(health.documents_enabled, true);
}

const browser = await chromium.launch({ channel });
async function run() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  if (token) {
    await page.addInitScript(({ origin, token }) => {
      if (location.origin === origin) sessionStorage.setItem('ovf:session:token', token);
    }, { origin: url.origin, token });
  }
  const nav = page.locator('#workbench-nav');
  const surface = page.locator('.ovf-surface:visible');
  const apps = nav.locator('.ovf-business-list');
  const launcher = page.getByRole('navigation', { name: 'Ứng dụng ERP' });
  async function capture(name) {
    const directory = process.env.ERP_SCREENSHOT_DIR;
    if (!directory) return;
    await mkdir(directory, { recursive: true });
    await page.screenshot({ path: join(directory, name + '.png'), animations: 'disabled' });
  }
  const button = (container, name) => container.getByRole('button', { name, exact: true });
  const responseFor = (method, path) => page.waitForResponse(response =>
    response.request().method() === method && new URL(response.url()).pathname === path);
  async function expectApp(id) {
    await expect(page).toHaveURL(url => url.searchParams.get('app') === id);
    await expect(surface).toHaveAttribute('data-workspace', 'business:' + id);
    await expect(page.locator('.ovf-workbench')).toHaveCount(1);
    await expect(surface.locator('.dv-tab:visible')).toHaveCount(0);
    await expect(nav.locator('.wb-sidebar-heading')).toContainText('Quản trị doanh nghiệp');
  }
  async function openApp(id, title) {
    await button(apps, title).click();
    await expectApp(id);
  }
  async function checkDocument(label, path, open) {
    const [list] = await Promise.all([token && responseFor('GET', '/api/docs/' + path), open()]);
    if (token) assert.equal(list.status(), 200, 'List ' + path);
    await expect(surface.getByRole('heading', { name: label, exact: true })).toBeVisible();
  }

  const [catalog, session] = await Promise.all([
    responseFor('GET', '/api/doctypes'),
    token && responseFor('GET', '/api/auth/me'),
    page.goto(url.origin),
  ]);
  assert.equal(catalog.status(), 200);
  if (token) assert.equal(session.status(), 200);
  const enabled = await (await fetch(url.origin + '/api/erp/apps', { redirect: 'error' })).json();
  if (enabled.length === 2) {
    assert.deepEqual(enabled, ['people', 'digital-office']);
    await expect(launcher.getByRole('link')).toHaveCount(2);
    await expect(button(apps, 'Kế toán & Sổ cái')).toHaveCount(0);
    await page.goto(url.origin + '/?app=accounting');
    await expect(launcher).toBeVisible();
    await expect(surface).toHaveAttribute('data-workspace', 'default');
    await launcher.getByRole('link', { name: 'Văn phòng số' }).click();
    await expectApp('digital-office');
    await expect(surface.getByRole('heading', { name: 'Văn bản đến', exact: true })).toBeVisible();
    assert.deepEqual(errors, []);
    console.log('PASS digital office installation with only its people dependency.');
    return;
  }
  if (enabled.length === 13) {
    await expect(launcher.getByRole('link')).toHaveCount(13);
    await capture('ERP-suite');
    for (const [id, title, label] of [
      ['payroll', 'Tiền lương', 'Phiếu lương'], ['inventory', 'Kho', 'Tồn kho'],
      ['crm', 'Khách hàng', 'Khách hàng'], ['purchasing', 'Mua hàng', 'Nhà cung cấp'],
      ['sales', 'Bán hàng', 'Báo giá'], ['manufacturing', 'Sản xuất', 'Định mức nguyên liệu'],
      ['assets', 'Tài sản cố định', 'Thẻ tài sản'],
    ]) {
      await launcher.getByRole('link', { name: title, exact: true }).click();
      await expectApp(id);
      if (id === 'inventory') {
        await expect(surface.getByText('Tổng hợp từ 0 phiếu', { exact: false })).toBeVisible();
      } else {
        await expect(surface.getByRole('heading', { name: label, exact: true })).toBeVisible();
      }
      await page.goBack();
      await expect(launcher).toBeVisible();
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => launcher.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
    await capture('ERP-suite-mobile');
    assert.deepEqual(errors, []);
    console.log('PASS 13 ERP workspaces, seven new modules, stock balances and mobile launcher.');
    return;
  }
  await expect(launcher.getByRole('link')).toHaveCount(6);
  await expect(page.locator('.wb-status-main')).toContainText('6 ứng dụng');
  if (token) await expect(page.locator('.erp-signin')).toHaveCount(0);
  await expect(page.locator('.wb-launch img')).toHaveAttribute('src', await page.locator('link[rel="icon"]').getAttribute('href'));
  await capture('OpenViet-ERP');
  await button(page, 'Dạng danh sách').click();
  await expect(launcher).toHaveAttribute('data-list', 'true');
  await expect(launcher.getByRole('link')).toHaveCount(6);
  await button(page, 'Cài đặt giao diện').click();
  await page.getByRole('radio', { name: 'Tối', exact: true }).check();
  await page.keyboard.press('Escape');
  await expect(page.locator('.ovf-workbench')).toHaveAttribute('data-theme', 'dark');
  await capture('ERP-dark');
  await button(page, 'Cài đặt giao diện').click();
  await page.getByRole('radio', { name: 'Sáng', exact: true }).check();
  await page.keyboard.press('Escape');
  await button(page, 'Dạng lưới').click();
  await expect(launcher).toHaveAttribute('data-list', 'false');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => launcher.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await capture('ERP-mobile');
  await page.getByLabel('Tìm ứng dụng', { exact: true }).fill('van phong so');
  await expect(launcher.getByRole('link')).toHaveCount(1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await checkDocument('Văn bản đến', 'digital_office/IncomingDocument', () =>
    launcher.getByRole('link', { name: 'Văn phòng số', exact: true }).click());
  await expectApp('digital-office');
  await page.goBack();
  await expect(launcher).toBeVisible();
  assert.equal(new URL(page.url()).searchParams.has('app'), false);
  await page.goForward();
  await expectApp('digital-office');
  await page.reload();
  await expectApp('digital-office');
  await expect(surface.getByRole('heading', { name: 'Văn bản đến', exact: true })).toBeVisible();
  if (token) await expect(button(surface, '+ Tạo mới')).toBeVisible();

  await openApp('accounting', 'Kế toán & Sổ cái');
  await button(nav, 'Bút toán nhật ký').click();
  const memo = surface.getByPlaceholder('Diễn giải bút toán...');
  if (token) {
    await button(surface, '+ Tạo mới').click();
    await memo.fill('Đối chiếu công tác phí');
    await memo.press('Escape');
  }
  await checkDocument('Nhân viên', 'erp_core/Employee', () => openApp('people', 'Nhân sự'));
  await checkDocument('Nhật ký chấm công', 'hrm/AttendanceLog', () => openApp('attendance', 'Chấm công và nghỉ phép'));
  await checkDocument('Đề nghị thanh toán', 'erp_core/ExpenseClaim', () => openApp('expenses', 'Đề nghị thanh toán'));
  await openApp('gis-expenses', 'Chi khảo sát GIS');
  await expect(surface.locator('.erp-expense')).toBeVisible();

  await button(nav, 'Bản đồ chi phí').click();
  await expect(surface.getByRole('heading', { name: 'Bản đồ chi phí khảo sát' })).toBeVisible();
  await button(nav, 'Liên kết dự án').click();
  await button(nav, 'Bản đồ chi phí').click();
  await expect(button(nav, 'Bản đồ chi phí')).toHaveAttribute('aria-current', 'page');
  await expect(surface.locator('.dv-tab:visible')).toHaveCount(0);

  const incoming = '/api/docs/digital_office/IncomingDocument';
  await openApp('digital-office', 'Văn phòng số');
  for (const [name, label] of [['OutgoingDocument', 'Văn bản đi'], ['OfficeTask', 'Công việc'], ['MeetingMinute', 'Biên bản họp']]) {
    await checkDocument(label, 'digital_office/' + name, () => button(nav, label).click());
  }
  await button(nav, 'Văn bản đến').click();
  await expect(button(nav, 'Văn bản đến')).toHaveAttribute('aria-current', 'page');
  if (token) {
    await button(surface, '+ Tạo mới').click();
    let form = page.locator('.doc-create-form:visible');
    await expect(form).toBeVisible();
    const field = name => form.locator('[name="' + name + '"]');
    await field('document_no').fill('12/CV-' + randomUUID().slice(0, 8));
    await field('subject').fill('Giấy mời họp');
    await field('sender').fill('Đơn vị thử nghiệm');
    await field('received_date').fill('2026-12-12');
    await field('received_date').blur();
    await capture('Van-phong-so');
    const [create] = await Promise.all([responseFor('POST', incoming), button(form, 'Lưu bản nháp').click()]);
    assert.equal(create.status(), 201);
    const draft = await create.json();
    assert.equal(draft.status, 'draft');
    const path = incoming + '/' + draft.id;
    await expect(form).toBeHidden();
    const list = surface.locator('.document-panel[data-section=list]');
    await list.getByText(draft.data.document_no, {exact:true}).first().click();
    form = surface.locator('.document-panel[data-detail]');
    await expect(form).toBeVisible();
    await expect(list).toBeVisible();
    await expect.poll(async()=> (await form.boundingBox())?.x > (await list.boundingBox())?.x).toBe(true);
    await capture('Chi-tiet-van-ban');
    await field('subject').fill('Giấy mời họp điều hành');
    const [update] = await Promise.all([responseFor('PATCH', path), button(form, 'Lưu').click()]);
    assert.equal(update.status(), 200);
    assert.equal((await update.json()).version, draft.version + 1);
    const [submit] = await Promise.all([responseFor('POST', path + '/submit'), button(surface, 'Submit chứng từ').click()]);
    assert.equal(submit.status(), 200);
    const read = await page.request.get(url.origin + path, { headers: { Authorization: 'Bearer ' + token }, maxRedirects: 0 });
    assert.equal(read.status(), 200);
    const saved = await read.json();
    assert.equal(saved.status, 'submitted');
    assert.equal(saved.data.subject, 'Giấy mời họp điều hành');
    await expect(field('subject')).not.toBeEditable();
  }
  await openApp('accounting', 'Kế toán & Sổ cái');
  await expect(button(nav, 'Bút toán nhật ký')).toHaveAttribute('aria-current', 'page');
  if (token) {
    await button(surface, '+ Tạo mới').click();
    await expect(memo).toHaveValue('Đối chiếu công tác phí');
    await memo.press('Escape');
  }
  await openApp('digital-office', 'Văn phòng số');
  await expect(button(nav, 'Văn bản đến')).toHaveAttribute('aria-current', 'page');
  assert.deepEqual(errors, []);
  console.log('PASS six ERP workspaces, launcher, history, reload, four digital office documents and retained panels.',
    token ? 'PASS incoming draft, update, submit and read-back.' : 'Metadata only. Set OVF_TENANT_A_TOKEN to test writes.');
}
try {
  await run();
} finally {
  await browser.close();
}
