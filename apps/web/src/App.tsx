import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiUrl, WorkbenchApp } from '@openviet-framework/workbench';
import { appUrl, currentApp, ERP_WORKSPACES } from './business/catalog';
import { AppDirectory } from './business/AppDirectory';

export { ERP_WORKSPACES };

export function App() {
  const [enabled, setEnabled] = useState<typeof ERP_WORKSPACES>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const response = await fetch(apiUrl('/api/erp/apps'), { signal: controller.signal, cache: 'no-store' });
      if (!response.ok) throw Error('Cannot load ERP apps');
      const ids: unknown = await response.json();
      if (!Array.isArray(ids)) throw Error('Invalid ERP app catalog');
      const apps = ERP_WORKSPACES.filter(item => ids.includes(item.id));
      if (!apps.length) throw Error('No supported ERP apps');
      if (!controller.signal.aborted) setEnabled(apps);
    }
    void load().catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, []);
  const [app, setApp] = useState(currentApp);
  useEffect(() => {
    const restore = () => setApp(currentApp());
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);
  useEffect(() => {
    document.title = app && enabled?.includes(app) ? app.title + ' · OpenViet ERP' : 'OpenViet ERP';
  }, [app, enabled]);
  const navigate = useCallback((id?: string) => {
    const url = appUrl(id);
    if (url.href !== window.location.href) window.history.pushState(null, '', url);
    setApp(currentApp());
  }, []);
  const route = useMemo(() => ({ id: app && enabled?.includes(app) ? app.id : undefined, navigate }), [app, enabled, navigate]);

  if (error) return <main role="alert">Không tải được danh sách ứng dụng ERP. <button onClick={() => window.location.reload()}>Thử lại</button></main>;
  if (!enabled) return <main role="status">Đang tải ứng dụng ERP…</main>;

  return (
    <WorkbenchApp
      brandName="OpenViet ERP"
      brandSubtitle="Nghiệp vụ"
      overviewTitle="Ứng dụng ERP"
      workspaces={enabled}
      productHome={AppDirectory}
      productRoute={route}
    />
  );
}
