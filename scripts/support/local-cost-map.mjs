import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

const { chromium, expect } = createRequire(import.meta.url)('@playwright/test');

export async function inspectCostMap({ webOrigin, tokens, amountVnd, label, link, claimId, workbench }) {
  const browser = await chromium.launch({ channel: process.env.ERP_BROWSER_CHANNEL });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(20_000);
    const gis = 'http://127.0.0.1:19741';
    const target = gis + new URL(link).pathname;
    const allowed = new Set([webOrigin]);
    if (workbench) {
      assert.equal(new URL(link).origin, 'https://gis.openviet.test');
      allowed.add(gis);
      allowed.add('http://127.0.0.1:19743');
    }
    await page.context().route('**/*', route => {
      const req = route.request();
      if (workbench && req.isNavigationRequest() && req.url() === link)
        return route.fulfill({ status: 302, headers: { location: target } });
      return allowed.has(new URL(req.url()).origin) ? route.continue() : route.abort();
    });
    await page.addInitScript(({ origin, token }) => {
      if (location.origin === origin) sessionStorage.setItem('ovf:session:token', token);
    }, { origin: webOrigin, token: tokens.admin.token });
    const nav = page.locator('#workbench-nav');
    const button = name => nav.getByRole('button', { name, exact: true });
    await page.goto(webOrigin + '/?app=gis-expenses');
    await button('Bản đồ chi phí').click();
    const costs = page.locator('.survey-costs:visible');
    await expect(costs.getByTestId('survey-actual')).toBeVisible({ timeout: 20_000 });
    assert.equal((await costs.getByTestId('survey-actual').innerText()).replace(/[^0-9]/g, ''), amountVnd);
    await costs.getByRole('button', { name: label, exact: true }).click();
    await expect(costs.getByRole('link', { name: /Mở dự án trên GIS/ })).toHaveAttribute('href', link);
    if (workbench) {
      const [map] = await Promise.all([
        page.context().waitForEvent('page', { timeout: 15000 }),
        costs.getByRole('link', { name: /Mở dự án trên GIS/ }).click(),
      ]);
      map.setDefaultTimeout(15000);
      try {
        await map.getByRole('link', {name:'Đăng nhập với OpenViet ID'}).click();
        await expect(map.getByTestId('gis-map-canvas')).toBeVisible({ timeout: 15000 });
        await expect(map).toHaveURL(target);
        await expect(map.getByLabel('Dự án', {exact: true})).toHaveValue(target.split('/').at(-2));
        await expect(map.locator('.gis-layer').first()).toBeVisible();
        assert.equal(await map.evaluate(() => sessionStorage.getItem('ovf:session:token')), null);
        console.log('PASS opened ERP link in GIS Workbench, independent login, exact project and layers');
      } finally { await map.close(); }
    }
    await expect(costs.locator('.sc-row').filter({ hasText: claimId })).toContainText('Đã ghi sổ');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => costs.evaluate(el => el.scrollWidth <= el.clientWidth + 2)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 960 });
    await button('Kế toán & Sổ cái').click();
    await button('Bảng cân đối phát sinh').click();
    await expect(page.getByText('Cân đối (Nợ = Có)', { exact: true })).toBeVisible();
    const total = page.getByRole('row', { name: /Tổng VND/ });
    await expect(total.locator('td')).toHaveText([amountVnd, amountVnd, '0']);
    const [csv] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Xuất CSV', exact: true }).click(),
    ]);
    assert.equal(csv.suggestedFilename(), 'trial-balance-OVF-VN.csv');
    const contents = await readFile(await csv.path(), 'utf8');
    assert(contents.split(/\r?\n/).some(line => line.startsWith('TOTAL,') && line.includes('VND') && line.includes(amountVnd)));
    await button('Sổ cái tài khoản').click();
    await page.getByRole('combobox', { name: 'Tài khoản', exact: true }).selectOption('642');
    await expect(page.getByRole('row', { name: /Số dư cuối kỳ/ }).locator('td')).toHaveText(amountVnd);
    await expect(page.getByRole('row', { name: /2026-12-11/ })).toHaveCount(1);
    assert.deepEqual(errors, []);
    console.log('PASS Chromium rendered the settled claim, mobile cost map, GIS deep link, trial balance, CSV and GL');
  } finally {
    await browser.close();
  }
}
