import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Spin, Tag } from '@arco-design/web-react';
import { useWorkbench } from '../WorkbenchContext';
import type { OutboxEvent } from '../types';

export function OutboxPanel() {
  const { health, authToken, principal, openSessionDialog } = useWorkbench();
  const [events, setEvents] = useState<OutboxEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const isAdmin = Boolean(
    health?.documents_enabled && authToken && principal?.roles.includes('admin')
  );

  const loadEvents = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/outbox?limit=50', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.message || `Không tải được outbox (HTTP ${res.status})`);
      }
      setEvents(body as OutboxEvent[]);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [authToken, isAdmin]);

  useEffect(() => {
    if (isAdmin) {
      void loadEvents();
    } else {
      setEvents([]);
    }
  }, [isAdmin, loadEvents]);

  return (
    <div className="panel">
      <div className="panel-header">
        <div>
          <h1 className="panel-h1">Transactional Outbox Inspector</h1>
          <p className="panel-subtitle">
            Nhật ký sự kiện bền vững ghi cùng giao dịch với thay đổi chứng từ (SPEC 003 / 008), cách
            ly theo tenant và chỉ hiển thị cho vai trò <code>admin</code>.
          </p>
        </div>
        <div className="panel-actions">
          <Button type="primary" size="small" disabled={!isAdmin} loading={loading} onClick={() => void loadEvents()}>
            Làm mới
          </Button>
        </div>
      </div>

      {!health?.documents_enabled ? (
        <Alert
          type="info"
          content="Document Engine chưa bật trên máy chủ. Cấu hình OVF_AUTH_SECRET và DATABASE_URL (hoặc OVF_DEV_MEMORY_STORE=1) để kích hoạt outbox."
        />
      ) : !isAdmin ? (
        <Alert
          type="warning"
          content="Cần đăng nhập bằng Bearer JWT có vai trò admin để xem sự kiện outbox của tenant."
          action={
            <Button size="mini" type="primary" onClick={openSessionDialog}>
              Đăng nhập JWT
            </Button>
          }
        />
      ) : (
        <>
          {error && <Alert type="error" className="panel-alert" content={error} />}
          {loading && events.length === 0 ? (
            <div className="panel-center">
              <Spin tip="Đang tải sự kiện outbox..." />
            </div>
          ) : (
            <div className="schema-table-wrap">
              <table className="schema-table">
                <caption>
                  50 sự kiện outbox gần nhất (Tenant: {principal?.tenant_id})
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Loại sự kiện</th>
                    <th scope="col">DocType</th>
                    <th scope="col">Phiên bản</th>
                    <th scope="col">Trạng thái gửi</th>
                    <th scope="col">Thời điểm</th>
                    <th scope="col">Payload</th>
                  </tr>
                </thead>
                <tbody>
                  {events.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="table-empty-cell">
                        Chưa có sự kiện outbox nào trong tenant này.
                      </td>
                    </tr>
                  ) : (
                    events.map((ev) => (
                      <tr key={ev.id}>
                        <td>
                          <Tag color="arcoblue" size="small">
                            {ev.event_type}
                          </Tag>
                        </td>
                        <td>
                          <code>
                            {ev.app}.{ev.doctype}
                          </code>
                        </td>
                        <td>
                          <code>v{ev.version}</code>
                        </td>
                        <td>
                          <Tag color={ev.dispatched_at ? 'green' : 'orange'} size="small">
                            {ev.dispatched_at ? 'dispatched' : 'pending'}
                          </Tag>
                        </td>
                        <td className="mono-muted">
                          {new Date(ev.created_at).toLocaleString('vi-VN')}
                        </td>
                        <td>
                          <code className="audit-json">{JSON.stringify(ev.payload)}</code>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
