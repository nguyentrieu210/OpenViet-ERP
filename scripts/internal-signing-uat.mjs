// Only for the disposable two-user stack started by test-erp-apps-local.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFile, mkdir, copyFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const { chromium, expect } = createRequire(import.meta.url)('@playwright/test');
const { OVF_STAGING_URL: base, OVF_TENANT_A_TOKEN: author, ERP_TEST_REVIEWER: reviewer } = process.env;
assert.equal(base, 'http://127.0.0.1:5217');
assert.equal((await (await fetch(base + '/api/health')).json()).storage_backend, 'memory');
const root = '/api/docs/digital_office/OutgoingDocument';
const longDocument = process.argv.includes('--multipage');
async function post(path, body, token) {
  const res = await fetch(base + path, { method: 'POST', redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert(res.ok, path + ' ' + res.status);
  return res.json();
}
let doc = await post(root, { data: { document_no: '12/CV-VP', subject: 'Lịch họp điều hành tháng 12',
  recipient: 'Các phòng ban', issue_date: '2026-12-12', content: longDocument
    ? Array.from({length:112}, (_,i) => 'Nội dung kiểm thử phân trang ' + (i + 1)).join('\n')
    : 'Kính mời trưởng các phòng ban dự họp lúc 8 giờ ngày 15 tháng 12 tại phòng họp chính.' } }, author);
const flow = root + '/' + doc.id + '/workflow';
doc = await post(flow, { action: 'request_approval', expected_version: doc.version }, author);
doc = await post(flow, { action: 'approve', expected_version: doc.version }, reviewer);
const browser = await chromium.launch({ channel: process.env.ERP_BROWSER_CHANNEL });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  page.on('response', r => { if (r.status() >= 400 && /digital-office|print\.pdf/.test(r.url())) console.error(r.status(),r.url()); });
  await page.addInitScript(({base, reviewer}) => {
    if (window.top === window && location.origin === base) sessionStorage.setItem('ovf:session:token', reviewer);
  }, { base, reviewer });
  page.setDefaultTimeout(20000);
  const button = name => page.getByRole('button', {name,exact:true});
  async function open() {
    await page.goto(base + '/?app=digital-office');
    await button('Văn bản đi').click();
    await page.locator('.document-panel[data-section=list]:visible').getByText('12/CV-VP',{exact:true}).first().click();
    await expect(page.locator('.document-panel[data-detail]:visible')).toHaveCount(1);
  }
  await open();
  await button('Ký nội bộ').click();
  const dialog = page.getByRole('dialog', {name:'Chữ ký nội bộ'});
  await expect(dialog.getByTitle('Bản PDF văn bản đi')).toBeVisible({timeout:22000});
  const confirm = button('Xác nhận ký nội bộ');
  await expect(confirm).toBeDisabled();
  const canvas = dialog.getByLabel('Khung ký tay');
  if (longDocument) {
    await page.setViewportSize({width:390,height:844});
    await canvas.scrollIntoViewIfNeeded();
    await expect.poll(() => canvas.evaluate(c => c.clientWidth)).toBeLessThan(390);
    assert(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth));
  }
  async function stroke(points) {
    await canvas.scrollIntoViewIfNeeded();
    const {x,y,width,height} = await canvas.boundingBox();
    for (const [i,[a,b]] of points.entries()) {
      await page.mouse.move(x + a * width / 540, y + b * height / 180, {steps:i ? 4 : 1});
      if (!i) await page.mouse.down();
    }
    await page.mouse.up();
  }
  // Synthetic test ink. Exercise drawing, undo and image import separately.
  const loop = [[72,111],[108,68],[151,38],[163,42],[144,96],[111,138],[111,106],[165,71],
    [219,30],[206,69],[169,119],[175,106],[227,76],[218,110],[256,79],[247,110],[310,77],
    [286,105],[303,108],[367,78],[402,73]];
  await stroke(loop);
  await expect(confirm).toBeEnabled();
  await button('Hoàn tác').click();
  await expect(confirm).toBeDisabled();
  await stroke(loop);
  await stroke([[83,149],[176,130],[234,122],[405,104],[460,92]]);
  const png = await canvas.evaluate(c => c.toDataURL().split(',')[1]);
  await button('Xóa ký lại').click();
  await expect(confirm).toBeDisabled();
  const upload = dialog.getByLabel('Ảnh chữ ký tay');
  await upload.setInputFiles({name:'ink.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
  await expect(confirm).toBeEnabled();
  if (!process.argv.includes('--image')) {
    await button('Xóa ký lại').click();
    await stroke(loop);
    await stroke([[83,149],[176,130],[234,122],[405,104],[460,92]]);
  }
  await button('Lưu chữ ký của tôi').click();
  await expect(button('Mẫu đã lưu')).toBeVisible();
  if (!longDocument) {
    await button('Đóng').click();
    await open();
    await button('Ký nội bộ').click();
    await expect(button('Mẫu đã lưu')).toBeVisible();
  } else {
    await expect(dialog.getByLabel('Trang ký')).toHaveValue('3');
    await dialog.getByLabel('Trang ký').selectOption('2');
  }
  await expect(confirm).toBeEnabled();
  const mark = dialog.getByLabel('Di chuyển chữ ký');
  await mark.scrollIntoViewIfNeeded();
  const drag = async (locator,dx,dy) => {
    const { x,y,width,height } = await locator.boundingBox();
    await page.mouse.move(x + width / 2,y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + dx,y + height / 2 + dy,{steps:10});
    await page.mouse.up();
  };
  const before = await mark.boundingBox();
  await drag(mark,-52,-64);
  await expect.poll(async () => (await mark.boundingBox()).x).toBeLessThan(before.x - 35);
  await drag(dialog.getByTitle('Kéo để đổi kích thước'),18,5);
  await expect.poll(async () => (await mark.boundingBox()).width).toBeGreaterThan(before.width + 10);
  const rect = await mark.boundingBox(), paper = await dialog.getByTitle('Bản PDF văn bản đi').boundingBox();
  console.log('PLACEMENT', JSON.stringify({ x:(rect.x-paper.x)/paper.width, y:(rect.y-paper.y)/paper.height,
    width:rect.width/paper.width, page:await dialog.getByLabel('Trang ký').inputValue() }));
  if (process.env.ERP_SCREENSHOT_DIR) {
    await mkdir(process.env.ERP_SCREENSHOT_DIR, {recursive:true});
    await expect(confirm).toBeEnabled();
    await page.screenshot({animations:'disabled',path:join(process.env.ERP_SCREENSHOT_DIR,longDocument ? 'Ky-tay-mobile.png' : process.argv.includes('--image') ? 'Anh-chu-ky.png' : 'Ky-tay.png')});
  }
  await confirm.click();
  await expect(dialog.getByRole('heading', {name:'Đã ký nội bộ'})).toBeVisible();
  const download = async (locator) => {
    const [download] = await Promise.all([page.waitForEvent('download'), locator.click()]);
    return download.path();
  };
  const pdfPath = await download(dialog.getByRole('link', {name:'Tải PDF đã ký'}));
  const receiptPath = await download(button('Tải chữ ký rời'));
  const pdf = await readFile(pdfPath);
  assert(pdf.includes(Buffer.from('/OfficeInk')));
  if (process.env.ERP_SCREENSHOT_DIR) {
    await copyFile(pdfPath, join(process.env.ERP_SCREENSHOT_DIR, longDocument ? 'Mau-ky-nhieu-trang.pdf' : process.argv.includes('--image') ? 'Mau-ky-anh.pdf' : 'Mau-ky-tay.pdf'));
  }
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
  if (process.env.ERP_SCREENSHOT_DIR && !longDocument) {
    await mkdir(process.env.ERP_SCREENSHOT_DIR, {recursive:true});
    await page.screenshot({path:join(process.env.ERP_SCREENSHOT_DIR,'Ky-noi-bo.png')});
  }
  await compare.setInputFiles({name:'modified.pdf',mimeType:'application/pdf',buffer:Buffer.concat([pdf,Buffer.from('x')])});
  await expect(dialog.getByText('Tệp không khớp với bản ký nội bộ.')).toBeVisible();
  await button('Đóng').click();
  if (longDocument) await page.setViewportSize({width:1440,height:960});
  await open();
  await expect(button('Đã ký nội bộ')).toBeVisible();
  await button('Chữ ký của tôi').click();
  await expect(button('Xóa mẫu')).toBeVisible();
  if (process.env.ERP_SCREENSHOT_DIR) await page.screenshot({path:join(process.env.ERP_SCREENSHOT_DIR,'Mau-ca-nhan.png')});
  await button('Xóa mẫu').click();
  await button('Xác nhận').click();
  await expect(page.getByText('Đã xóa mẫu chữ ký.')).toBeVisible();
  assert.deepEqual(errors, []);
  console.log('PASS approval, handwriting, undo, image import, signed PDF, verification, tamper detection and reload');
} finally { await browser.close(); }
