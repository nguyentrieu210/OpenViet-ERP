import React, { useCallback, useEffect, useId, useState } from 'react';
import { Alert, Button, Spin, Tabs, Tag } from '@arco-design/web-react';
import { useWorkbench } from '@openviet-framework/workbench';
import type {
  AccountLedgerReport,
  AccountRecord,
  AccountType,
  JournalEntryRecord,
  TrialBalanceReport,
} from '../types';

interface DraftLine {
  account_code: string;
  debit: string;
  credit: string;
  description: string;
}

const DEFAULT_LINES: DraftLine[] = [
  { account_code: '642', debit: '1000000', credit: '0', description: 'Chi phí quản lý' },
  { account_code: '111', debit: '0', credit: '1000000', description: 'Chi tiền mặt' },
];

function localToday(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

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

export function AccountingPanel() {
  const { health, authToken, principal, openSessionDialog } = useWorkbench();
  const baseId = useId();
  const canUse = Boolean(health?.documents_enabled && authToken && principal);

  const [company, setCompany] = useState('OVF-VN');
  const [activeTab, setActiveTab] = useState('accounts');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Accounts state
  const [accounts, setAccounts] = useState<AccountRecord[]>([]);
  const [acctCode, setAcctCode] = useState('');
  const [acctName, setAcctName] = useState('');
  const [acctType, setAcctType] = useState<AccountType>('asset');
  const [acctCurrency, setAcctCurrency] = useState('VND');

  // Journals state
  const [journals, setJournals] = useState<JournalEntryRecord[]>([]);
  const [postingDate, setPostingDate] = useState(localToday);
  const [memo, setMemo] = useState('');
  const [currency, setCurrency] = useState('VND');
  const [lines, setLines] = useState<DraftLine[]>(DEFAULT_LINES);
  const [reverseTarget, setReverseTarget] = useState<JournalEntryRecord | null>(null);
  const [reversalDate, setReversalDate] = useState('');
  const [reverseReason, setReverseReason] = useState('');

  const [asOf, setAsOf] = useState('');
  const [ledgerAccount, setLedgerAccount] = useState('');
  const [ledgerFrom, setLedgerFrom] = useState('');
  const [ledgerTo, setLedgerTo] = useState('');
  const [reportRevision, setReportRevision] = useState(0);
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

  const trialResult = useAccountingReport<TrialBalanceReport>(
    canUse ? trialUrl : null, authToken, reportRevision,
  );
  const ledgerResult = useAccountingReport<AccountLedgerReport>(
    canUse ? ledgerUrl : null, authToken, reportRevision,
  );
  const trialBalance = trialResult?.data;
  const ledger = ledgerResult?.data;

  function refreshReports() {
    setReportRevision((revision) => revision + 1);
  }

  const authHeaders = useCallback(
    () => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${authToken}`,
    }),
    [authToken]
  );

  const loadAccounts = useCallback(async (signal?: AbortSignal) => {
    if (!canUse) return;
    const res = await fetch(
      `/api/accounting/accounts?company=${encodeURIComponent(company)}`,
      { headers: { Authorization: `Bearer ${authToken}` }, signal }
    );
    if (res.ok) {
      const records = (await res.json()) as AccountRecord[];
      if (!signal?.aborted) setAccounts(records);
    }
  }, [authToken, canUse, company]);

  const loadJournals = useCallback(async (signal?: AbortSignal) => {
    if (!canUse) return;
    const res = await fetch(
      `/api/accounting/journals?company=${encodeURIComponent(company)}`,
      { headers: { Authorization: `Bearer ${authToken}` }, signal }
    );
    if (res.ok) {
      const records = (await res.json()) as JournalEntryRecord[];
      if (!signal?.aborted) setJournals(records);
    }
  }, [authToken, canUse, company]);

  useEffect(() => {
    if (!canUse) return;
    const controller = new AbortController();
    void Promise.all([loadAccounts(controller.signal), loadJournals(controller.signal)]).catch((error) => {
      if (!controller.signal.aborted) setFeedback({ type: 'error', text: String(error) });
    });
    return () => controller.abort();
  }, [canUse, loadAccounts, loadJournals]);

  function clearReversal() {
    setReverseTarget(null);
    setReversalDate('');
    setReverseReason('');
  }

  async function handleCreateAccount(e: React.FormEvent) {
    e.preventDefault();
    if (!canUse || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/accounting/accounts', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          company_code: company,
          code: acctCode,
          name: acctName,
          account_type: acctType,
          currency: acctCurrency,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message || `HTTP ${res.status}`);
      setAcctCode('');
      setAcctName('');
      setFeedback({ type: 'success', text: `Đã tạo tài khoản ${body.code} — ${body.name}.` });
      await loadAccounts();
    } catch (err) {
      setFeedback({ type: 'error', text: String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateJournal(e: React.FormEvent) {
    e.preventDefault();
    if (!canUse || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/accounting/journals', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          company_code: company,
          posting_date: postingDate,
          currency,
          memo,
          lines: lines.map((l) => ({
            account_code: l.account_code,
            debit: l.debit || '0',
            credit: l.credit || '0',
            description: l.description || undefined,
          })),
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message || `HTTP ${res.status}`);
      setMemo('');
      setFeedback({ type: 'success', text: `Đã tạo bút toán nháp ${body.id}.` });
      await loadJournals();
    } catch (err) {
      setFeedback({ type: 'error', text: String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handlePost(je: JournalEntryRecord) {
    if (!canUse || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/accounting/journals/${encodeURIComponent(je.id)}/post`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ company_code: company, expected_version: je.version }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message || `HTTP ${res.status}`);
      setFeedback({ type: 'success', text: `Đã ghi sổ bất biến: ${body.entry_no}.` });
      refreshReports();
      await loadJournals();
    } catch (err) {
      setFeedback({ type: 'error', text: String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handleReverse(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canUse || busy || !reverseTarget || reverseTarget.company_code !== company.trim()) return;
    const journal = reverseTarget;
    if (!reversalDate || reversalDate < journal.posting_date) {
      setFeedback({
        type: 'error',
        text: `Ngày đảo phải từ ngày ghi sổ ${journal.posting_date} trở đi.`,
      });
      return;
    }
    if (!reverseReason.trim()) {
      setFeedback({ type: 'error', text: 'Vui lòng nhập lý do đảo bút toán.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/accounting/journals/${encodeURIComponent(journal.id)}/reverse`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          company_code: journal.company_code,
          expected_version: journal.version,
          reversal_date: reversalDate,
          reason: reverseReason.trim(),
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message || `HTTP ${res.status}`);
      clearReversal();
      setFeedback({
        type: 'success',
        text: `Đã tạo bút toán đảo ${body.reversal.entry_no} ngày ${reversalDate} cho ${journal.entry_no}.`,
      });
      refreshReports();
      await loadJournals();
    } catch (err) {
      setFeedback({ type: 'error', text: String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handleExportCsv(reportUrl: string, filename: string) {
    if (!canUse) return;
    try {
      const res = await fetch(`${reportUrl}&format=csv`, {
        headers: { Authorization: `Bearer ${authToken}` },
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
      setFeedback({ type: 'error', text: String(err) });
    }
  }

  return (
    <div className="panel">
      <div className="panel-header">
        <div>
          <h1 className="panel-h1">Kế toán & Sổ cái (SPEC 009 / 010)</h1>
          <p className="panel-subtitle">
            Bút toán kép cân bằng Nợ = Có bằng số thập phân chính xác, sổ cái bất biến và đảo bút
            toán (Reversal) theo công ty.
          </p>
        </div>
        <div className="list-filters no-print">
          <label htmlFor={`${baseId}-company`} className="field-label">
            Công ty:
          </label>
          <input
            id={`${baseId}-company`}
            className="control control-inline"
            value={company}
            disabled={busy}
            onChange={(e) => {
              setCompany(e.target.value);
              setAccounts([]);
              setJournals([]);
              setLedgerAccount('');
              clearReversal();
              setFeedback(null);
            }}
          />
        </div>
      </div>

      {!canUse ? (
        <Alert
          type="info"
          content="Cần bật Document/Accounting Engine và đăng nhập bằng Bearer JWT (OIDC JWKS hoặc HS256 dev) để sử dụng phân hệ Kế toán."
          action={
            health?.documents_enabled ? (
              <Button size="mini" type="primary" onClick={openSessionDialog}>
                Đăng nhập JWT
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          {feedback && (
            <Alert type={feedback.type} className="panel-alert no-print" content={feedback.text} />
          )}

          <Tabs activeTab={activeTab} onChange={setActiveTab} type="line">
            <Tabs.TabPane key="accounts" title={`Hệ thống tài khoản (${accounts.length})`}>
              <form className="inline-create-bar no-print" onSubmit={handleCreateAccount}>
                <input
                  className="control control-inline"
                  placeholder="Mã TK (vd: 111)"
                  value={acctCode}
                  onChange={(e) => setAcctCode(e.target.value)}
                  required
                />
                <input
                  className="control control-inline"
                  placeholder="Tên tài khoản"
                  value={acctName}
                  onChange={(e) => setAcctName(e.target.value)}
                  required
                />
                <select
                  className="control control-inline"
                  value={acctType}
                  onChange={(e) => setAcctType(e.target.value as AccountType)}
                >
                  <option value="asset">Tài sản (asset)</option>
                  <option value="liability">Nợ phải trả (liability)</option>
                  <option value="equity">Vốn CSH (equity)</option>
                  <option value="income">Doanh thu (income)</option>
                  <option value="expense">Chi phí (expense)</option>
                </select>
                <input
                  className="control control-inline"
                  style={{ maxWidth: 86 }}
                  value={acctCurrency}
                  onChange={(e) => setAcctCurrency(e.target.value)}
                  required
                />
                <Button htmlType="submit" type="primary" size="small" loading={busy}>
                  + Thêm TK (Admin)
                </Button>
              </form>

              <div className="schema-table-wrap">
                <table className="schema-table">
                  <caption>Danh mục tài khoản công ty {company}</caption>
                  <thead>
                    <tr>
                      <th scope="col">Mã TK</th>
                      <th scope="col">Tên tài khoản</th>
                      <th scope="col">Loại</th>
                      <th scope="col">Tiền tệ</th>
                      <th scope="col">Trạng thái</th>
                    </tr>
                  </thead>
                  <tbody>
                    {accounts.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="table-empty-cell">
                          Chưa có tài khoản nào cho công ty {company}.
                        </td>
                      </tr>
                    ) : (
                      accounts.map((a) => (
                        <tr key={a.code}>
                          <td>
                            <code>{a.code}</code>
                          </td>
                          <td>{a.name}</td>
                          <td>
                            <Tag size="small">{a.account_type}</Tag>
                          </td>
                          <td>{a.currency}</td>
                          <td>{a.is_active ? 'Đang dùng' : 'Ngưng'}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </Tabs.TabPane>

            <Tabs.TabPane key="journals" title={`Bút toán nhật ký (${journals.length})`}>
              <form className="metadata-form no-print" onSubmit={handleCreateJournal}>
                <fieldset className="form-fieldset">
                  <legend className="form-legend">Tạo bút toán nháp (cân bằng Nợ = Có)</legend>
                  <div className="inline-create-bar">
                    <label htmlFor={`${baseId}-posting-date`} className="field-label">
                      Ngày ghi sổ
                    </label>
                    <input
                      id={`${baseId}-posting-date`}
                      type="date"
                      className="control control-inline"
                      value={postingDate}
                      onChange={(e) => setPostingDate(e.target.value)}
                      required
                    />
                    <input
                      className="control control-inline"
                      style={{ maxWidth: 86 }}
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value)}
                      required
                    />
                    <input
                      className="control"
                      style={{ flex: 1, minWidth: 220 }}
                      placeholder="Diễn giải bút toán..."
                      value={memo}
                      onChange={(e) => setMemo(e.target.value)}
                      required
                    />
                  </div>
                  <div className="schema-table-wrap" style={{ marginTop: 10 }}>
                    <table className="schema-table child-table">
                      <thead>
                        <tr>
                          <th scope="col">Mã TK</th>
                          <th scope="col">Nợ (Debit)</th>
                          <th scope="col">Có (Credit)</th>
                          <th scope="col">Diễn giải dòng</th>
                        </tr>
                      </thead>
                      <tbody>
                        {lines.map((line, i) => (
                          <tr key={i}>
                            <td>
                              <input
                                className="control child-cell-control"
                                value={line.account_code}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((row, idx) =>
                                      idx === i ? { ...row, account_code: e.target.value } : row
                                    )
                                  )
                                }
                              />
                            </td>
                            <td>
                              <input
                                className="control control-mono child-cell-control"
                                inputMode="decimal"
                                value={line.debit}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((row, idx) =>
                                      idx === i ? { ...row, debit: e.target.value } : row
                                    )
                                  )
                                }
                              />
                            </td>
                            <td>
                              <input
                                className="control control-mono child-cell-control"
                                inputMode="decimal"
                                value={line.credit}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((row, idx) =>
                                      idx === i ? { ...row, credit: e.target.value } : row
                                    )
                                  )
                                }
                              />
                            </td>
                            <td>
                              <input
                                className="control child-cell-control"
                                value={line.description}
                                onChange={(e) =>
                                  setLines((prev) =>
                                    prev.map((row, idx) =>
                                      idx === i ? { ...row, description: e.target.value } : row
                                    )
                                  )
                                }
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="form-actions" style={{ marginTop: 10 }}>
                    <Button
                      htmlType="button"
                      size="small"
                      onClick={() =>
                        setLines((prev) => [
                          ...prev,
                          { account_code: '', debit: '0', credit: '0', description: '' },
                        ])
                      }
                    >
                      + Thêm dòng
                    </Button>
                    <Button htmlType="submit" type="primary" size="small" loading={busy}>
                      Lưu bút toán nháp
                    </Button>
                  </div>
                </fieldset>
              </form>

              {reverseTarget && (
                <form className="metadata-form no-print" onSubmit={handleReverse}>
                  <fieldset className="form-fieldset" disabled={busy}>
                    <legend className="form-legend">
                      Đảo bút toán <code>{reverseTarget.entry_no}</code> · Ngày ghi sổ {reverseTarget.posting_date}
                    </legend>
                    <div className="workflow-comment-bar">
                      <label htmlFor={`${baseId}-reversal-date`} className="field-label">
                        Ngày đảo
                      </label>
                      <input
                        id={`${baseId}-reversal-date`}
                        className="control control-inline"
                        type="date"
                        min={reverseTarget.posting_date}
                        value={reversalDate}
                        onChange={(e) => setReversalDate(e.target.value)}
                        required
                      />
                      <label htmlFor={`${baseId}-reverse-reason`} className="field-label">
                        Lý do đảo
                      </label>
                      <input
                        id={`${baseId}-reverse-reason`}
                        className="control control-inline workflow-comment-input"
                        value={reverseReason}
                        onChange={(e) => setReverseReason(e.target.value)}
                        required
                      />
                      <Button htmlType="submit" size="small" status="danger" type="primary" loading={busy}>
                        Xác nhận đảo sổ{reversalDate && ` ngày ${reversalDate}`}
                      </Button>
                      <Button htmlType="button" size="small" onClick={clearReversal}>
                        Hủy
                      </Button>
                    </div>
                  </fieldset>
                </form>
              )}

              <div className="schema-table-wrap" style={{ marginTop: 16 }}>
                <table className="schema-table">
                  <caption>Danh sách bút toán nhật ký ({company})</caption>
                  <thead>
                    <tr>
                      <th scope="col">Số chứng từ</th>
                      <th scope="col">Ngày ghi sổ</th>
                      <th scope="col">Diễn giải</th>
                      <th scope="col">Trạng thái</th>
                      <th scope="col">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {journals.map((je) => (
                      <tr key={je.id}>
                        <td>
                          <code>{je.entry_no ?? 'DRAFT'}</code>
                        </td>
                        <td>{je.posting_date}</td>
                        <td>{je.memo}</td>
                        <td>
                          <Tag
                            size="small"
                            color={
                              je.status === 'posted'
                                ? 'green'
                                : je.status === 'reversed'
                                  ? 'red'
                                  : 'orange'
                            }
                          >
                            {je.status}
                          </Tag>
                        </td>
                        <td>
                          {je.status === 'draft' && (
                            <Button
                              size="mini"
                              type="primary"
                              status="success"
                              loading={busy}
                              onClick={() => void handlePost(je)}
                            >
                              Ghi sổ (Post)
                            </Button>
                          )}
                          {je.status === 'posted' && (
                            <Button
                              size="mini"
                              status="danger"
                              loading={busy}
                              onClick={() => {
                                setReverseTarget(je);
                                setReversalDate('');
                                setReverseReason('');
                                setFeedback(null);
                              }}
                            >
                              Đảo bút toán
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Tabs.TabPane>

            <Tabs.TabPane key="trial-balance" title="Bảng cân đối phát sinh">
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
            </Tabs.TabPane>

            <Tabs.TabPane key="ledger" title="Sổ cái tài khoản">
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
            </Tabs.TabPane>
          </Tabs>
        </>
      )}
    </div>
  );
}

