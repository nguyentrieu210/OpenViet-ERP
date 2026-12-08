import React, { useEffect, useState } from 'react';
import { Alert, Button, Tag, Typography } from '@arco-design/web-react';
import { useWorkbench } from '../WorkbenchContext';
import { panelIdForDocType } from '../registries';
import type { PluginManifestInfo } from '../types';

export function OverviewPanel() {
  const { metadata, commands, health, principal, openPalette, openSessionDialog } = useWorkbench();
  const [plugins, setPlugins] = useState<PluginManifestInfo[]>([]);
  const apps = metadata.getApps();
  const doctypes = metadata.getDocTypes();
  const standaloneDocTypes = doctypes.filter((d) => !d.is_child);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/plugins', { signal: controller.signal })
      .then((r) => (r.ok ? (r.json() as Promise<PluginManifestInfo[]>) : []))
      .then((list) => setPlugins(list))
      .catch(() => {});
    return () => controller.abort();
  }, []);

  return (
    <div className="panel">
      <div className="panel-header">
        <div>
          <h1 className="panel-h1">OpenVietERP Workbench</h1>
          <Typography.Paragraph className="panel-subtitle">
            Bộ ứng dụng ERP doanh nghiệp (Kế toán &amp; Sổ cái, Nhân sự HRM, Đề nghị thanh toán)
            xây dựng trên nền tảng OpenViet-Framework (Rust / Axum + Cedar + PostgreSQL RLS +
            React / Dockview).
          </Typography.Paragraph>
        </div>
        <div className="panel-actions">
          <Button type="primary" onClick={openPalette}>
            Bảng lệnh (Ctrl+K)
          </Button>
          <Button onClick={openSessionDialog}>
            {principal ? `Phiên: ${principal.user_id}` : 'Đăng nhập JWT'}
          </Button>
          <Button onClick={() => commands.execute('workbench:reset-layout')}>
            Đặt lại bố cục
          </Button>
        </div>
      </div>

      {health?.documents_enabled ? (
        <Alert
          type={principal ? 'success' : 'info'}
          className="panel-alert"
          content={
            principal
              ? `Document Engine đang hoạt động (${health.storage_backend}). Đã xác thực với ${principal.user_id} (${principal.roles.join(', ')}) thuộc tenant ${principal.tenant_id}.`
              : `Document Engine đang bật (${health.storage_backend}). Nhấn "Đăng nhập JWT" để nạp Bearer token và sử dụng Danh sách, Tạo/Sửa, Submit/Cancel và Audit trail.`
          }
        />
      ) : (
        <Alert
          type="info"
          className="panel-alert"
          content="Chế độ xem metadata & kiểm định stateless (SPEC 002 / 006 / 007). Để bật lưu trữ Document Engine có RLS & Cedar (SPEC 003 / 004 / 005), đặt OVF_AUTH_SECRET và DATABASE_URL khi chạy ovf-server."
        />
      )}

      <section className="overview-metrics" aria-label="Trạng thái hệ thống">
        <div className="metric-card">
          <span className="metric-label">Trạng thái API</span>
          <strong className="metric-value">
            {health ? `${health.status.toUpperCase()} · ${health.mode}` : 'Đang kết nối...'}
          </strong>
        </div>
        <div className="metric-card">
          <span className="metric-label">Xác thực / Lưu trữ</span>
          <strong className="metric-value">
            {health
              ? `${(health.auth_mode ?? 'disabled').toUpperCase()} · ${health.storage_backend.toUpperCase()}`
              : '...'}
          </strong>
        </div>
        <div className="metric-card">
          <span className="metric-label">Ứng dụng đã đăng ký</span>
          <strong className="metric-value">{apps.length}</strong>
        </div>
        <div className="metric-card">
          <span className="metric-label">DocType khả dụng</span>
          <strong className="metric-value">
            {standaloneDocTypes.length} (+{doctypes.length - standaloneDocTypes.length} child)
          </strong>
        </div>
      </section>

      {apps.map((app) => {
        const appDocTypes = metadata.getDocTypesByApp(app.id).filter((d) => !d.is_child);
        return (
          <section key={app.id} className="app-section">
            <div className="app-section-head">
              <h2 className="panel-h2">
                {app.label}{' '}
                <span className="mono-muted">
                  ({app.id} · v{app.version})
                </span>
              </h2>
              {app.description && <p className="section-desc">{app.description}</p>}
            </div>

            <div className="doctype-grid">
              {appDocTypes.map((doc) => (
                <article key={`${doc.app}.${doc.name}`} className="doctype-card">
                  <div className="doctype-card-top">
                    <div>
                      <h3 className="doctype-card-title">{doc.label}</h3>
                      <div className="mono-muted">
                        {doc.app}.{doc.name} · v{doc.version}
                      </div>
                    </div>
                    <Tag color={doc.is_submittable ? 'arcoblue' : 'gray'} size="small">
                      {doc.is_submittable ? 'Submittable' : 'Standard'}
                    </Tag>
                  </div>
                  {doc.description && <p className="doctype-card-desc">{doc.description}</p>}
                  <div className="doctype-card-footer">
                    <span className="mono-muted">{doc.fields.length} trường</span>
                    <Button
                      size="small"
                      type="secondary"
                      onClick={() => commands.execute(panelIdForDocType(doc.app, doc.name))}
                    >
                      Mở DocType
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        );
      })}

      {plugins.length > 0 && (
        <section className="app-section">
          <div className="app-section-head">
            <h2 className="panel-h2">
              Wasmtime Plugins <span className="mono-muted">(SPEC 019 sandbox)</span>
            </h2>
          </div>
          <div className="doctype-grid">
            {plugins.map((p) => (
              <article key={p.id} className="doctype-card">
                <div className="doctype-card-top">
                  <div>
                    <h3 className="doctype-card-title">{p.label}</h3>
                    <div className="mono-muted">
                      {p.id} · v{p.version}
                    </div>
                  </div>
                  <Tag color="purple" size="small">
                    Wasm
                  </Tag>
                </div>
                {p.description && <p className="doctype-card-desc">{p.description}</p>}
                <div className="doctype-card-footer">
                  <span className="mono-muted">
                    caps: {p.capabilities.join(', ')}
                  </span>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
