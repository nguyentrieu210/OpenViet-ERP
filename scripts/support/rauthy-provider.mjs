import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const image = 'ghcr.io/sebadob/rauthy:0.38.0@sha256:decf4815b13a253221000ad640e80ed2ccdecae6168e1a4a33666f37d0b9f2e5';
export const rauthyIssuer = 'https://localhost:18443/auth/v1/';
export const rauthyProviderKey = 'rauthy';
export const rauthyScope = 'ovf_tenant';

export async function startRauthyProvider({ directory, gisOrigin, erpOrigin, gisClientSecret, identities, frameworkOrigin }) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Requires a disposable GitHub Actions runner');
  assert(/^[a-zA-Z0-9]{64}$/.test(gisClientSecret), 'Rauthy requires a 64-character confidential client secret');
  const bootstrap = join(directory, 'rauthy-bootstrap');
  const tls = join(directory, 'rauthy-tls');
  await Promise.all([mkdir(bootstrap), mkdir(tls)]);
  await writeFile(join(tls, 'tls.crt'), (await readFile(join(directory, 'tls.crt'), 'utf8')) + (await readFile(join(directory, 'ca.crt'), 'utf8')));
  await writeFile(join(tls, 'tls.key'), await readFile(join(directory, 'tls.key')));
  // The container uses UID 10001. The individual fixtures stay inside the private scratch directory.
  await chmod(join(tls, 'tls.key'), 0o644);
  const browserScopes = ['openid', 'email', 'profile'];
  const commonClient = {
    enabled: true,
    flows_enabled: ['authorization_code'],
    access_token_alg: 'RS256',
    id_token_alg: 'RS256',
    auth_code_lifetime: 60,
    access_token_lifetime: 600,
    challenges: ['S256'],
    force_mfa: false,
  };
  const writeJson = (name, content) => writeFile(join(bootstrap, `${name}.json`), JSON.stringify(content));
  await Promise.all([
    writeJson('clients', [
      ...(frameworkOrigin ? [{
        ...commonClient,
        id: 'openviet-framework',
        name: 'OpenViet Framework staging',
        secret: null,
        redirect_uris: [frameworkOrigin + '/auth/callback'],
        allowed_origins: [frameworkOrigin],
        scopes: [...browserScopes, rauthyScope],
        default_scopes: [...browserScopes, rauthyScope],
      }] : []),
      {
        ...commonClient,
        id: 'openvietgis',
        name: 'OpenViet GIS staging',
        secret: { Plain: gisClientSecret },
        redirect_uris: [`${gisOrigin}/api/v1/auth/callback/${rauthyProviderKey}`],
        scopes: browserScopes,
        default_scopes: browserScopes,
      },
      {
        ...commonClient,
        id: 'openviet-erp',
        name: 'OpenViet ERP staging',
        secret: null,
        redirect_uris: [erpOrigin + '/'],
        allowed_origins: [erpOrigin],
        scopes: [...browserScopes, rauthyScope],
        default_scopes: [...browserScopes, rauthyScope],
      },
    ]),
    writeJson('roles', [{ name: 'approver' }, { name: 'editor' }]),
    writeJson('user_attributes', [{ name: 'tenant_id', user_editable: false }]),
    writeJson('scopes', [{ name: rauthyScope, attr_include_access: ['tenant_id'] }]),
    writeJson('users', identities.map(identity => ({
      id: identity.subject,
      email: identity.email,
      given_name: identity.username,
      password: { Plain: identity.password },
      roles: [identity.erpRole],
      enabled: true,
      email_verified: true,
      attributes: identity.tenant ? [{ key: 'tenant_id', value: identity.tenant }] : [],
    }))),
  ]);
  const config = join(directory, 'rauthy.toml');
  await writeFile(config, `[cluster]
node_id = 1
nodes = ["1 localhost:8100 localhost:8200"]
[server]
scheme = 'https'
port_https = 8443
pub_url = 'localhost:18443'
proxy_mode = false
[tls]
cert_path = 'tls/tls.crt'
key_path = 'tls/tls.key'
[bootstrap]
bootstrap_dir = 'bootstrap'
[webauthn]
rp_id = 'localhost'
rp_origin = 'https://localhost:18443'
rp_name = 'OpenViet UAT'
[mfa]
admin_force_mfa = true
[user_registration]
enable = false
`);

  const name = `erp-gis-rauthy-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`;
  const env = {
    ...process.env,
    ENC_KEYS: `fixture1/${randomBytes(32).toString('base64')}`,
    ENC_KEY_ACTIVE: 'fixture1',
    HQL_SECRET_RAFT: randomBytes(32).toString('hex'),
    HQL_SECRET_API: randomBytes(32).toString('hex'),
    BOOTSTRAP_ADMIN_PASSWORD_PLAIN: `Aa1!${randomBytes(24).toString('hex')}`,
  };
  const docker = (...args) => execFileSync('docker', args, { env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 180_000 });
  const stop = () => {
    docker('rm', '--force', '--volumes', name);
  };
  const diagnose = () => {
    const status = docker('inspect', '--format', '{{.State.Status}} exit={{.State.ExitCode}}', name).toString().trim();
    console.error(`Rauthy container status: ${status}`);
    const result = spawnSync('docker', ['logs', '--tail', '35', name], { encoding: 'utf8', timeout: 5000 });
    const secrets = [gisClientSecret, ...identities.map(identity => identity.password), env.ENC_KEYS,
      env.HQL_SECRET_RAFT, env.HQL_SECRET_API, env.BOOTSTRAP_ADMIN_PASSWORD_PLAIN];
    for (const line of (result.stdout + result.stderr).split('\n').filter(line => /\b(?:ERROR|WARN)\b/.test(line))) {
      console.error(secrets.reduce((message, secret) => message.replaceAll(secret, '[redacted]'), line));
    }
  };
  try {
    docker('run', '--detach', '--name', name, '--user', '10001:10001',
      '--security-opt', 'no-new-privileges:true', '--cap-drop', 'ALL', '--publish', '127.0.0.1:18443:8443',
      ...['ENC_KEYS', 'ENC_KEY_ACTIVE', 'HQL_SECRET_RAFT', 'HQL_SECRET_API', 'BOOTSTRAP_ADMIN_PASSWORD_PLAIN'].flatMap(key => ['--env', key]),
      '--volume', `${config}:/app/config.toml:ro`, '--volume', `${bootstrap}:/app/bootstrap:ro`,
      '--tmpfs', '/app/data:uid=10001,gid=10001,mode=0700', '--volume', `${tls}:/app/tls:ro`, image);
    return { diagnose, stop };
  } catch (error) {
    try { stop(); } catch { /* Preserve the startup diagnostic. */ }
    throw error;
  }
}
