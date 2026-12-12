import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { get } from 'node:https';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { rauthyIssuer, rauthyProviderKey, rauthyScope, startRauthyProvider } from './rauthy-provider.mjs';

export const gisOrigin = 'https://gis.openviet.test';
export const erpOrigin = 'https://127.0.0.1:44174';
const keycloakIssuer = 'https://localhost:18443/realms/openviet-uat';
const keycloakProviderKey = 'uat';
export const organizationId = '33333333-3333-4333-8333-333333333333';
export const projectId = '44444444-4444-4444-8444-444444444444';
export const projectLabel = 'Synthetic survey project';
export const workspacePath = `/app/organizations/${organizationId}/projects/${projectId}/map`;
export const projectApiPath = `/api/v1/organizations/${organizationId}/projects/${projectId}`;
const gisClientId = 'openvietgis';
const erpClientId = 'openviet-erp';
const secret = () => randomBytes(24).toString('hex');
const makeIdentity = (username, subject, userId, tenant, role, erpRole = 'admin') => ({
  username, subject, userId, tenant, role, erpRole, email: `${username}@openviet.test`, password: `Aa1!${secret()}`,
});

function providerDefinition(provider) {
  if (provider === 'rauthy') {
    return {
      provider, issuer: rauthyIssuer, providerKey: rauthyProviderKey, erpAudience: erpClientId,
      discoveryUrl: rauthyIssuer + '.well-known/openid-configuration',
      authorizeUrl: rauthyIssuer + 'oidc/authorize', tokenUrl: rauthyIssuer + 'oidc/token', jwksUrl: rauthyIssuer + 'oidc/certs',
      scopes: `openid profile email ${rauthyScope}`,
    };
  }
  assert.equal(provider, 'keycloak');
  const keycloakOidc = keycloakIssuer + '/protocol/openid-connect/';
  return {
    provider, issuer: keycloakIssuer, providerKey: keycloakProviderKey, erpAudience: 'ovf-api',
    discoveryUrl: keycloakIssuer + '/.well-known/openid-configuration',
    authorizeUrl: keycloakOidc + 'auth', tokenUrl: keycloakOidc + 'token', jwksUrl: keycloakOidc + 'certs',
    scopes: 'openid profile email',
  };
}

function accessAttribute(name, multivalued = false) {
  return {
    name,
    protocol: 'openid-connect',
    protocolMapper: 'oidc-usermodel-attribute-mapper',
    config: {
      'user.attribute': name,
      'claim.name': name,
      'jsonType.label': 'String',
      'access.token.claim': 'true',
      multivalued: String(multivalued),
    },
  };
}

function realmImport(gisClientSecret, identities, { providerKey, erpAudience }) {
  const oidcClient = {
    protocol: 'openid-connect',
    enabled: true,
    standardFlowEnabled: true,
    directAccessGrantsEnabled: false,
    implicitFlowEnabled: false,
    defaultClientScopes: ['basic', 'profile', 'email'],
    attributes: { 'pkce.code.challenge.method': 'S256' },
  };
  return {
    realm: 'openviet-uat',
    enabled: true,
    sslRequired: 'all',
    defaultSignatureAlgorithm: 'RS256',
    accessTokenLifespan: 600,
    registrationAllowed: false,
    clients: [
      {
        ...oidcClient,
        clientId: gisClientId,
        publicClient: false,
        clientAuthenticatorType: 'client-secret',
        secret: gisClientSecret,
        redirectUris: [`${gisOrigin}/api/v1/auth/callback/${providerKey}`],
      },
      {
        ...oidcClient,
        clientId: erpClientId,
        publicClient: true,
        redirectUris: [erpOrigin + '/'],
        webOrigins: [erpOrigin],
        protocolMappers: [
          accessAttribute('tenant_id'),
          accessAttribute('roles', true),
          {
            name: 'ERP API audience',
            protocol: 'openid-connect',
            protocolMapper: 'oidc-audience-mapper',
            config: { 'included.custom.audience': erpAudience, 'access.token.claim': 'true' },
          },
        ],
      },
    ],
    users: identities.map(({ username, email, subject, tenant, password, erpRole }) => ({
      id: subject,
      username,
      enabled: true,
      email,
      emailVerified: true,
      firstName: 'Synthetic',
      lastName: username,
      attributes: { ...(tenant && { tenant_id: [tenant] }), roles: [erpRole] },
      credentials: [{ type: 'password', value: password, temporary: false }],
    })),
  };
}

function getTrustedJson(url, ca) {
  return new Promise((resolve, reject) => {
    const request = get(url, { ca, family: 4, timeout: 5000 }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`OIDC HTTPS responded ${response.statusCode}`));
        return;
      }
      response.setEncoding('utf8');
      let body = '';
      response.on('data', data => { body += data; });
      response.on('error', reject);
      response.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    });
    request.on('timeout', () => request.destroy(new Error('OIDC HTTPS timed out')));
    request.on('error', reject);
  });
}

async function waitForDiscovery(endpoint, ca) {
  for (let attempt = 0; attempt < 90; attempt += 1) {
    try {
      return await getTrustedJson(endpoint, ca);
    } catch (error) {
      if (attempt === 89) throw error;
      await delay(1000);
    }
  }
}

export async function startErpOidcStage(directory, gisSource, provider) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Requires a disposable GitHub Actions runner');
  const oidc = providerDefinition(provider);
  const subject = uuid => provider === 'rauthy' ? uuid.replaceAll('-', '').slice(0, 24) : uuid;
  const tenant = '11111111-1111-4111-8111-111111111111';
  const owner = makeIdentity('survey-owner', subject('71111111-1111-4111-8111-111111111111'), '81111111-1111-4111-8111-111111111111', tenant, 'owner');
  const outsider = makeIdentity('survey-outsider', subject('72222222-2222-4222-8222-222222222222'), '82222222-2222-4222-8222-222222222222', '22222222-2222-4222-8222-222222222222', 'outsider');
  const approver = makeIdentity('survey-approver', subject('73333333-3333-4333-8333-333333333333'), null, tenant, null, 'approver');
  const unassigned = makeIdentity('survey-unassigned', subject('74444444-4444-4444-8444-444444444444'), null, null, null, 'user');
  const unmappedRole = makeIdentity('survey-other-role', subject('75555555-5555-4555-8555-555555555555'), null, tenant, null, 'user');
  const sharedEditor = makeIdentity('survey-editor', subject('76666666-6666-4666-8666-666666666666'), null, tenant, null, 'editor');
  const identities = provider === 'rauthy' ? [owner, outsider, approver, unassigned, unmappedRole, sharedEditor] : [owner, outsider];
  const gisClientSecret = randomBytes(32).toString('hex');
  const mapped = { label: projectLabel, reference: { version: 1, organization_id: organizationId, project_id: projectId } };
  const caFile = join(directory, 'ca.crt');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj',
    '/CN=OpenViet isolated OIDC UAT CA', '-keyout', 'ca.key', '-out', 'ca.crt'], { cwd: directory, stdio: 'ignore' });
  execFileSync('openssl', ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj',
    '/CN=localhost', '-keyout', 'tls.key', '-out', 'tls.csr'], { cwd: directory, stdio: 'ignore' });
  await writeFile(join(directory, 'tls.ext'), 'subjectAltName=DNS:localhost,DNS:gis.openviet.test,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n');
  execFileSync('openssl', ['x509', '-req', '-in', 'tls.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial',
    '-days', '1', '-extfile', 'tls.ext', '-out', 'tls.crt'], { cwd: directory, stdio: 'ignore' });
  // Keycloak runs as an unprivileged container user; individual files are mounted read-only from the runner's private temp dir.
  await chmod(join(directory, 'tls.key'), 0o644);
  if (provider === 'keycloak') {
    await writeFile(join(directory, 'realm.json'), JSON.stringify(realmImport(gisClientSecret, identities, oidc)), { mode: 0o644 });
  }
  const ca = await readFile(caFile);
  const env = {
    ...process.env,
    ERP_QA_STAGE_DIR: directory,
    ERP_QA_DB_ADMIN_PASSWORD: secret(),
    ERP_QA_DB_APP_PASSWORD: secret(),
    ERP_QA_GIS_DIST: join(gisSource, 'dist', 'web'),
    ERP_QA_GIS_ORIGIN: gisOrigin,
    ERP_QA_GIS_PROJECTS: JSON.stringify([{ tenant_id: owner.tenant, project: mapped }]),
    ERP_QA_ISSUER: oidc.issuer,
    ERP_QA_AUDIENCE: oidc.erpAudience,
    ERP_QA_CLIENT_ID: erpClientId,
    ERP_QA_AUTHORIZE_URL: oidc.authorizeUrl,
    ERP_QA_TOKEN_URL: oidc.tokenUrl,
    ERP_QA_SCOPES: oidc.scopes,
  };
  const projectName = `erp-gis-oidc-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`;
  const compose = (...args) => execFileSync('docker', ['compose', '--project-name', projectName,
    '-f', 'deploy/qa/gis-erp-oidc.compose.yaml', ...args], { env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 180_000 });
  let jwks;
  let rauthy;
  async function stop() {
    try {
      compose('down', '--volumes');
    } finally {
      try { rauthy?.stop(); } finally {
        if (jwks?.listening) {
          const closed = once(jwks, 'close');
          jwks.close();
          jwks.closeAllConnections();
          await closed;
        }
      }
    }
  }

  try {
    compose('up', '--detach', 'postgres', ...(provider === 'keycloak' ? ['idp'] : []));
    if (provider === 'rauthy') rauthy = await startRauthyProvider({ directory, gisOrigin, erpOrigin, gisClientSecret, identities });
    const discovery = await waitForDiscovery(oidc.discoveryUrl, ca);
    assert.equal(discovery.issuer, oidc.issuer);
    assert.equal(discovery.authorization_endpoint, env.ERP_QA_AUTHORIZE_URL);
    assert.equal(discovery.token_endpoint, env.ERP_QA_TOKEN_URL);
    assert.equal(discovery.jwks_uri, oidc.jwksUrl);
    // Framework uses public roots. This relay reads only the provider's live discovery-selected
    // JWKS using the private CA, then serves it on exact loopback HTTP on this runner.
    jwks = createServer(async (request, response) => {
      if (request.method !== 'GET' || request.url !== '/jwks') {
        response.writeHead(404).end();
        return;
      }
      try {
        const keys = await getTrustedJson(discovery.jwks_uri, ca);
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(keys));
      } catch {
        response.writeHead(502).end();
      }
    });
    await once(jwks.listen(44177, '127.0.0.1'), 'listening');
    compose('up', '--detach', '--wait', '--wait-timeout', '120', 'api', 'web');
    return { ...oidc, owner, outsider, approver, unassigned, unmappedRole, sharedEditor, gisClientSecret, caFile, mapped, stop };
  } catch (error) {
    try { rauthy?.diagnose(); } catch { /* Preserve the startup failure. */ }
    try { console.error(compose('ps', '--all').toString()); } catch { /* Preserve the startup failure. */ }
    await stop();
    throw error;
  }
}
