import './gis-expense.css';
import React, { useEffect, useState } from 'react';
import { Alert, Button } from '@arco-design/web-react';
import { useWorkbench, type ListResult } from '@openviet-framework/workbench';

interface ProjectReference {
  version: 1;
  organization_id: string;
  project_id: string;
}

interface ProjectOption {
  reference: ProjectReference;
  label: string;
}

interface LinkedProject {
  project: ProjectOption;
  open_url: string;
}

interface ReferenceView {
  expense_version: number;
  can_attach: boolean;
  project_options: ProjectOption[];
  linked: LinkedProject | null;
  linked_project_unavailable: boolean;
}

const PAGE_SIZE = 25;
const CLAIMS_PATH = '/api/docs/erp_core/ExpenseClaim';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HANDOFF_KEY = 'openviet-erp:gis-project-handoff';
const HANDOFF_MAX_AGE_MS = 10 * 60 * 1000;

function projectKey(reference: ProjectReference): string {
  return reference.organization_id + '/' + reference.project_id;
}

function projectHint(): string | null {
  if (typeof window === 'undefined' || window.location.pathname !== '/') return null;
  const search = new URLSearchParams(window.location.search);
  const organizations = search.getAll('ovg_org');
  const projects = search.getAll('ovg_project');
  if (organizations.length || projects.length) {
    const [organization] = organizations;
    const [project] = projects;
    const key = organizations.length === 1 && projects.length === 1 && UUID.test(organization) && UUID.test(project)
      ? organization.toLowerCase() + '/' + project.toLowerCase()
      : null;
    try {
      if (key) window.sessionStorage.setItem(HANDOFF_KEY, `${Date.now()}/${key}`);
      else window.sessionStorage.removeItem(HANDOFF_KEY);
    } catch {
      // A blocked storage policy still allows a handoff in the current page.
    }
    return key;
  }

  // Capture the hint before the Workbench completes PKCE and clears its callback URL.
  try {
    const saved = window.sessionStorage.getItem(HANDOFF_KEY);
    window.sessionStorage.removeItem(HANDOFF_KEY);
    if (!saved || !search.has('code') || !search.has('state')) return null;
    const [savedAt, organization, project, extra] = saved.split('/');
    const age = Date.now() - Number(savedAt);
    if (extra !== undefined || !UUID.test(organization) || !UUID.test(project) || !Number.isFinite(age) || age < 0 || age > HANDOFF_MAX_AGE_MS) {
      return null;
    }
    return organization.toLowerCase() + '/' + project.toLowerCase();
  } catch {
    return null;
  }
}

const landingProject = projectHint();

function referencePath(expenseId: string): string {
  return '/api/erp/expense-claims/' + encodeURIComponent(expenseId) + '/gis-reference';
}

async function request<T>(token: string, path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('Authorization', 'Bearer ' + token);
  const response = await fetch(path, { ...options, headers });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body && typeof body === 'object' && 'message' in body ? body.message : null;
    throw new Error(typeof message === 'string' ? message : 'HTTP ' + response.status);
  }
  return body as T;
}

function GisExpenseSession({ authToken }: { authToken: string }) {
  const [offset, setOffset] = useState(0);
  const [claims, setClaims] = useState<ListResult | null>(null);
  const [expenseId, setExpenseId] = useState('');
  const [view, setView] = useState<ReferenceView | null>(null);
  const [selectedProject, setSelectedProject] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [claimsError, setClaimsError] = useState('');
  const [referenceError, setReferenceError] = useState('');
  const [referenceRefresh, setReferenceRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setClaims(null);
    setClaimsError('');
    void request<ListResult>(
      authToken,
      CLAIMS_PATH + '?limit=' + PAGE_SIZE + '&offset=' + offset,
      { signal: controller.signal },
    ).then((result) => {
      if (!controller.signal.aborted) setClaims(result);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setClaimsError(String(error));
    });
    return () => controller.abort();
  }, [authToken, offset]);

  useEffect(() => {
    setView(null);
    setSelectedProject('');
    setReferenceError('');
    if (!expenseId) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    void request<ReferenceView>(authToken, referencePath(expenseId), { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setView(result);
        if (landingProject && result.project_options.some(({ reference }) => projectKey(reference) === landingProject)) {
          setSelectedProject(landingProject);
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setReferenceError(String(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [authToken, expenseId, referenceRefresh]);

  function selectPage(nextOffset: number) {
    setExpenseId('');
    setView(null);
    setOffset(nextOffset);
  }

  async function attach() {
    const project = view?.project_options.find(({ reference }) => projectKey(reference) === selectedProject);
    if (saving || !expenseId || !view?.can_attach || !project) return;
    if (!window.confirm('Gắn tham chiếu "' + project.label + '" cho phiếu đã chọn?')) return;
    setSaving(true);
    setReferenceError('');
    try {
      const linked = await request<LinkedProject>(authToken, referencePath(expenseId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expected_expense_version: view.expense_version, reference: project.reference }),
      });
      setView({ ...view, can_attach: false, project_options: [], linked });
      setSelectedProject('');
    } catch (error) {
      setReferenceError(String(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="erp-project-form" aria-label="Tham chiếu dự án GIS">
      {claimsError && <Alert type="error" content={claimsError} />}
      <div className="form-grid">
        <label>
          Phiếu đề nghị thanh toán
          <select
            className="control"
            value={expenseId}
            disabled={saving || !claims}
            onChange={(event) => {
              setView(null);
              setSelectedProject('');
              setExpenseId(event.target.value);
            }}
          >
            <option value="">{claims ? 'Chọn phiếu đã lưu' : 'Đang tải phiếu…'}</option>
            {claims?.items.map((claim) => (
              <option key={claim.id} value={claim.id}>
                {(claim.doc_no ?? claim.id) + ' · ' + claim.status}
              </option>
            ))}
          </select>
        </label>
      </div>
      {claims && claims.total > PAGE_SIZE && (
        <div className="panel-actions">
          <Button disabled={!offset || saving} onClick={() => selectPage(Math.max(0, offset - PAGE_SIZE))}>Trang trước</Button>
          <span>{offset + 1}–{Math.min(offset + PAGE_SIZE, claims.total)} / {claims.total}</span>
          <Button disabled={offset + PAGE_SIZE >= claims.total || saving} onClick={() => selectPage(offset + PAGE_SIZE)}>Trang sau</Button>
        </div>
      )}
      {claims?.total === 0 && <p>Chưa có phiếu đề nghị thanh toán trong phạm vi được phép xem.</p>}
      {loading && <p role="status">Đang kiểm tra phiếu và dự án được phép liên kết…</p>}
      {referenceError && (
        <div className="panel-actions">
          <Alert type="error" content={referenceError} />
          <Button onClick={() => setReferenceRefresh((n) => n + 1)}>Tải lại tham chiếu</Button>
        </div>
      )}
      {view?.linked && (
        <div>
          <a href={view.linked.open_url} target="_blank" rel="noopener noreferrer">
            Mở dự án {view.linked.project.label} trong OpenVietGIS
          </a>
          <p>OpenVietGIS sẽ kiểm tra quyền của bạn khi mở dự án.</p>
        </div>
      )}
      {view?.linked_project_unavailable && <Alert type="warning" content="Tham chiếu đã lưu không còn trong danh mục dự án hiện hành." />}
      {view?.can_attach && (
        <div className="form-grid">
          <label>
            Dự án GIS
            <select className="control" value={selectedProject} disabled={saving} onChange={(event) => setSelectedProject(event.target.value)}>
              <option value="">Chọn dự án</option>
              {view.project_options.map((project) => (
                <option key={projectKey(project.reference)} value={projectKey(project.reference)}>{project.label}</option>
              ))}
            </select>
          </label>
          <div className="panel-actions">
            <Button type="primary" disabled={!selectedProject} loading={saving} onClick={() => void attach()}>Gắn tham chiếu</Button>
          </div>
        </div>
      )}
      {view && !view.linked && !view.linked_project_unavailable && !view.can_attach && (
        <p>Chưa có liên kết. Cần phiếu nháp có quyền cập nhật và dự án do quản trị viên cấu hình.</p>
      )}
    </section>
  );
}

export function GisExpensePanel() {
  const { authToken, principal, openSessionDialog } = useWorkbench();
  return (
    <div className="panel erp-expense">
      <header className="panel-header">
        <div>
          <h1 className="panel-h1">Chi khảo sát GIS</h1>
          <p className="panel-subtitle">Chọn phiếu đã lưu để xem hoặc liên kết dự án OpenVietGIS.</p>
        </div>
      </header>
      {!authToken || !principal
        ? <Button type="primary" onClick={openSessionDialog}>Đăng nhập để xem phiếu</Button>
        : <GisExpenseSession key={principal.tenant_id + '/' + principal.user_id} authToken={authToken} />}
    </div>
  );
}
