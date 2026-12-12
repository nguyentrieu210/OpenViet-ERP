// Launch a disposable authenticated ERP stack for the browser test. Requires built web and API.
import { randomBytes } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { accessSync } from 'node:fs';

const api = 'target/debug/ovf-erp-server' + (process.platform === 'win32' ? '.exe' : '');
accessSync(api);
accessSync('apps/web/dist/index.html');
const base = 'http://127.0.0.1:5217';
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP,
  OVF_ENV: 'development', OVF_BIND_ADDR: '127.0.0.1:8217', OVF_DEV_MEMORY_STORE: '1',
  OVF_AUTH_SECRET: randomBytes(48).toString('hex'),
};
if (process.argv.includes('--office-only')) env.ERP_APPS = 'digital-office';
if (process.argv.includes('--suite')) env.ERP_APPS = 'accounting,people,attendance,expenses,gis-expenses,digital-office,payroll,inventory,crm,purchasing,sales,manufacturing,assets';
const token = execFileSync(process.execPath, ['scripts/mint-dev-jwt.mjs',
  '11111111-1111-4111-8111-111111111111', 'office-test', 'admin', '300'], { env, encoding: 'utf8' }).trim();
const options = { stdio: 'inherit', windowsHide: true };
const server = spawn(api, [], { ...options, env });
const web = spawn(process.execPath, ['scripts/serve-web-local.mjs', 'apps/web/dist', '5217',
  'http://127.0.0.1:8217'], options);
try {
  for (let i = 0; i < 80; i++) {
    await delay(250);
    if (server.exitCode !== null || web.exitCode !== null) throw Error('Local ERP failed to start');
    const health = await fetch(base + '/api/health', { redirect: 'error', signal: AbortSignal.timeout(1500) }).catch(() => null);
    if (health?.ok) break;
    if (i === 79) throw Error('ERP did not become ready');
  }
  const signing = process.argv.includes('--signing');
  const reviewer = signing ? execFileSync(process.execPath, ['scripts/mint-dev-jwt.mjs',
    '11111111-1111-4111-8111-111111111111', 'office-reviewer', 'approver', '300'], { env, encoding: 'utf8' }).trim() : '';
  const test = spawn(process.execPath, [signing ? 'scripts/internal-signing-uat.mjs' : 'scripts/erp-apps-browser-uat.mjs',
    ...process.argv.slice(2).filter(arg => signing && ['--image', '--multipage'].includes(arg))], {
    ...options, env: { ...process.env, OVF_STAGING_URL: base, OVF_TENANT_A_TOKEN: token, ERP_TEST_REVIEWER: reviewer },
  });
  const [code] = await once(test, 'exit');
  process.exitCode = code ?? 1;
} finally {
  web.kill();
  server.kill();
}
