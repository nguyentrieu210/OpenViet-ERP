import React, { useEffect, useId, useRef, useState } from 'react';
import { Alert, Button, Tag } from '@arco-design/web-react';
import type { PrincipalInfo } from '../types';

interface SessionDialogProps {
  open: boolean;
  onClose: () => void;
  documentsEnabled: boolean;
  storageBackend: string;
  currentToken: string;
  principal: PrincipalInfo | null;
  authError: string;
  onApplyToken: (token: string) => void;
  onClearToken: () => void;
}

export function SessionDialog({
  open,
  onClose,
  documentsEnabled,
  storageBackend,
  currentToken,
  principal,
  authError,
  onApplyToken,
  onClearToken,
}: SessionDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const inputId = useId();
  const [draftToken, setDraftToken] = useState(currentToken);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setDraftToken(currentToken);
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open, currentToken]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dialog.close();
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const cleaned = draftToken.trim().replace(/^Bearer\s+/i, '');
    onApplyToken(cleaned);
  }

  return (
    <dialog
      ref={dialogRef}
      className="command-dialog session-dialog"
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) {
          dialogRef.current.returnValue = '';
        }
        onClose();
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="command-dialog-header">
        <h1 id={titleId} className="command-dialog-title">
          Phiên xác thực (Bearer JWT)
        </h1>
        <button
          type="button"
          className="command-close-btn"
          onClick={() => dialogRef.current?.close()}
        >
          Đóng (Esc)
        </button>
      </div>

      <div className="session-dialog-body">
        {!documentsEnabled && (
          <Alert
            type="warning"
            className="panel-alert"
            title="Document Engine chưa bật trên máy chủ"
            content="Cấu hình OVF_AUTH_SECRET (>= 32 byte) và DATABASE_URL (hoặc OVF_DEV_MEMORY_STORE=1 cho dev cục bộ) khi khởi chạy ovf-server để bật CRUD."
          />
        )}

        {documentsEnabled && (
          <Alert
            type="info"
            className="panel-alert"
            content={`Backend lưu trữ hiện tại: ${storageBackend}. Token chỉ lưu trong sessionStorage của tab trình duyệt và luôn được xác minh chữ ký + Cedar policy phía máy chủ.`}
          />
        )}

        {principal && (
          <div className="session-summary">
            <div>
              <strong>Người dùng:</strong> <code>{principal.user_id}</code>
            </div>
            <div>
              <strong>Tenant:</strong> <code>{principal.tenant_id}</code>
            </div>
            <div className="session-roles">
              <strong>Vai trò:</strong>{' '}
              {principal.roles.map((r) => (
                <Tag key={r} color="arcoblue" size="small">
                  {r}
                </Tag>
              ))}
            </div>
          </div>
        )}

        {authError && <Alert type="error" className="panel-alert" content={authError} />}

        <form onSubmit={handleSubmit} className="session-form">
          <div className="field-group">
            <label htmlFor={inputId} className="field-label">
              Bearer JWT Token
            </label>
            <textarea
              id={inputId}
              className="control control-mono"
              rows={3}
              value={draftToken}
              onChange={(e) => setDraftToken(e.target.value)}
              placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
              autoComplete="off"
              spellCheck={false}
            />
          </div>

          <div className="form-actions">
            <Button htmlType="submit" type="primary" disabled={!documentsEnabled}>
              Xác minh & Áp dụng
            </Button>
            {currentToken && (
              <Button
                htmlType="button"
                status="danger"
                onClick={() => {
                  setDraftToken('');
                  onClearToken();
                }}
              >
                Đăng xuất phiên
              </Button>
            )}
          </div>
        </form>

        <details className="payload-preview">
          <summary>Lệnh tạo JWT phát triển bằng ovf-cli</summary>
          <pre>{`cargo run -p ovf-engine --bin ovf-cli -- mint-token 11111111-1111-4111-8111-111111111111 alice admin`}</pre>
        </details>
      </div>
    </dialog>
  );
}
