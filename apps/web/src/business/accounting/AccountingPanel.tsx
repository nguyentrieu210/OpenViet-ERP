import React, { useCallback, useEffect, useId, useState } from 'react';
import { Alert, Button, Tag } from '@arco-design/web-react';
import { useWorkbench } from '@openviet-framework/workbench';
import { useAccountingReports } from './useAccountingReports';
import type {
  AccountRecord,
  AccountType,
  JournalEntryRecord,
} from './types';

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

type View = 'accounts' | 'journals' | 'trial-balance' | 'ledger';
type AccountingViews = { toolbar: React.ReactNode; pages: Record<View, React.ReactNode> };
const AccountingContext = React.createContext<AccountingViews | null>(null);

export function AccountingToolbar() {
  return <>{React.useContext(AccountingContext)?.toolbar}</>;
}

export function AccountingPanel({ view }: { view: View }) {
  const views = React.useContext(AccountingContext);
  return <div className="panel">{views?.pages[view]}</div>;
}

// All four movable panels use the same company, drafts and report revision.
export function AccountingProvider({ children }: React.PropsWithChildren) {
  const { health, authToken, principal, openSessionDialog } = useWorkbench();
  const baseId = useId();
  const canUse = Boolean(health?.documents_enabled && authToken && principal);

  const [company, setCompany] = useState('OVF-VN');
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

  const { reportPages, refreshReports, clearLedgerAccount } = useAccountingReports({
    baseId, company, accounts, token: canUse ? authToken : '',
    onError: (text) => setFeedback({ type: 'error', text }),
  });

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

  const toolbar = <>
    <strong>Kế toán & Sổ cái</strong>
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
          clearLedgerAccount();
          clearReversal();
          setFeedback(null);
        }}
      />
    </div>
    {feedback && <Alert type={feedback.type} className="panel-alert no-print" content={feedback.text} />}
  </>;
  const login = (
        <Alert
          type="info"
          content="Đăng nhập để sử dụng kế toán. Nếu tính năng chưa được bật, hãy liên hệ quản trị viên."
          action={
            health?.documents_enabled ? (
              <Button size="mini" type="primary" onClick={openSessionDialog}>
                Đăng nhập
              </Button>
            ) : undefined
          }
        />
  );
  const pages: Record<View, React.ReactNode> = !canUse ? {
    accounts: login, journals: login, 'trial-balance': login, ledger: login,
  } : {
    'accounts': <>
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
    </>,

    'journals': <>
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
    </>,

    ...reportPages,
  };

  return <AccountingContext.Provider value={{ toolbar, pages }}>{children}</AccountingContext.Provider>;
}
