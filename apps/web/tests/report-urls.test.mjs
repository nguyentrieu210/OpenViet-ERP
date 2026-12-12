import assert from 'node:assert/strict';
import test from 'node:test';
import { reportUrls } from '../src/business/accounting/reportUrls.ts';

test('report filters preserve company, account and date scope', () => {
  const { trialUrl, ledgerUrl } = reportUrls('A & B', '2026-02-03', '111+1', '2026-02-01', '2026-02-03');
  assert.equal(trialUrl, '/api/accounting/reports/trial-balance?company=A+%26+B&as_of=2026-02-03');
  assert.equal(ledgerUrl, '/api/accounting/reports/ledger?company=A+%26+B&account=111%2B1&from=2026-02-01&to=2026-02-03');
});

test('no ledger request for an unselected account or reversed dates', () => {
  assert.equal(reportUrls('A', '', '', '', '').ledgerUrl, null);
  const invalid = reportUrls('A', '', '111', '2026-02-03', '2026-02-01');
  assert.equal(invalid.ledgerUrl, null);
  assert.equal(invalid.invalidLedgerRange, true);
  assert.equal(invalid.trialUrl, '/api/accounting/reports/trial-balance?company=A');
});
