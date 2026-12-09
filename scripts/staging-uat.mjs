#!/usr/bin/env node
/**
 * OpenViet-Framework / OpenViet-ERP Staging UAT, Security & Performance Probe (Node 22+, zero deps).
 *
 * Usage:
 *   OVF_STAGING_URL=http://127.0.0.1:8088 node scripts/staging-uat.mjs
 *
 * Optional authenticated / cross-tenant isolation & backup verification:
 *   OVF_STAGING_URL=https://staging.example.com \
 *   OVF_TENANT_A_TOKEN="<admin JWT tenant A>" \
 *   OVF_TENANT_B_TOKEN="<admin JWT tenant B>" \
 *   OVF_VIEWER_TOKEN="<viewer JWT tenant A>" \
 *   node scripts/staging-uat.mjs
 */

const BASE = (process.env.OVF_STAGING_URL || 'http://127.0.0.1:8088').replace(/\/+$/, '');
const TOKEN_A = process.env.OVF_TENANT_A_TOKEN || '';
const TOKEN_B = process.env.OVF_TENANT_B_TOKEN || '';
const TOKEN_VIEWER = process.env.OVF_VIEWER_TOKEN || '';

let passed = 0;
let failed = 0;

function assert(cond, label, detail = '') {
  if (cond) {
    passed += 1;
    console.log(`  [PASS] ${label}`);
  } else {
    failed += 1;
    console.error(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function req(path, opts = {}) {
  const start = performance.now();
  const res = await fetch(`${BASE}${path}`, opts);
  const ms = Math.round(performance.now() - start);
  let body = null;
  const text = await res.text();
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body, ms };
}

console.log(`\n=== OpenViet Staging UAT & Security Verification: ${BASE} ===\n`);

// 1. Health, OpenAPI & Auth Config
const health = await req('/api/health');
assert(health.status === 200 && health.body?.status === 'ok', 'GET /api/health returns 200 ok', JSON.stringify(health.body));
console.log(`         mode=${health.body?.mode} platform=${health.body?.platform} db=${health.body?.storage_backend} auth=${health.body?.auth_mode} (${health.ms}ms)`);

const openapi = await req('/api/openapi.json');
assert(openapi.status === 200 && openapi.body?.openapi === '3.1.0', 'GET /api/openapi.json returns OpenAPI 3.1.0');

const authCfg = await req('/api/auth/config');
assert(authCfg.status === 200, 'GET /api/auth/config reachable');

// 2. Desktop Windows / macOS CORS Preflight & Rogue Origin Denial
const desktopCors = await req('/api/apps', {
  method: 'OPTIONS',
  headers: {
    Origin: 'http://tauri.localhost',
    'Access-Control-Request-Method': 'POST',
    'Access-Control-Request-Headers': 'authorization,content-type',
  },
});
assert(
  desktopCors.status === 204 &&
    desktopCors.headers.get('access-control-allow-origin') === 'http://tauri.localhost',
  'Desktop Windows CORS preflight (http://tauri.localhost) allowed',
  `status=${desktopCors.status}`
);

const rogueCors = await req('/api/apps', {
  method: 'OPTIONS',
  headers: { Origin: 'https://evil-attacker.invalid' },
});
assert(
  rogueCors.status === 403 && !rogueCors.headers.get('access-control-allow-origin'),
  'Unlisted cross-origin preflight rejected (403, no wildcard CORS)',
  `status=${rogueCors.status}`
);

// 3. Unauthenticated Protection (Fail-Closed)
for (const path of ['/api/admin/users', '/api/admin/backups', '/api/outbox', '/api/jobs']) {
  const r = await req(path);
  assert(
    r.status === 401 || r.status === 503,
    `Unauthenticated GET ${path} denied (${r.status})`,
    `got ${r.status}`
  );
}

// 4. Authenticated RBAC, Cross-Tenant Isolation & Backup/Restore Round-Trip
if (TOKEN_A) {
  const authA = { Authorization: `Bearer ${TOKEN_A}`, 'Content-Type': 'application/json' };
  const me = await req('/api/auth/me', { headers: authA });
  assert(me.status === 200 && Boolean(me.body?.tenant_id), 'Authenticated /api/auth/me verified', `status=${me.status}`);

  // Backup Snapshot -> SHA-256 Restore -> Delete
  const snap = await req('/api/admin/backups', {
    method: 'POST',
    headers: authA,
    body: JSON.stringify({ label: `Staging UAT ${new Date().toISOString()}` }),
  });
  assert(snap.status === 201 && snap.body?.checksum_sha256?.length === 64, 'Create SHA-256 tenant backup snapshot', `status=${snap.status}`);

  if (snap.body?.id) {
    if (TOKEN_B) {
      const authB = { Authorization: `Bearer ${TOKEN_B}`, 'Content-Type': 'application/json' };
      const crossRead = await req(`/api/admin/backups/${snap.body.id}`, { headers: authB });
      assert(crossRead.status === 404, 'Cross-tenant backup read blocked by PostgreSQL RLS (404)', `status=${crossRead.status}`);
    }
    const restored = await req(`/api/admin/backups/${snap.body.id}/restore`, {
      method: 'POST',
      headers: authA,
    });
    assert(restored.status === 200 && restored.body?.checksum_verified === true, 'Restore backup snapshot with SHA-256 verification', `status=${restored.status}`);

    const del = await req(`/api/admin/backups/${snap.body.id}`, {
      method: 'DELETE',
      headers: authA,
    });
    assert(del.status === 204, 'Clean up UAT backup snapshot', `status=${del.status}`);
  }
} else {
  console.log('  [SKIP] Set OVF_TENANT_A_TOKEN (and OVF_TENANT_B_TOKEN / OVF_VIEWER_TOKEN) to run authenticated RLS & backup UAT.');
}

if (TOKEN_VIEWER) {
  const authV = { Authorization: `Bearer ${TOKEN_VIEWER}` };
  const deniedAdmin = await req('/api/admin/users', { headers: authV });
  assert(deniedAdmin.status === 403, 'Viewer role denied /api/admin/users (403)', `status=${deniedAdmin.status}`);
}

// 5. Lightweight Concurrency Latency Probe (20 parallel requests)
const probes = await Promise.all(Array.from({ length: 20 }, () => req('/api/apps')));
const times = probes.map((p) => p.ms).sort((a, b) => a - b);
const okCount = probes.filter((p) => p.status === 200).length;
const p50 = times[Math.floor(times.length * 0.5)];
const p95 = times[Math.floor(times.length * 0.95)];
assert(okCount === 20, `20 concurrent GET /api/apps succeeded (${okCount}/20 · p50=${p50}ms · p95=${p95}ms)`);

console.log(`\n=== Result: ${passed} passed, ${failed} failed ===\n`);
process.exit(failed > 0 ? 1 : 0);
