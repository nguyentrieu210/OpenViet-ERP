import { useEffect, useRef, useState } from 'react';
import { Button } from '@arco-design/web-react';
import { useWorkbench } from '@openviet-framework/workbench';
import { Handwriting } from './Handwriting';

export function InkImage({ ink }: { ink: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current!.getContext('2d')!;
    const frame = ctx.createImageData(540, 180);
    const mask = atob(ink);
    for (let i = 0; i < mask.length; i++) {
      frame.data[i * 4] = 23;
      frame.data[i * 4 + 1] = 65;
      frame.data[i * 4 + 2] = 155;
      frame.data[i * 4 + 3] = mask.charCodeAt(i);
    }
    ctx.putImageData(frame, 0, 0);
  }, [ink]);
  return <canvas ref={canvas} width={540} height={180} aria-label="Nét ký của tôi" />;
}

interface Props {
  token: string;
  busy?: boolean;
  onChange?: (ink: string) => void;
}

export function PersonalInk({ token, busy, onChange }: Props) {
  const [saved, setSaved] = useState('');
  const [draft, setDraft] = useState('');
  const [usingSaved, setUsingSaved] = useState(false);
  const [working, setWorking] = useState(true);
  const [message, setMessage] = useState('');
  const [action, setAction] = useState<'PUT' | 'DELETE'>();
  const [available, setAvailable] = useState(false);
  const disabled = Boolean(busy || working);
  const ink = usingSaved ? saved : draft;
  useEffect(() => { onChange?.(working ? '' : ink); }, [ink, working, onChange]);

  async function request(method: 'GET' | 'PUT' | 'DELETE', signal?: AbortSignal) {
    setWorking(true);
    setMessage('');
    try {
      const response = await fetch('/api/erp/digital-office/me/signature', {
        method, cache: 'no-store', redirect: 'error', signal,
        headers: { Authorization: 'Bearer ' + token, ...(method === 'PUT' ? { 'Content-Type': 'application/json' } : {}) },
        body: method === 'PUT' ? JSON.stringify({ ink: draft }) : undefined,
      });
      if (!response.ok) throw Error();
      const data = await response.json();
      if (signal?.aborted) return;
      setSaved(data.ink ?? '');
      setUsingSaved(Boolean(data.ink));
      setDraft('');
      setAvailable(true);
      if (method !== 'GET') setMessage(data.ink ? 'Đã lưu mẫu chữ ký của bạn.' : 'Đã xóa mẫu chữ ký.');
    } catch {
      if (!signal?.aborted) setMessage('Không thể truy cập mẫu chữ ký. Kiểm tra kết nối và cấu hình ký nội bộ.');
    } finally {
      if (!signal?.aborted) { setWorking(false); setAction(undefined); }
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void request('GET', controller.signal);
    return () => controller.abort();
  }, [token]);

  return <div className="my-ink">
    {working && <p role="status">Đang xử lý mẫu chữ ký…</p>}
    {message && <p role="status">{message}</p>}
    {saved && <div className="ink-tools">
      <Button disabled={disabled} type={usingSaved ? 'primary' : 'secondary'} onClick={() => {
        setUsingSaved(true); setDraft(''); setAction(undefined); setMessage('');
      }}>Mẫu đã lưu</Button>
      <Button disabled={disabled} type={usingSaved ? 'secondary' : 'primary'} onClick={() => {
        setUsingSaved(false); setAction(undefined); setMessage('');
      }}>Ký mới</Button>
    </div>}
    {usingSaved ? <>
      <div className="ink-paper"><InkImage ink={saved} /></div>
      {!onChange && <Button status="danger" disabled={disabled} onClick={() => setAction('DELETE')}>Xóa mẫu</Button>}
    </> : !working && <>
      <Handwriting busy={disabled || Boolean(action)} onChange={setDraft} />
      <Button type={onChange ? 'secondary' : 'primary'} disabled={!available || disabled || !draft}
        onClick={() => saved ? setAction('PUT') : void request('PUT')}>
        {saved ? 'Thay mẫu đã lưu' : 'Lưu chữ ký của tôi'}
      </Button>
    </>}
    {action && <div className="ink-confirm">
      <p>{action === 'DELETE' ? 'Xóa mẫu chữ ký của bạn?' : 'Thay thế mẫu chữ ký đã lưu?'} Các bản đã ký vẫn giữ nguyên.</p>
      <Button disabled={disabled} status="danger" onClick={() => void request(action)}>Xác nhận</Button>
      <Button disabled={disabled} onClick={() => setAction(undefined)}>Giữ mẫu cũ</Button>
    </div>}
  </div>;
}

export function MySignaturePanel() {
  const { authToken, principal, workspaceActive } = useWorkbench();
  if (!authToken || !principal || workspaceActive === false) return null;
  return <section className="office-sign profile-panel">
    <h2>Chữ ký của tôi</h2>
    <p>Tài khoản <strong>{principal.user_id}</strong> · Mẫu này chỉ dùng trong tổ chức hiện tại.</p>
    <PersonalInk key={principal.tenant_id + ':' + principal.user_id} token={authToken} />
    <p>Khi ký văn bản đi, bạn có thể di chuyển và đổi kích thước mẫu trên trang PDF trước khi xác nhận.</p>
  </section>;
}
