import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Spin } from '@arco-design/web-react';
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
} from 'dockview-react';
import { WorkbenchContext } from './WorkbenchContext';
import { AccountingPanel } from './components/AccountingPanel';
import { CommandPalette } from './components/CommandPalette';
import { DocTypePanel } from './components/DocTypePanel';
import { OutboxPanel } from './components/OutboxPanel';
import { OverviewPanel } from './components/OverviewPanel';
import { SessionDialog } from './components/SessionDialog';
import { clearPersistedLayout, loadPersistedLayout, savePersistedLayout } from './layout';
import {
  CommandRegistry,
  MetadataRegistry,
  normalizeSearchText,
  panelIdForDocType,
} from './registries';
import type { AppManifest, HealthInfo, PrincipalInfo, RegisteredDocType } from './types';

const WORKSPACE_ID = 'default';
const USER_ID = 'dev-local';
const SESSION_TOKEN_KEY = 'ovf:session:token';
const KNOWN_COMPONENTS = new Set(['overview', 'doctype', 'outbox', 'accounting']);

// Module-level stable component map prevents Dockview from remounting panels on parent re-renders.
const PANEL_COMPONENTS = {
  overview: OverviewPanel,
  doctype: DocTypePanel,
  outbox: OutboxPanel,
  accounting: AccountingPanel,
};

function readStoredToken(): string {
  try {
    return window.sessionStorage.getItem(SESSION_TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

export function App() {
  const dockRef = useRef<DockviewApi | null>(null);
  const [apps, setApps] = useState<AppManifest[]>([]);
  const [doctypes, setDoctypes] = useState<RegisteredDocType[]>([]);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [bootError, setBootError] = useState('');
  const [loading, setLoading] = useState(true);

  const [authToken, setAuthToken] = useState<string>(() => readStoredToken());
  const [principal, setPrincipal] = useState<PrincipalInfo | null>(null);
  const [authError, setAuthError] = useState('');

  const [activePanelId, setActivePanelId] = useState<string | null>('overview');
  const [sidebarQuery, setSidebarQuery] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sessionOpen, setSessionOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const applyToken = useCallback((token: string) => {
    setAuthToken(token);
    setAuthError('');
    try {
      if (token) {
        window.sessionStorage.setItem(SESSION_TOKEN_KEY, token);
      } else {
        window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
      }
    } catch {
      // Ignore storage errors gracefully.
    }
  }, []);

  const clearToken = useCallback(() => {
    applyToken('');
    setPrincipal(null);
    setAuthError('');
  }, [applyToken]);

  // Verify Bearer token with /api/auth/me when documents API is active
  useEffect(() => {
    if (!health?.documents_enabled || !authToken) {
      setPrincipal(null);
      setAuthError('');
      return;
    }
    const controller = new AbortController();
    fetch('/api/auth/me', {
      signal: controller.signal,
      headers: { Authorization: `Bearer ${authToken}` },
    })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) {
          throw new Error(body.message || `Xác thực token thất bại (HTTP ${res.status})`);
        }
        return body as PrincipalInfo;
      })
      .then((info) => {
        setPrincipal(info);
        setAuthError('');
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setPrincipal(null);
          setAuthError(String(err));
        }
      });
    return () => controller.abort();
  }, [health?.documents_enabled, authToken]);

  const openOverview = useCallback(() => {
    const dock = dockRef.current;
    if (!dock) return;
    const existing = dock.getPanel('overview');
    if (existing) {
      existing.api.setActive();
    } else {
      dock.addPanel({
        id: 'overview',
        title: 'Tổng quan',
        component: 'overview',
      });
    }
    setActivePanelId('overview');
    setMobileNavOpen(false);
  }, []);

  const openAccounting = useCallback(() => {
    const dock = dockRef.current;
    if (!dock) return;
    const existing = dock.getPanel('accounting');
    if (existing) {
      existing.api.setActive();
    } else {
      dock.addPanel({
        id: 'accounting',
        title: 'Kế toán & Sổ cái',
        component: 'accounting',
      });
    }
    setActivePanelId('accounting');
    setMobileNavOpen(false);
  }, []);

  const openOutbox = useCallback(() => {
    const dock = dockRef.current;
    if (!dock) return;
    const existing = dock.getPanel('outbox');
    if (existing) {
      existing.api.setActive();
    } else {
      dock.addPanel({
        id: 'outbox',
        title: 'Outbox Events',
        component: 'outbox',
      });
    }
    setActivePanelId('outbox');
    setMobileNavOpen(false);
  }, []);

  const openDocType = useCallback((doc: RegisteredDocType) => {
    const dock = dockRef.current;
    if (!dock) return;
    const id = panelIdForDocType(doc.app, doc.name);
    const existing = dock.getPanel(id);
    if (existing) {
      existing.api.setActive();
    } else {
      dock.addPanel({
        id,
        title: doc.label,
        component: 'doctype',
        params: { app: doc.app, name: doc.name },
      });
    }
    setActivePanelId(id);
    setMobileNavOpen(false);
  }, []);

  const resetLayout = useCallback(() => {
    clearPersistedLayout(WORKSPACE_ID, USER_ID);
    const dock = dockRef.current;
    if (!dock) return;
    dock.clear();
    dock.addPanel({
      id: 'overview',
      title: 'Tổng quan',
      component: 'overview',
    });
    setActivePanelId('overview');
    setMobileNavOpen(false);
  }, []);

  // Load metadata catalog & health from server
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetch('/api/health', { signal: controller.signal }).then((r) => {
        if (!r.ok) throw new Error(`API health lỗi (HTTP ${r.status})`);
        return r.json() as Promise<HealthInfo>;
      }),
      fetch('/api/apps', { signal: controller.signal }).then((r) => {
        if (!r.ok) throw new Error(`Không tải được danh sách ứng dụng (HTTP ${r.status})`);
        return r.json() as Promise<AppManifest[]>;
      }),
      fetch('/api/doctypes', { signal: controller.signal }).then((r) => {
        if (!r.ok) throw new Error(`Không tải được danh sách DocType (HTTP ${r.status})`);
        return r.json() as Promise<RegisteredDocType[]>;
      }),
    ])
      .then(([healthData, appsData, doctypesData]) => {
        setHealth(healthData);
        setApps(appsData);
        setDoctypes(doctypesData);
        setLoading(false);
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setBootError(String(err));
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, []);

  const metadata = useMemo(() => new MetadataRegistry(apps, doctypes), [apps, doctypes]);

  const commands = useMemo(() => {
    const reg = new CommandRegistry();
    reg.register({
      id: 'nav:overview',
      title: 'Tổng quan Workbench',
      subtitle: 'Trang chủ hệ thống và danh mục phân hệ',
      group: 'Điều hướng',
      keywords: ['overview', 'home', 'tong quan', 'dashboard'],
      run: openOverview,
    });
    for (const doc of doctypes) {
      if (doc.is_child) continue;
      const appInfo = apps.find((a) => a.id === doc.app);
      reg.register({
        id: panelIdForDocType(doc.app, doc.name),
        title: doc.label,
        subtitle: `${doc.app}.${doc.name}${doc.description ? ` — ${doc.description}` : ''}`,
        group: appInfo?.label ?? doc.app,
        keywords: [
          doc.app,
          doc.name,
          doc.label,
          appInfo?.label ?? '',
          doc.is_submittable ? 'submittable' : 'standard',
        ],
        run: () => openDocType(doc),
      });
    }
    reg.register({
      id: 'module:accounting',
      title: 'Kế toán & Sổ cái (SPEC 009/010)',
      subtitle: 'Hệ thống tài khoản, bút toán kép, đảo sổ và bảng cân đối phát sinh',
      group: 'Phân hệ chuyên sâu',
      keywords: ['accounting', 'ke toan', 'so cai', 'journal', 'trial balance', 'gl'],
      run: openAccounting,
    });
    reg.register({
      id: 'workbench:outbox',
      title: 'Outbox Events Inspector',
      subtitle: 'Xem các sự kiện transactional outbox của tenant (yêu cầu admin)',
      group: 'Workbench',
      keywords: ['outbox', 'events', 'su kien', 'queue', 'audit'],
      run: openOutbox,
    });
    reg.register({
      id: 'workbench:session',
      title: 'Phiên xác thực (Bearer JWT)',
      subtitle: 'Đăng nhập hoặc thay đổi token để dùng Document Engine',
      group: 'Workbench',
      keywords: ['auth', 'jwt', 'token', 'login', 'session', 'dang nhap'],
      run: () => setSessionOpen(true),
    });
    reg.register({
      id: 'workbench:reset-layout',
      title: 'Đặt lại bố cục Workbench',
      subtitle: 'Xóa trạng thái tab đã lưu và quay về bố cục mặc định',
      group: 'Workbench',
      keywords: ['reset', 'layout', 'bo cuc', 'mac dinh'],
      run: resetLayout,
    });
    return reg;
  }, [apps, doctypes, openAccounting, openDocType, openOutbox, openOverview, resetLayout]);

  // Global Ctrl+K / Cmd+K shortcut for command palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Keep page <title> synchronized with active tab
  useEffect(() => {
    if (!activePanelId || activePanelId === 'overview') {
      document.title = 'Tổng quan | OpenVietERP';
      return;
    }
    if (activePanelId === 'outbox') {
      document.title = 'Outbox Events | OpenVietERP';
      return;
    }
    if (activePanelId === 'accounting') {
      document.title = 'Kế toán & Sổ cái | OpenVietERP';
      return;
    }
    const parts = activePanelId.split(':');
    if (parts[0] === 'doctype' && parts.length === 3) {
      const found = metadata.getDocType(parts[1], parts[2]);
      document.title = `${found?.label ?? parts[2]} | OpenVietERP`;
    }
  }, [activePanelId, metadata]);

  const disposablesRef = useRef<Array<{ dispose: () => void }>>([]);

  useEffect(() => {
    return () => {
      for (const d of disposablesRef.current) {
        d.dispose();
      }
      disposablesRef.current = [];
    };
  }, []);

  const handleDockReady = useCallback((event: DockviewReadyEvent) => {
    const dock = event.api;
    dockRef.current = dock;

    let restored = false;
    const saved = loadPersistedLayout(WORKSPACE_ID, USER_ID, KNOWN_COMPONENTS);
    if (saved) {
      try {
        dock.fromJSON(saved);
        restored = dock.panels.length > 0;
      } catch {
        clearPersistedLayout(WORKSPACE_ID, USER_ID);
        dock.clear();
      }
    }

    if (!restored) {
      dock.addPanel({
        id: 'overview',
        title: 'Tổng quan',
        component: 'overview',
      });
    }

    setActivePanelId(dock.activePanel?.id ?? 'overview');

    let timer: number | undefined;
    const layoutDisposable = dock.onDidLayoutChange(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (dock.panels.length > 0) {
          savePersistedLayout(WORKSPACE_ID, USER_ID, dock.toJSON());
        }
      }, 150);
    });

    const activeDisposable = dock.onDidActivePanelChange(() => {
      setActivePanelId(dock.activePanel?.id ?? null);
    });

    disposablesRef.current = [
      layoutDisposable,
      activeDisposable,
      { dispose: () => window.clearTimeout(timer) },
    ];
  }, []);

  const filteredApps = useMemo(() => {
    const needle = normalizeSearchText(sidebarQuery);
    return apps
      .map((app) => {
        const docs = metadata
          .getDocTypesByApp(app.id)
          .filter((doc) => !doc.is_child)
          .filter((doc) => {
          if (!needle) return true;
          const hay = normalizeSearchText(`${app.label} ${app.id} ${doc.label} ${doc.name}`);
          return hay.includes(needle);
        });
        return { app, docs };
      })
      .filter((entry) => entry.docs.length > 0 || !needle);
  }, [apps, metadata, sidebarQuery]);

  const contextValue = useMemo(
    () => ({
      metadata,
      commands,
      health,
      activePanelId,
      authToken,
      principal,
      authError,
      openPalette: () => setPaletteOpen(true),
      openSessionDialog: () => setSessionOpen(true),
    }),
    [metadata, commands, health, activePanelId, authToken, principal, authError]
  );

  return (
    <WorkbenchContext.Provider value={contextValue}>
      <div className="shell">
        <a href="#workbench-main" className="skip-link visually-hidden">
          Chuyển tới không gian làm việc
        </a>

        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="mobile-nav-toggle"
              aria-expanded={mobileNavOpen}
              aria-controls="workbench-nav"
              onClick={() => setMobileNavOpen((prev) => !prev)}
            >
              Menu
            </button>
            <strong className="brand">OpenVietERP</strong>
            <span className="brand-meta">
              ERP Suite · OpenViet-Framework · {health ? health.mode.toUpperCase() : 'DEV'}
            </span>
          </div>

          <div className="topbar-actions">
            <button
              type="button"
              className="palette-trigger"
              onClick={() => setPaletteOpen(true)}
            >
              <span>Tìm DocType hoặc lệnh...</span>
              <kbd className="kbd kbd-dark">Ctrl+K</kbd>
            </button>
            <button
              type="button"
              className={principal ? 'session-pill is-authenticated' : 'session-pill'}
              onClick={() => setSessionOpen(true)}
            >
              {principal
                ? `${principal.user_id} (${principal.roles[0]})`
                : health?.documents_enabled
                  ? 'Đăng nhập JWT'
                  : 'Metadata Only'}
            </button>
            <Button
              size="small"
              type="outline"
              className="topbar-reset-btn"
              onClick={() => commands.execute('workbench:reset-layout')}
            >
              Đặt lại bố cục
            </Button>
          </div>
        </header>

        <div className="body">
          <nav
            id="workbench-nav"
            aria-label="Phân hệ và DocType"
            className={mobileNavOpen ? 'sidebar is-open' : 'sidebar'}
          >
            <search className="sidebar-search">
              <label htmlFor="sidebar-filter" className="visually-hidden">
                Lọc DocType trong thanh điều hướng
              </label>
              <input
                id="sidebar-filter"
                type="search"
                className="sidebar-filter-input"
                value={sidebarQuery}
                onChange={(e) => setSidebarQuery(e.target.value)}
                placeholder="Lọc nhanh..."
                autoComplete="off"
                spellCheck={false}
              />
            </search>

            <div className="nav-section">
              <div className="caption">KHÔNG GIAN</div>
              <button
                type="button"
                className={activePanelId === 'overview' ? 'nav-btn is-active' : 'nav-btn'}
                aria-current={activePanelId === 'overview' ? 'page' : undefined}
                onClick={() => commands.execute('nav:overview')}
              >
                Tổng quan
              </button>
              <button
                type="button"
                className={activePanelId === 'accounting' ? 'nav-btn is-active' : 'nav-btn'}
                aria-current={activePanelId === 'accounting' ? 'page' : undefined}
                onClick={() => commands.execute('module:accounting')}
              >
                <span className="nav-btn-label">Kế toán & Sổ cái</span>
                <span className="nav-badge">GL</span>
              </button>
              <button
                type="button"
                className={activePanelId === 'outbox' ? 'nav-btn is-active' : 'nav-btn'}
                aria-current={activePanelId === 'outbox' ? 'page' : undefined}
                onClick={() => commands.execute('workbench:outbox')}
              >
                <span className="nav-btn-label">Outbox Events</span>
                <span className="nav-badge">Admin</span>
              </button>
            </div>

            {loading && (
              <div className="sidebar-status">
                <Spin size={16} /> <span>Đang nạp metadata...</span>
              </div>
            )}

            {bootError && (
              <div className="sidebar-status">
                <Alert type="error" content={bootError} />
              </div>
            )}

            {filteredApps.map(({ app, docs }) => (
              <div key={app.id} className="nav-section">
                <div className="caption">
                  {app.label} <span className="caption-meta">({docs.length})</span>
                </div>
                <ul className="nav-list">
                  {docs.map((doc) => {
                    const id = panelIdForDocType(doc.app, doc.name);
                    const isActive = activePanelId === id;
                    return (
                      <li key={id}>
                        <button
                          type="button"
                          className={isActive ? 'nav-btn is-active' : 'nav-btn'}
                          aria-current={isActive ? 'page' : undefined}
                          onClick={() => commands.execute(id)}
                        >
                          <span className="nav-btn-label">{doc.label}</span>
                          {doc.is_submittable && (
                            <span className="nav-badge" title="Chứng từ có quy trình Submit">
                              Sub
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </nav>

          <main id="workbench-main" className="workspace" tabIndex={-1}>
            <DockviewReact
              className="dockview-theme-light"
              components={PANEL_COMPONENTS}
              onReady={handleDockReady}
            />
          </main>
        </div>

        <footer className="statusbar">
          <span>
            OpenVietERP (powered by OpenViet-Framework) · {apps.length} phân hệ · {doctypes.length} DocType
          </span>
          <span>
            Document Engine: {health ? health.storage_backend : '...'}
            {principal ? ` · ${principal.user_id} @ ${principal.tenant_id.slice(0, 8)}` : ''}
          </span>
        </footer>

        <CommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          commands={commands}
        />

        <SessionDialog
          open={sessionOpen}
          onClose={() => setSessionOpen(false)}
          documentsEnabled={Boolean(health?.documents_enabled)}
          storageBackend={health?.storage_backend ?? 'disabled'}
          currentToken={authToken}
          principal={principal}
          authError={authError}
          onApplyToken={applyToken}
          onClearToken={clearToken}
        />
      </div>
    </WorkbenchContext.Provider>
  );
}
