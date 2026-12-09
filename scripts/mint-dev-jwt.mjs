#!/usr/bin/env node
/**
 * Zero-dependency HS256 JWT minter matching ovf-engine's Hs256JwtVerifier.
 * Usage:
 *   OVF_AUTH_SECRET="<>=32-byte secret>" node scripts/mint-dev-jwt.mjs <tenant_uuid> <user_id> <role1,role2> [ttl_secs]
 */
import crypto from 'node:crypto';

const secret = process.env.OVF_AUTH_SECRET || '';
if (Buffer.byteLength(secret, 'utf8') < 32) {
  console.error('ERROR: OVF_AUTH_SECRET must be at least 32 bytes');
  process.exit(1);
}

const tenantId = process.argv[2] || '11111111-1111-4111-8111-111111111111';
const userId = process.argv[3] || 'admin';
const roles = (process.argv[4] || 'admin')
  .split(',')
  .map((r) => r.trim())
  .filter(Boolean);
const ttl = Number(process.argv[5] || 86400);

const now = Math.floor(Date.now() / 1000);
const header = { alg: 'HS256', typ: 'JWT' };
const payload = {
  iss: process.env.OVF_AUTH_ISSUER || 'openviet-framework',
  aud: process.env.OVF_AUTH_AUDIENCE || 'ovf-api',
  sub: userId,
  tenant_id: tenantId,
  roles,
  iat: now,
  exp: now + ttl,
};

const b64url = (obj) =>
  Buffer.from(JSON.stringify(obj))
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

const signingInput = `${b64url(header)}.${b64url(payload)}`;
const signature = crypto
  .createHmac('sha256', Buffer.from(secret, 'utf8'))
  .update(signingInput)
  .digest('base64')
  .replace(/=/g, '')
  .replace(/\+/g, '-')
  .replace(/\//g, '_');

console.log(`${signingInput}.${signature}`);
