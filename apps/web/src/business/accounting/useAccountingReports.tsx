import { useEffect, useState } from 'react';
import { Alert, Button, Spin, Tag } from '@arco-design/web-react';
import type { AccountLedgerReport, AccountRecord, TrialBalanceReport } from './types';
import { reportUrls } from './reportUrls';

type ReportResult<T> =
  | { url: string; token: string; revision: number; data: T; error?: never }
  | { url: string; token: string; revision: number; data?: never; error: string };

function useAccountingReport<T>(url: string | null, token: string, revision: number) {
  const [result, setResult] = useState<ReportResult<T> | null>(null);

  useEffect(() => {
    if (!url || !token) return;
    const controller = new AbortController();

    async function loadReport(url: string) {
      try {
        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`Không tải được báo cáo (HTTP ${response.status}).`);
        const data = (await response.json()) as T;
        if (!controller.signal.aborted) setResult({ url, token, revision, data });
      } catch (error) {
        if (!controller.signal.aborted) {
          setResult({ url, token, revision, error: String(error) });
        }
      }
    }

    void loadReport(url);
    return () => controller.abort();
  }, [url, token, revision]);

  return result?.url === url && result.token === token && result.revision === revision
    ? result
    : null;
}

interface ReportOptions {
  baseId: string;
  company: string;
  accounts: AccountRecord[];
  token: string;
  onError: (message: string) => void;
}

// Keep both reports mounted at provider scope when a Dockview tab closes.
export function useAccountingReports({ baseId, company, accounts, token, onError }: ReportOptions) {
  const [asOf, setAsOf] = useState('');
  const [ledgerAccount, setLedgerAccount] = useState('');
  const [ledgerFrom, setLedgerFrom] = useState('');
  const [ledgerTo, setLedgerTo] = useState('');
  const [reportRevision, setReportRevision] = useState(0);
  const { trialUrl, ledgerUrl, invalidLedgerRange } = reportUrls(
    company, asOf, ledgerAccount, ledgerFrom, ledgerTo,
  );

  const trialResult = useAccountingReport<TrialBalanceReport>(
    trialUrl, token, reportRevision,
  );
  const ledgerResult = useAccountingReport<AccountLedgerReport>(
    ledgerUrl, token, reportRevision,
  );
  const trialBalance = trialResult?.data;
  const ledger = ledgerResult?.data;

  function refreshReports() {
    setReportRevision((revision) => revision + 1);
  }

  async function handleExportCsv(reportUrl: string, filename: string) {
    if (!token) return;
    try {
      const res = await fetch(`${reportUrl}&format=csv`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`Xuất CSV thất bại (HTTP ${res.status}).`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      onError(String(err));
    }
  }

  const reportPages = {
    'trial-balance': <>
      <div className="list-toolbar no-print">
        <div className="list-filters">
          <label htmlFor={`${baseId}-asof`} className="field-label">
            Đến ngày:
          </label>
          <input
            id={`${baseId}-asof`}
            type="date"
            className="control control-inline"
            value={asOf}
            onChange={(e) => setAsOf(e.target.value)}
          />
          <Button size="small" onClick={refreshReports}>
            Cập nhật
          </Button>
        </div>
        <div className="panel-actions">
          <Button
            size="small"
            type="secondary"
            disabled={!trialBalance}
            onClick={() => void handleExportCsv(trialUrl, `trial-balance-${company}.csv`)}
          >
            Xuất CSV
          </Button>
          <Button size="small" disabled={!trialBalance} onClick={() => window.print()}>
            In báo cáo
          </Button>
        </div>
      </div>

      {trialResult?.error ? (
        <Alert type="error" content={trialResult.error} />
      ) : !trialBalance ? (
        <Spin tip="Đang tính bảng cân đối phát sinh..." />
      ) : (
        <div className="schema-table-wrap">
          <div className="record-banner">
            <span>
              <strong>Bảng cân đối phát sinh — {trialBalance.company_code}</strong>
              {trialBalance.as_of ? ` (đến ${trialBalance.as_of})` : ''}
            </span>
            <Tag color={trialBalance.balanced ? 'green' : 'red'}>
              {trialBalance.balanced ? 'Cân đối (Nợ = Có)' : 'Lệch sổ'}
            </Tag>
          </div>
          <table className="schema-table">
            <thead>
              <tr>
                <th scope="col">Mã TK</th>
                <th scope="col">Tên tài khoản</th>
                <th scope="col">Loại</th>
                <th scope="col">Tiền tệ</th>
                <th scope="col">Tổng Nợ</th>
                <th scope="col">Tổng Có</th>
                <th scope="col">Số dư thuần</th>
              </tr>
            </thead>
            <tbody>
              {trialBalance.rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="table-empty-cell">
                    Chưa có phát sinh ghi sổ (GL) nào.
                  </td>
                </tr>
              ) : (
                trialBalance.rows.map((r) => (
                  <tr key={r.account_code}>
                    <td>
                      <code>{r.account_code}</code>
                    </td>
                    <td>{r.account_name}</td>
                    <td>{r.account_type}</td>
                    <td>{r.currency}</td>
                    <td className="control-mono">{r.total_debit}</td>
                    <td className="control-mono">{r.total_credit}</td>
                    <td className="control-mono">{r.net_balance}</td>
                  </tr>
                ))
              )}
            </tbody>
            <tfoot>
              {trialBalance.currency_totals.map((total) => (
                <tr key={total.currency}>
                  <th colSpan={4} scope="row">
                    Tổng {total.currency}
                    {!total.balanced && <Tag color="red" size="small">Lệch sổ</Tag>}
                  </th>
                  <td className="control-mono"><strong>{total.total_debit}</strong></td>
                  <td className="control-mono"><strong>{total.total_credit}</strong></td>
                  <td className="control-mono"><strong>{total.net_balance}</strong></td>
                </tr>
              ))}
            </tfoot>
          </table>
        </div>
      )}
    </>,

    'ledger': <>
      <div className="list-toolbar no-print">
        <div className="list-filters" style={{ flexWrap: 'wrap', minWidth: 0 }}>
          <label htmlFor={`${baseId}-ledger-account`} className="field-label">Tài khoản</label>
          <select
            id={`${baseId}-ledger-account`}
            className="control control-inline"
            style={{ maxWidth: '100%' }}
            value={ledgerAccount}
            onChange={(e) => setLedgerAccount(e.target.value)}
          >
            <option value="">Chọn tài khoản</option>
            {accounts.map((account) => (
              <option key={account.code} value={account.code}>
                {account.code} · {account.name} ({account.currency})
              </option>
            ))}
          </select>
          <label htmlFor={`${baseId}-ledger-from`} className="field-label">Từ ngày</label>
          <input
            id={`${baseId}-ledger-from`}
            type="date"
            className="control control-inline"
            value={ledgerFrom}
            onChange={(e) => setLedgerFrom(e.target.value)}
          />
          <label htmlFor={`${baseId}-ledger-to`} className="field-label">Đến ngày</label>
          <input
            id={`${baseId}-ledger-to`}
            type="date"
            className="control control-inline"
            min={ledgerFrom || undefined}
            value={ledgerTo}
            onChange={(e) => setLedgerTo(e.target.value)}
          />
          <Button size="small" disabled={!ledgerUrl} onClick={refreshReports}>
            Cập nhật
          </Button>
        </div>
        <div className="panel-actions">
          <Button
            size="small"
            type="secondary"
            disabled={!ledger}
            onClick={() => {
              if (ledgerUrl) void handleExportCsv(ledgerUrl, `account-ledger-${company}-${ledgerAccount}.csv`);
            }}
          >
            Xuất CSV
          </Button>
          <Button size="small" disabled={!ledger} onClick={() => window.print()}>
            In báo cáo
          </Button>
        </div>
      </div>

      {invalidLedgerRange ? (
        <Alert type="error" content="Ngày kết thúc phải từ ngày bắt đầu trở đi." />
      ) : !ledgerUrl ? (
        <Alert type="info" content="Chọn một tài khoản để xem sổ cái." />
      ) : ledgerResult?.error ? (
        <Alert type="error" content={ledgerResult.error} />
      ) : !ledger ? (
        <Spin tip="Đang tải sổ cái tài khoản..." />
      ) : (
        <div className="schema-table-wrap">
          <div className="record-banner">
            <span>
              <strong>{ledger.account_code} · {ledger.account_name} ({ledger.currency})</strong>
              {' · '}{ledger.company_code}
              {ledger.from_date && ` · Từ ${ledger.from_date}`}
              {ledger.to_date && ` · Đến ${ledger.to_date}`}
            </span>
          </div>
          <table className="schema-table">
            <thead>
              <tr>
                <th scope="col">Ngày ghi sổ</th>
                <th scope="col">Số chứng từ</th>
                <th scope="col">Diễn giải</th>
                <th scope="col">Phát sinh Nợ</th>
                <th scope="col">Phát sinh Có</th>
                <th scope="col">Số dư</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row" colSpan={5}>Số dư đầu kỳ</th>
                <td className="control-mono">{ledger.opening_balance}</td>
              </tr>
              {ledger.rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="table-empty-cell">Không có bút toán trong kỳ.</td>
                </tr>
              ) : ledger.rows.map((row) => (
                <tr key={`${row.journal_id}-${row.line_no}`}>
                  <td>{row.posting_date}</td>
                  <td><code>{row.entry_no}</code></td>
                  <td>{row.description}</td>
                  <td className="control-mono">{row.debit}</td>
                  <td className="control-mono">{row.credit}</td>
                  <td className="control-mono">{row.running_balance}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={3}>Tổng phát sinh</th>
                <td className="control-mono">{ledger.total_debit}</td>
                <td className="control-mono">{ledger.total_credit}</td>
                <td />
              </tr>
              <tr>
                <th scope="row" colSpan={5}>Số dư cuối kỳ</th>
                <td className="control-mono">{ledger.closing_balance}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </>,
  };

  return { reportPages, refreshReports, clearLedgerAccount: () => setLedgerAccount('') };
}
