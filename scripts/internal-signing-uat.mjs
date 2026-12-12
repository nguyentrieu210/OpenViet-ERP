// Only for the disposable two-user stack started by test-erp-apps-local.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const { chromium, expect } = createRequire(import.meta.url)('@playwright/test');
const { OVF_STAGING_URL: base, OVF_TENANT_A_TOKEN: author, ERP_TEST_REVIEWER: reviewer } = process.env;
assert.equal(base, 'http://127.0.0.1:5217');
assert.equal((await (await fetch(base + '/api/health')).json()).storage_backend, 'memory');
const root = '/api/docs/digital_office/OutgoingDocument';
async function post(path, body, token) {
  const res = await fetch(base + path, { method: 'POST', redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert(res.ok, path + ' ' + res.status);
  return res.json();
}
let doc = await post(root, { data: { document_no: '12/CV-VP', subject: 'Lịch họp điều hành tháng 12',
  recipient: 'Các phòng ban', issue_date: '2026-12-12', content: 'Kính mời trưởng các phòng ban dự họp lúc 8 giờ ngày 15 tháng 12 tại phòng họp chính.' } }, author);
const flow = root + '/' + doc.id + '/workflow';
doc = await post(flow, { action: 'request_approval', expected_version: doc.version }, author);
doc = await post(flow, { action: 'approve', expected_version: doc.version }, reviewer);
const browser = await chromium.launch({ channel: process.env.ERP_BROWSER_CHANNEL });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', r => { if (r.status() >= 400 && /digital-office|print\.pdf/.test(r.url())) console.error(r.status(),r.url()); });
  await page.addInitScript(({base, reviewer}) => {
    if (window.top === window && location.origin === base) sessionStorage.setItem('ovf:session:token', reviewer);
  }, { base, reviewer });
  page.setDefaultTimeout(20000);
  const button = name => page.getByRole('button', {name,exact:true});
  async function open() {
    await page.goto(base + '/?app=digital-office');
    await button('Văn bản đi').click();
    await button('Mở').first().click();
  }
  await open();
  await button('Ký nội bộ').click();
  const dialog = page.getByRole('dialog', {name:'Chữ ký nội bộ'});
  await expect(dialog.getByTitle('Bản PDF văn bản đi')).toBeVisible({timeout:22000});
  await button('Xác nhận ký nội bộ').click();
  await expect(dialog.getByRole('heading', {name:'Đã ký nội bộ'})).toBeVisible();
  const download = async (locator) => {
    const [download] = await Promise.all([page.waitForEvent('download'), locator.click()]);
    return download.path();
  };
  const pdfPath = await download(dialog.getByRole('link', {name:'Tải PDF đã ký'}));
  const receiptPath = await download(button('Tải chữ ký rời'));
  const pdf = await readFile(pdfPath);
  const receipt = JSON.parse(await readFile(receiptPath));
  const source = await fetch(base + '/api/erp/digital-office/outgoing/' + doc.id + '/versions/' +
    doc.version + '/signing-source', { headers: { Authorization: 'Bearer ' + author }, redirect: 'error' });
  assert.equal(source.status, 200);
  const trusted = (await source.json()).proof.public_key;
  const check = (file, key) => spawnSync(process.execPath,
    ['scripts/verify-internal-signature.mjs', file, receiptPath, key], { windowsHide: true, encoding: 'utf8' });
  const verified = check(pdfPath, trusted);
  assert.equal(verified.status, 0);
  assert.equal(JSON.parse(verified.stdout).document, doc.id);
  assert.equal(check(pdfPath, '00'.repeat(32)).status, 1);
  assert.equal(check(receiptPath, trusted).status, 1);
  const { proof, payload } = receipt;
  const key = createPublicKey({key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(proof.public_key,'hex').toString('base64url') }, format:'jwk'});
  const signature = Buffer.from(proof.signature,'hex');
  assert(verify(null, Buffer.from(payload), key, signature));
  assert(!verify(null, Buffer.from(payload + ' '), key, signature));
  assert.equal(createHash('sha256').update(pdf).digest('hex'), proof.pdf_sha256);
  assert.deepEqual(JSON.parse(payload), ['OpenViet.Office.v1',doc.tenant_id,doc.id,doc.version,'office-reviewer',
    proof.signed_at, receipt.snapshot, proof.pdf_sha256]);
  const compare = dialog.locator('input[type=file]');
  await compare.setInputFiles({name:'signed.pdf',mimeType:'application/pdf',buffer:pdf});
  await expect(dialog.getByText('Tệp khớp với bản ký nội bộ.')).toBeVisible();
  if (process.env.ERP_SCREENSHOT_DIR) {
    await mkdir(process.env.ERP_SCREENSHOT_DIR, {recursive:true});
    await page.screenshot({path:join(process.env.ERP_SCREENSHOT_DIR,'Ky-noi-bo.png')});
  }
  await compare.setInputFiles({name:'modified.pdf',mimeType:'application/pdf',buffer:Buffer.concat([pdf,Buffer.from('x')])});
  await expect(dialog.getByText('Tệp không khớp với bản ký nội bộ.')).toBeVisible();
  await button('Đóng').click();
  await open();
  await expect(button('Đã ký nội bộ')).toBeVisible();
  assert.deepEqual(errors, []);
  console.log('PASS approval, internal signing, independent Ed25519 verification, PDF hash, tamper detection and reload');
} finally { await browser.close(); }
