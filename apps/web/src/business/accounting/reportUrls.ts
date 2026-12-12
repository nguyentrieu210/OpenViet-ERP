export function reportUrls(
  company: string,
  asOf: string,
  ledgerAccount: string,
  ledgerFrom: string,
  ledgerTo: string,
) {
  const invalidLedgerRange = Boolean(ledgerFrom && ledgerTo && ledgerFrom > ledgerTo);

  const trialQuery = new URLSearchParams({ company });
  if (asOf) trialQuery.set('as_of', asOf);
  const trialUrl = `/api/accounting/reports/trial-balance?${trialQuery}`;

  const ledgerQuery = new URLSearchParams({ company, account: ledgerAccount });
  if (ledgerFrom) ledgerQuery.set('from', ledgerFrom);
  if (ledgerTo) ledgerQuery.set('to', ledgerTo);
  const ledgerUrl = ledgerAccount && !invalidLedgerRange
    ? `/api/accounting/reports/ledger?${ledgerQuery}`
    : null;

  return { trialUrl, ledgerUrl, invalidLedgerRange };
}
