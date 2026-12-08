import React, { useCallback, useEffect, useId, useState } from 'react';
import { Alert, Button, Spin, Tabs, Tag } from '@arco-design/web-react';
import { useWorkbench } from '@openviet-framework/workbench';
import type {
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
  const [postingDate, setPostingDate] = useState('2026-12-08');
  const [memo, setMemo] = useState('');
  const [currency, setCurrency] = useState('VND');
  const [lines, setLines] = useState<DraftLine[]>(DEFAULT_LINES);
  const [reverseTarget, setReverseTarget] = useState<JournalEntryRecord | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  // Trial Balance state
  const [asOf, setAsOf] = useState('');
  const [trialBalance, setTrialBalance] = useState<TrialBalanceReport | null>(null);

  const authHeaders = useCallback(
    () => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${authToken}`,
    }),
    [authToken]
  );

  const loadAccounts = useCallback(async () => {
    if (!canUse) return;
    const res = await fetch(
      `/api/accounting/accounts?company=${encodeURIComponent(company)}`,
      { headers: { Authorization: `Bearer ${authToken}` } }
    );
    if (res.ok) {
      setAccounts((await res.json()) as AccountRecord[]);
    }
  }, [authToken, canUse, company]);

  const loadJournals = useCallback(async () => {
    if (!canUse) return;
    const res = await fetch(
      `/api/accounting/journals?company=${encodeURIComponent(company)}`,
      { headers: { Authorization: `Bearer ${authToken}` } }
    );
    if (res.ok) {
      setJournals((await res.json()) as JournalEntryRecord[]);
    }
  }, [authToken, canUse, company]);

  const loadTrialBalance = useCallback(async () => {
    if (!canUse) return;
    const qs = new URLSearchParams({ company });
    if (asOf) qs.set('as_of', asOf);
    const res = await fetch(`/api/accounting/reports/trial-balance?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    if (res.ok) {
      setTrialBalance((await res.json()) as TrialBalanceReport);
    }
  }, [asOf, authToken, canUse, company]);

  useEffect(() => {
    if (!canUse) return;
    void loadAccounts();
    void loadJournals();
    void loadTrialBalance();
  }, [canUse, loadAccounts, loadJournals, loadTrialBalance]);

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
      await Promise.all([loadJournals(), loadTrialBalance()]);
    } catch (err) {
      setFeedback({ type: 'error', text: String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handleReverse(je: JournalEntryRecord) {
    if (!canUse || busy) return;
    if (!reverseReason.trim()) {
      setFeedback({ type: 'error', text: 'Vui lòng nhập lý do đảo bút toán.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/accounting/journals/${encodeURIComponent(je.id)}/reverse`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          company_code: company,
          expected_version: je.version,
          reversal_date: postingDate,
          reason: reverseReason.trim(),
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message || `HTTP ${res.status}`);
      setReverseTarget(null);
      setReverseReason('');
      setFeedback({
        type: 'success',
        text: `Đã tạo bút toán đảo ${body.reversal.entry_no} bù trừ cho ${je.entry_no}.`,
      });
      await Promise.all([loadJournals(), loadTrialBalance()]);
    } catch (err) {
      setFeedback({ type: 'error', text: String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handleExportCsv() {
    if (!canUse) return;
    const qs = new URLSearchParams({ company, format: 'csv' });
    if (asOf) qs.set('as_of', asOf);
    const res = await fetch(`/api/accounting/reports/trial-balance?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    if (!res.ok) {
      setFeedback({ type: 'error', text: `Xuất CSV thất bại (HTTP ${res.status})` });
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `trial-balance-${company}.csv`;
    a.click();
    URL.revokeObjectURL(url);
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
            onChange={(e) => setCompany(e.target.value)}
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
                    <input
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
                <div className="workflow-comment-bar no-print" style={{ marginBottom: 14 }}>
                  <span className="field-label">
                    Đảo bút toán <code>{reverseTarget.entry_no}</code>:
                  </span>
                  <input
                    className="control control-inline workflow-comment-input"
                    placeholder="Nhập lý do đảo bút toán..."
                    value={reverseReason}
                    onChange={(e) => setReverseReason(e.target.value)}
                  />
                  <Button
                    size="small"
                    status="danger"
                    type="primary"
                    loading={busy}
                    onClick={() => void handleReverse(reverseTarget)}
                  >
                    Xác nhận đảo sổ
                  </Button>
                  <Button size="small" onClick={() => setReverseTarget(null)}>
                    Hủy
                  </Button>
                </div>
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
                                setReverseReason('');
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
                  <Button size="small" onClick={() => void loadTrialBalance()}>
                    Cập nhật
                  </Button>
                </div>
                <div className="panel-actions">
                  <Button size="small" type="secondary" onClick={() => void handleExportCsv()}>
                    Xuất CSV
                  </Button>
                  <Button size="small" onClick={() => window.print()}>
                    In báo cáo
                  </Button>
                </div>
              </div>

              {!trialBalance ? (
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
                        <th scope="col">Tổng Nợ</th>
                        <th scope="col">Tổng Có</th>
                        <th scope="col">Số dư thuần</th>
                      </tr>
                    </thead>
                    <tbody>
                      {trialBalance.rows.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="table-empty-cell">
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
                            <td className="control-mono">{r.total_debit}</td>
                            <td className="control-mono">{r.total_credit}</td>
                            <td className="control-mono">{r.net_balance}</td>
                          </tr>
                        ))
                      )}
                      <tr>
                        <td colSpan={3}>
                          <strong>TỔNG CỘNG</strong>
                        </td>
                        <td className="control-mono">
                          <strong>{trialBalance.grand_debit}</strong>
                        </td>
                        <td className="control-mono">
                          <strong>{trialBalance.grand_credit}</strong>
                        </td>
                        <td className="control-mono">
                          <strong>0</strong>
                        </td>
                      </tr>
                    </tbody>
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

