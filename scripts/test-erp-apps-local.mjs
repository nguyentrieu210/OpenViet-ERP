// Launch a disposable authenticated ERP stack for the browser test. Requires built web and API.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { accessSync } from 'node:fs';
import { defaultApps, suiteApps } from './support/erp-suite-journey.mjs';

const flags = process.argv.slice(2);
assert(flags.every(flag => ['--office-only', '--suite', '--signing', '--image', '--multipage'].includes(flag)),
  'Unknown browser test option');
assert(!(flags.includes('--office-only') && flags.includes('--suite')), 'Select a single app configuration');
const signing = flags.includes('--signing');
assert(signing || !flags.some(flag => ['--image', '--multipage'].includes(flag)), 'Use --signing for PDF tests');
const api = process.env.OVF_ERP_BIN || 'target/debug/ovf-erp-server' + (process.platform === 'win32' ? '.exe' : '');
const dist = process.env.ERP_WEB_DIST || 'apps/web/dist';
accessSync(api);
accessSync(dist + '/index.html');
const base = 'http://127.0.0.1:5217';
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP,
  OVF_ENV: 'development', OVF_BIND_ADDR: '127.0.0.1:8217', OVF_DEV_MEMORY_STORE: '1',
  OVF_AUTH_SECRET: randomBytes(48).toString('hex'),
};
if (flags.includes('--office-only')) env.ERP_APPS = 'digital-office';
if (flags.includes('--suite')) env.ERP_APPS = suiteApps.join(',');
const token = execFileSync(process.execPath, ['scripts/mint-dev-jwt.mjs',
  '11111111-1111-4111-8111-111111111111', 'office-test', 'admin', '300'], { env, encoding: 'utf8' }).trim();
const options = { stdio: 'inherit', windowsHide: true };
const server = spawn(api, [], { ...options, env });
const web = spawn(process.execPath, ['scripts/serve-web-local.mjs', dist, '5217',
  'http://127.0.0.1:8217'], options);
try {
  for (let i = 0; i < 80; i++) {
    await delay(250);
    if (server.exitCode !== null || web.exitCode !== null) throw Error('Local ERP failed to start');
    const health = await fetch(base + '/api/health', { redirect: 'error', signal: AbortSignal.timeout(1500) }).catch(() => null);
    if (health?.ok) break;
    if (i === 79) throw Error('ERP did not become ready');
  }
  // Prevent a misconfigured suite run from silently exercising the default six apps.
  const expected = flags.includes('--office-only') ? ['people', 'digital-office'] : env.ERP_APPS?.split(',') ?? [...defaultApps];
  const installed = await fetch(base + '/api/erp/apps', { redirect: 'error', signal: AbortSignal.timeout(5000) });
  assert.equal(installed.status, 200);
  assert.deepEqual((await installed.json()).sort(), expected.sort());
  const reviewer = signing ? execFileSync(process.execPath, ['scripts/mint-dev-jwt.mjs',
    '11111111-1111-4111-8111-111111111111', 'office-reviewer', 'approver', '300'], { env, encoding: 'utf8' }).trim() : '';
  const test = spawn(process.execPath, [signing ? 'scripts/internal-signing-uat.mjs' : 'scripts/erp-apps-browser-uat.mjs',
    ...flags.filter(arg => ['--image', '--multipage'].includes(arg))], {
    ...options, env: { ...process.env, OVF_STAGING_URL: base, OVF_TENANT_A_TOKEN: token, ERP_TEST_REVIEWER: reviewer },
  });
  const [code] = await once(test, 'exit');
  process.exitCode = code ?? 1;
} finally {
  web.kill();
  server.kill();
}
