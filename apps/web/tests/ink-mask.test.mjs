import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { extractMask } from '../src/business/digital-office/inkMask.ts';
import { sourceHash } from '../src/business/digital-office/ink.generated.js';

test('ink wasm matches the server source', () => {
  const hash = createHash('sha256');
  for (const path of ['crates/erp-server/src/office_signing/ink.rs', 'scripts/ink-wasm.rs']) {
    hash.update(readFileSync(new URL('../../../' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n'));
  }
  assert.equal(sourceHash, hash.digest('hex'), 'Run node scripts/build-ink.mjs');
});

test('imported image matches the reference for all 65536 light and alpha pairs', () => {
  const rgba = new Uint8ClampedArray(540 * 180 * 4);
  const expected = Buffer.alloc(540 * 180);
  for (let i = 0; i < 65536; i++) {
    const light = i >> 8, alpha = i & 255;
    rgba.set([255, light, 255, alpha], i * 4);
    expected[i] = Math.round(alpha * Math.min(1, Math.max(0, (230 - light) / 185)));
  }
  assert.equal(extractMask(rgba, true), expected.toString('base64'));
  for (let i = 0; i < expected.length; i++) {
    assert.equal(rgba[i * 4 + 3], expected[i]);
  }
  assert.deepEqual([...rgba.slice(0, 3)], [23, 65, 155]);
});

test('pen input stays unchanged and rejects insufficient or excess ink', () => {
  const frame = new Uint8ClampedArray(540 * 180 * 4);
  for (const n of [89, 90, 48600, 48601]) {
    frame.fill(64, 0, n * 4);
    const original = frame.slice();
    assert.equal(Boolean(extractMask(frame, false)), n === 90 || n === 48600);
    assert.deepEqual(frame, original);
  }
  assert.throws(() => extractMask(frame.slice(1), true));
});
