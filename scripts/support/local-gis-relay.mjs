// Optional ovg-ops test. Requires a dedicated empty loopback gistest database,
// a trusted GIS checkout, psql and openssl. Only the upstream outbox is seeded.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { promisify } from 'node:util';

export async function startRelay({ hub, binding, ingressKey, org, scratch, childEnv }) {
  const { OVG_TEST_DATABASE_URL, OVG_TEST_PSQL = 'psql', OVG_TEST_OPENSSL = 'openssl',
    OVG_OPS_BIN, OVG_GIS_ROOT } = process.env;
  const db = new URL(OVG_TEST_DATABASE_URL);
  assert(['postgres:', 'postgresql:'].includes(db.protocol) && db.hostname === '127.0.0.1'
    && db.port && db.pathname === '/gistest' && !db.search && !db.hash && OVG_OPS_BIN && OVG_GIS_ROOT);
  const role = 'qa_relay_' + randomBytes(8).toString('hex');
  const password = randomBytes(32).toString('hex');
  const migration = readFileSync(join(OVG_GIS_ROOT,
    'modules/house_numbering/migrations/sql/0013_assignment_relay.up.sql'), 'utf8');
  const sql = input => execFileSync(OVG_TEST_PSQL, ['-XqAtw', '-v', 'ON_ERROR_STOP=1'], {
    windowsHide: true, input, encoding: 'utf8', timeout: 10000,
    env: { ...childEnv, PGHOST: db.hostname, PGPORT: db.port, PGDATABASE: 'gistest',
      PGUSER: decodeURIComponent(db.username), PGPASSWORD: decodeURIComponent(db.password) },
  }).trim();
  const run = args => execFileSync(OVG_TEST_OPENSSL, args, {
    cwd: scratch, windowsHide: true, stdio: 'pipe', timeout: 15000,
  });
  const keyFile = join(scratch, 'signing.key');
  writeFileSync(keyFile, ingressKey, { mode: 0o600 });
  run(['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=Local QA',
    '-keyout','ca.key','-out','ca.crt']);
  run(['req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=localhost','-keyout','tls.key','-out','tls.csr']);
  writeFileSync(join(scratch, 'tls.ext'), 'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n');
  run(['x509','-req','-in','tls.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial',
    '-days','1','-extfile','tls.ext','-out','tls.crt']);
  const route = '/api/ecosystem/sources/' + binding + '/events';
  const bridge = createServer({
    key: readFileSync(join(scratch, 'tls.key')), cert: readFileSync(join(scratch, 'tls.crt')),
  }, async (req, res) => {
    try {
      assert(req.url === route && req.method === 'POST');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const upstream = await fetch(hub + route, { redirect: 'error', method: 'POST',
        headers: { 'content-type': 'application/json', 'x-ovf-signature': req.headers['x-ovf-signature'] },
        body: Buffer.concat(chunks), signal: AbortSignal.timeout(7000) });
      res.writeHead(upstream.status).end(Buffer.from(await upstream.arrayBuffer()));
    } catch { res.writeHead(502).end(); }
  });
  await once(bridge.listen(0, '127.0.0.1'), 'listening');
  // CREATE without IF NOT EXISTS guarantees exclusive ownership of both fixture schemas.
  try {
    sql([
      'BEGIN; CREATE SCHEMA org; CREATE SCHEMA house_numbering;',
      'CREATE TABLE org.organizations(id uuid PRIMARY KEY);',
      "INSERT INTO org.organizations VALUES ('" + org + "');",
      'CREATE TABLE house_numbering.assignment_outbox(organization_id uuid, id uuid PRIMARY KEY,',
      'assignment_id uuid, assignment_revision bigint, version int, kind text, occurred_at timestamptz);',
      'ALTER TABLE house_numbering.assignment_outbox ENABLE ROW LEVEL SECURITY;',
      migration,
      'CREATE ROLE ' + role + " LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '" + password + "';",
      "INSERT INTO house_numbering.assignment_relay_bindings VALUES ('" + org + "','" + role + "','" + binding + "',true);",
      'GRANT USAGE ON SCHEMA house_numbering TO ' + role + ';',
      'GRANT EXECUTE ON FUNCTION house_numbering.assignment_relay_scope() TO ' + role + ';',
      'GRANT SELECT ON house_numbering.assignment_outbox TO ' + role + ';',
      'GRANT SELECT,INSERT,UPDATE ON house_numbering.assignment_relay_delivery TO ' + role + '; COMMIT;',
    ].join('\n'));
  } catch (error) { bridge.close(); throw error; }
  const relayDb = new URL(db.href);
  relayDb.username = role;
  relayDb.password = password;
  async function drain(completion, received) {
    const result = await promisify(execFile)(OVG_OPS_BIN, ['survey-assignment-relay'], {
      windowsHide: true, timeout: 25000,
      env: { ...childEnv, OPENVIETGIS_ENVIRONMENT: 'test', OVG_SURVEY_RELAY_BINDING: binding,
        OVG_SURVEY_RELAY_FRAMEWORK_ORIGIN: 'https://127.0.0.1:' + bridge.address().port,
        OVG_SURVEY_RELAY_SIGNING_KEY_FILE: keyFile, OVG_SURVEY_RELAY_CA_FILE: join(scratch, 'ca.crt'),
        OVG_SURVEY_RELAY_DATABASE_URL: relayDb.href, OVG_SURVEY_RELAY_COMPLETION_CANDIDATE: completion ? '1' : '0' },
    });
    assert.deepEqual(JSON.parse(result.stdout), { received, retry_scheduled: 0, lease_lost: 0 });
  }
  return {
    async deliver(event) {
      const values = [org, event.id, event.resource_id, event.resource_version, event.version, event.kind, event.occurred_at];
      assert(values.every(value => /^[a-z0-9.:_-]+$/i.test(value)));
      sql("INSERT INTO house_numbering.assignment_outbox VALUES ('" + values.join("','") + "');");
      const completion = event.kind === 'survey_completed';
      if (completion) await drain(false, 0);
      await drain(completion, 1);
      await drain(completion, 0);
      assert.equal(sql("SELECT attempts,last_http_status FROM house_numbering.assignment_relay_delivery WHERE received_at IS NOT NULL AND event_id='" + event.id + "';"), '1|201');
      console.log('PASS ovg-ops via HTTPS and scoped RLS, received once for ' + event.kind);
    },
    close() {
      bridge.close();
      sql('BEGIN; DROP SCHEMA house_numbering CASCADE; DROP SCHEMA org CASCADE; DROP ROLE ' + role + '; COMMIT;');
    },
  };
}
