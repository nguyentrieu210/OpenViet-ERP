import assert from 'node:assert/strict';

const { OVF_STAGING_URL, OVF_TENANT_A_TOKEN, OVF_TENANT_B_TOKEN, OVF_APPROVER_TOKEN } = process.env;
assert(OVF_STAGING_URL && OVF_TENANT_A_TOKEN && OVF_TENANT_B_TOKEN && OVF_APPROVER_TOKEN);
const root = '/api/accounting';
// Each fresh tenant starts with a single registered company.
const companyCode = 'OVF-VN';
const company = `company=${companyCode}`;

function decimal(value) {
  assert.match(value, /^-?\d+(?:\.\d+)?$/);
  return value.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

async function request(path, { token = OVF_TENANT_A_TOKEN, body, status = 200 } = {}) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(OVF_STAGING_URL + path, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const result = response.headers.get('content-type')?.includes('application/json')
    ? await response.json()
    : await response.text();
  assert.equal(response.status, status, `${path}: ${JSON.stringify(result)}`);
  return result;
}

async function postJournal(postingDate, currency, amount) {
  const draft = await request(`${root}/journals`, {
    status: 201,
    body: {
      company_code: companyCode,
      posting_date: postingDate,
      currency,
      memo: `Staging fixture ${postingDate} ${currency}`,
      lines: [
        { account_code: `111-${currency}`, debit: amount, credit: '0' },
        { account_code: `511-${currency}`, debit: '0', credit: amount },
      ],
    },
  });
  return request(`${root}/journals/${draft.id}/post`, {
    token: OVF_APPROVER_TOKEN,
    body: { company_code: companyCode, expected_version: draft.version },
  });
}

async function checkReports() {
  const trialPath = `${root}/reports/trial-balance?${company}`;
  const trial = await request(trialPath);
  assert.equal(trial.balanced, true);
  assert.equal(trial.grand_debit, null);
  assert.equal(trial.grand_credit, null);
  assert.deepEqual(trial.currency_totals.map(total => [
    total.currency, decimal(total.total_debit), decimal(total.total_credit), decimal(total.net_balance), total.balanced,
  ]), [
    ['USD', '8.25', '8.25', '0', true],
    ['VND', '150', '150', '0', true],
  ]);
  const isolated = await request(trialPath, { token: OVF_TENANT_B_TOKEN });
  assert.deepEqual(isolated.rows, []);
  assert.deepEqual(isolated.currency_totals, []);
  const csv = await request(trialPath + '&format=csv');
  for (const currency of ['USD', 'VND']) {
    assert(csv.split(/\r?\n/).some(line => line.startsWith('TOTAL,') && line.split(',').includes(currency)));
  }

  const ledgerPath = `${root}/reports/ledger?${company}&account=111-VND`;
  const period = await request(ledgerPath + '&from=2026-12-01&to=2026-12-08');
  assert.equal(decimal(period.opening_balance), '100');
  assert.equal(decimal(period.total_debit), '25');
  assert.equal(decimal(period.total_credit), '0');
  assert.equal(decimal(period.closing_balance), '125');
  assert.equal(period.rows.length, 1);
  assert.equal(decimal(period.rows[0].running_balance), '125');
  const quietPeriod = await request(ledgerPath + '&from=2026-12-10&to=2026-12-11');
  assert.deepEqual(quietPeriod.rows, []);
  assert.equal(decimal(quietPeriod.opening_balance), '100');
  assert.equal(decimal(quietPeriod.closing_balance), '100');
  const ledgerCsv = await request(ledgerPath + '&from=2026-12-01&to=2026-12-08&format=csv');
  assert.match(ledgerCsv, /OPENING.*100/);
  assert.match(ledgerCsv, /(?:CLOSING|TOTAL).*125/);
  await request(ledgerPath + '&from=2026-12-11&to=2026-12-10', { status: 400 });
  console.log('PASS: VND and USD totals in JSON and CSV, period balances, empty period, date bounds, tenant isolation');
}

const mode = process.argv[2];
if (mode === 'seed') {
  const response = await request('/api/health', { token: '' });
  assert.equal(response.storage_backend, 'postgres');
  assert.equal(response.platform, 'OpenVietERP');
  const page = await request('/', { token: '' });
  assert.match(page, /<script\b[^>]*type="module"/);
  await request(`${root}/accounts?${company}`, { token: '', status: 401 });
  await request(`${root}/accounts`, {
    status: 403,
    body: {
      company_code: 'UAT-ERP', code: '111-VND', name: 'UAT 111 VND',
      account_type: 'asset', currency: 'VND',
    },
  });
  for (const currency of ['VND', 'USD']) {
    for (const [code, type] of [['111', 'asset'], ['511', 'income']]) {
      await request(`${root}/accounts`, {
        status: 201,
        body: {
          company_code: companyCode, code: `${code}-${currency}`, name: `UAT ${code} ${currency}`,
          account_type: type, currency,
        },
      });
    }
  }
  await postJournal('2026-11-30', 'VND', '100');
  const posted = await postJournal('2026-12-08', 'VND', '25');
  await postJournal('2026-12-08', 'USD', '8.25');

  const reversePath = `${root}/journals/${posted.id}/reverse`;
  const reversal = { company_code: companyCode, expected_version: posted.version, reason: 'Staging correction' };
  await request(reversePath, { token: OVF_APPROVER_TOKEN, status: 422, body: reversal });
  await request(reversePath, {
    token: OVF_APPROVER_TOKEN, status: 422, body: { ...reversal, reversal_date: '2026-12-07' },
  });
  const result = await request(reversePath, {
    token: OVF_APPROVER_TOKEN, body: { ...reversal, reversal_date: '2026-12-09' },
  });
  assert.equal(result.original.status, 'reversed');
  assert.equal(result.reversal.posting_date, '2026-12-09');
  await request(reversePath, {
    token: OVF_APPROVER_TOKEN, status: 409, body: { ...reversal, reversal_date: '2026-12-09' },
  });
  console.log('PASS: missing and early reversal dates rejected; selected date recorded; duplicate reversal rejected');
} else {
  assert.equal(mode, 'restored', 'Expected seed or restored mode');
}
await checkReports();
