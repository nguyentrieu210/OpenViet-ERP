import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const GIS_SOURCE_SHA = '17d6aabd10a149debe6948a1534159360f0047e7';
const API = 'http://127.0.0.1:44176';
const BROWSER_ALIAS = 'https://gis.openviet.test';
const OWNER_DATABASE = 'postgresql://openvietgis:openvietgis@127.0.0.1:54330/openvietgis_test';
const RUNTIME_DATABASE = 'postgresql://openvietgis_runtime:openvietgis-runtime-dev@127.0.0.1:54330/openvietgis_test';
const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const nodeExec = promisify(execFile);
const fixtureSql = fileURLToPath(new URL('./gis-real-stage.sql', import.meta.url));

function requireLoopbackHttps(value) {
  const url = new URL(value);
  assert(url.protocol === 'https:' && ['localhost', '127.0.0.1', '127.0.0.2'].includes(url.hostname), 'HTTPS loopback URL required');
  assert(!url.username && !url.password && !url.search && !url.hash, 'Clean origin or issuer URL required');
  return url;
}

function startupInputs({ gisSource, gisOrigin, issuer, caFile, gisClientSecret, identities, organizationId, projectId, providerKey, projectName }) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Use a disposable GitHub Actions runner');
  assert.equal(process.platform, 'linux', 'GIS staging runtime is pinned to Linux');
  assert(isAbsolute(gisSource) && isAbsolute(caFile), 'GIS source and CA paths must be absolute');
  if (gisOrigin !== BROWSER_ALIAS) {
    assert.equal(requireLoopbackHttps(gisOrigin).origin, gisOrigin, 'GIS origin must not have a path');
  }
  requireLoopbackHttps(issuer);
  assert(/^[a-z][a-z0-9_-]{1,31}$/.test(providerKey), 'Invalid local provider configuration key');
  assert(typeof gisClientSecret === 'string' && gisClientSecret.length >= 20, 'Confidential OIDC client required');
  assert(Array.isArray(identities) && identities.length === 2, 'Seed one authorized user and one valid outsider');
  const owner = identities.find(identity => identity.role === 'owner');
  const outsider = identities.find(identity => identity !== owner);
  assert(owner && outsider && owner.subject !== outsider.subject && owner.userId !== outsider.userId, 'Distinct seeded users required');
  for (const id of [owner.userId, outsider.userId, organizationId, projectId]) assert(UUID.test(id), 'Fixture IDs must be UUIDs');
  for (const { subject } of identities) assert(typeof subject === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(subject), 'Invalid fixture OIDC subject');
  assert(typeof projectName === 'string' && projectName.trim() && projectName.length <= 120, 'Synthetic project name required');
  return { owner, outsider };
}

async function ready(child, processState) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (processState.error) throw processState.error;
    assert(child.exitCode === null && child.signalCode === null, 'GIS API exited before readiness');
    try {
      const response = await fetch(API + '/api/v1/health/ready', { signal: AbortSignal.timeout(2_000), redirect: 'error' });
      if (response.status === 200) {
        const health = await response.json();
        if (health.database === 'ready') return;
      }
    } catch { /* Pending API or database startup. */ }
    await delay(600);
  }
  throw new Error('GIS PostGIS readiness timed out');
}

async function stopApi(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const graceful = once(child, 'exit', { signal: AbortSignal.timeout(4_000) });
  child.kill('SIGTERM');
  try { await graceful; } catch {
    if (child.exitCode === null && child.signalCode === null) {
      const forced = once(child, 'exit', { signal: AbortSignal.timeout(4_000) });
      child.kill('SIGKILL');
      await forced;
    }
  }
}

/** Start the real GIS API and disposable PostGIS for the browser acceptance harness. */
export async function startGisStage({ gisSource, gisOrigin, issuer, caFile, gisClientSecret, identities,
  organizationId, projectId, providerKey = 'rauthy', projectName = 'Survey pilot' }) {
  const { owner, outsider } = startupInputs({ gisSource, gisOrigin, issuer, caFile, gisClientSecret, identities,
    organizationId, projectId, providerKey, projectName });
  if (gisOrigin === BROWSER_ALIAS) {
    const { address } = await lookup('gis.openviet.test', { family: 4 });
    assert.equal(address, '127.0.0.2', 'The GIS browser alias must resolve to the isolated fixture');
  }
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, OPENVIETGIS_ENVIRONMENT: 'test' };
  const run = (command, args, options = {}) => nodeExec(command, args, {
    cwd: gisSource, env, timeout: 125_000, maxBuffer: 1024 * 1024, ...options,
  });
  const { stdout: revision } = await run('git', ['rev-parse', 'HEAD']);
  assert.equal(revision.trim(), GIS_SOURCE_SHA, 'The UAT must use the exact reviewed GIS source');
  const { stdout: dirty } = await run('git', ['status', '--porcelain', '--untracked-files=no']);
  assert.equal(dirty.trim(), '', 'Tracked GIS source must match the reviewed commit');

  // Docker and libpq destinations are fixed separately from all caller settings.
  const prefix = ['compose', '-p', 'ovg-erp-uat-' + randomBytes(6).toString('hex'), '-f', 'infra/dev/compose.yaml'];
  const docker = (...args) => run('docker', [...prefix, ...args]);
  const sql = (statement, bindings) => execFileSync('docker', [
    ...prefix, 'exec', '-T', 'postgres-test', 'psql', '-X', '-v', 'ON_ERROR_STOP=1',
    '-U', 'openvietgis', '-d', 'openvietgis_test',
    ...Object.entries(bindings).flatMap(([name, value]) => ['-v', `${name}=${value}`]),
  ], { cwd: gisSource, env, input: statement, encoding: 'utf8', timeout: 20_000 });

  const scratch = await mkdtemp(join(tmpdir(), 'ovg-erp-uat-'));
  await chmod(scratch, 0o700);
  let child;
  let cleanup;
  function stop() {
    return cleanup ??= (async () => {
      try { await stopApi(child); } finally {
        try { await docker('down', '--volumes', '--timeout', '5'); }
        finally { await rm(scratch, { recursive: true, force: true }); }
      }
    })();
  }
  const ownerMembership = randomUUID();
  const otherOrganization = randomUUID();
  const otherProject = randomUUID();
  try {
    await docker('up', '--detach', '--wait', '--wait-timeout', '100', 'postgres-test');
    const migrate = resolve(gisSource, 'target/debug/ovg-migrate');
    const migrateEnv = { ...env, OPENVIETGIS_MIGRATION_DATABASE_URL: OWNER_DATABASE };
    await run(migrate, ['upgrade', '--target', 'head', '--apply'], { env: migrateEnv });
    await run(migrate, ['modules', 'upgrade', '--apply'], { env: migrateEnv });
    sql(await readFile(fixtureSql, 'utf8'), {
      issuer, owner_id: owner.userId, outsider_id: outsider.userId, retained_owner_id: randomUUID(),
      owner_link: randomUUID(), outsider_link: randomUUID(), owner_subject: owner.subject,
      outsider_subject: outsider.subject, organization_id: organizationId, project_id: projectId,
      project_name: projectName, other_organization_id: otherOrganization, other_project_id: otherProject,
      owner_membership: ownerMembership, outsider_membership: randomUUID(), retained_owner_membership: randomUUID(),
    });

    const artifacts = join(scratch, 'artifacts');
    await mkdir(artifacts, { mode: 0o700 });
    const runtimeEnv = {
      ...env,
      OPENVIETGIS_BIND_ADDR: '127.0.0.1:44176',
      OPENVIETGIS_DATABASE_URL: RUNTIME_DATABASE,
      OPENVIETGIS_ARTIFACT_STORE_DIR: artifacts,
      OPENVIETGIS_API_PUBLIC_BASE_URL: gisOrigin,
      OPENVIETGIS_WEB_BASE_URL: gisOrigin,
      OPENVIETGIS_SESSION_COOKIE_SECURE: 'true',
      OPENVIETGIS_APPLICATION_SESSION_SECRET: randomBytes(32).toString('hex'),
      OPENVIETGIS_CSRF_SECRET: randomBytes(32).toString('hex'),
      OPENVIETGIS_OIDC_PROVIDERS: JSON.stringify({ [providerKey]: {
        issuer, display_name: 'Staging identity', client_id: 'openvietgis', client_secret: gisClientSecret,
        development_loopback_ca_file: caFile, require_existing_link: true,
      } }),
    };
    child = spawn(resolve(gisSource, 'target/debug/openvietgis-api-rust'), [], {
      cwd: gisSource, env: runtimeEnv, stdio: ['ignore', 'inherit', 'inherit'],
    });
    const processState = {};
    child.on('error', error => { processState.error = error; });
    await ready(child, processState);
    console.log('PASS: exact GIS API and separately migrated PostGIS are ready for OIDC staging');

    return {
      apiOrigin: API, providerKey, otherOrganization, otherProject, stop,
      revokeOwnerProjectAccess() {
        const result = sql(`UPDATE org.organization_memberships
          SET status='revoked', revoked_at=now() WHERE id=:'membership' AND status='active' RETURNING id;`,
        { membership: ownerMembership });
        assert(result.includes(ownerMembership), 'Expected one synthetic membership to be revoked');
      },
    };
  } catch (error) {
    try { await stop(); } catch { /* Keep the original startup diagnostic. */ }
    throw error;
  }
}
