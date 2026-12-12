import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@arco-design/web-react';
import { useWorkbench, type DocumentRecord } from '@openviet-framework/workbench';
import './signature.css';
import { PersonalInk } from './PersonalInk';
import type { Placement } from './PlacementEditor';
const PlacementEditor = lazy(() => import('./PlacementEditor'));

interface Receipt {
  snapshot: string;
  version: number;
  can_sign: boolean;
  payload?: string;
  proof?: { signed_at: string; pdf_sha256: string; signature: string; public_key: string };
}

function save(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.download = name;
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

async function digest(file: Blob) {
  const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

export function InternalSignature({ record }: { record: DocumentRecord }) {
  const { principal, authToken, workspaceActive } = useWorkbench();
  if (!principal || !authToken || workspaceActive === false || record.tenant_id !== principal.tenant_id ||
    record.app !== 'digital_office' || record.doctype !== 'OutgoingDocument' ||
    record.workflow_state !== 'approved' || record.status !== 'submitted') return null;
  return <SignatureButton key={principal.tenant_id + ':' + principal.user_id + ':' + record.id + ':' + record.version}
    record={record} token={authToken} />;
}

function SignatureButton({ record, token }: { record: DocumentRecord; token: string }) {
  const [receipt, setReceipt] = useState<Receipt>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [comparison, setComparison] = useState('');
  const [preview, setPreview] = useState('');
  const [ink, setInk] = useState('');
  const [placement, setPlacement] = useState<Placement>();
  const dialog = useRef<HTMLDialogElement>(null);
  const root = '/api/erp/digital-office/outgoing/' + record.id + '/versions/' + record.version;
  const filename = 'Van-ban-di-' + record.id + '-v' + record.version;
  const proof = receipt?.proof;

  async function request(path: string, body?: object, signal?: AbortSignal) {
    const response = await fetch(path, {
      method: body ? 'POST' : 'GET', cache: 'no-store', signal, redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
    });
    if (response.ok) return response;
    const code = (await response.json().catch(() => ({}))).error;
    throw Error(code === 'signature_mismatch' ? 'Không xác minh được chữ ký. Hãy kiểm tra nội dung, quyền và khóa của tổ chức.'
      : code === 'office_signing_not_configured' ? 'Máy chủ chưa cấu hình khóa ký nội bộ.'
      : response.status === 409 ? 'Văn bản đã thay đổi hoặc bị hủy. Hãy mở lại hồ sơ.'
      : response.status === 403 ? 'Tài khoản không đủ quyền thực hiện thao tác này.'
      : 'Không thể xử lý chữ ký. Vui lòng thử lại.');
  }

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setComparison('');
    setPlacement(undefined);
    setInk('');
    setPreview('');
    setReceipt(undefined);
    void request(root + '/signing-source', undefined, controller.signal)
      .then(result => result.json()).then(value => { if (!controller.signal.aborted) setReceipt(value); })
      .catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [root, token, open]);

  useEffect(() => {
    if (!open) return;
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, [open]);

  useEffect(() => {
    if (!open || !receipt) return;
    const controller = new AbortController();
    let url = '';
    setPreview('');
    async function load() {
      const response = proof
        ? await request(root + '/signed.pdf', undefined, controller.signal)
        : await request(root + '/preview.pdf', undefined, controller.signal);
      const pdf = await response.blob();
      if (pdf.type !== 'application/pdf' || (proof && await digest(pdf) !== proof.pdf_sha256)) {
        throw Error('Tệp trả về không khớp với hồ sơ.');
      }
      if (!controller.signal.aborted) {
        url = URL.createObjectURL(pdf);
        setPreview(url);
      }
    }
    void load().catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [open, receipt, root, token]);

  async function confirm() {
    if (!receipt?.can_sign || !preview || !ink || !placement || proof || busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await request(root + '/signing-source', { snapshot: receipt.snapshot, ink, placement });
      const signed: Receipt = await response.json();
      if (!signed.proof || signed.snapshot !== receipt.snapshot) throw Error('Cần kiểm tra lại hồ sơ.');
      setPreview('');
      setInk('');
      setReceipt(signed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể ký. Mở lại hồ sơ để kiểm tra.');
    } finally { setBusy(false); }
  }

  async function compare(file: File) {
    setComparison('');
    try {
      if (file.size > 8 * 1024 * 1024) throw Error();
      const latest: Receipt = await (await request(root + '/signing-source')).json();
      if (!latest.proof || latest.proof.signature !== proof?.signature) throw Error();
      setComparison(await digest(file) === latest.proof.pdf_sha256
        ? 'Tệp khớp với bản ký nội bộ.' : 'Tệp không khớp với bản ký nội bộ.');
    } catch { setComparison('Không thể đối chiếu. Kiểm tra hồ sơ và tệp PDF tối đa 8 MB.'); }
  }

  return <>
    <Button size="small" type={receipt?.can_sign && !proof ? 'primary' : 'secondary'} onClick={() => {
      setReceipt(undefined);
      setOpen(true);
    }}>
      {proof ? 'Đã ký nội bộ' : receipt?.can_sign ? 'Ký nội bộ' : 'Chữ ký nội bộ'}
    </Button>
    {open && createPortal(<dialog ref={dialog} className={receipt?.can_sign && !proof ? 'office-sign with-ink' : 'office-sign'} aria-label="Chữ ký nội bộ"
      onCancel={event => { event.preventDefault(); if (!busy) setOpen(false); }}>
      <header><h2>{proof ? 'Đã ký nội bộ' : 'Ký tay văn bản đi'}</h2>
        <Button disabled={busy} onClick={() => setOpen(false)}>Đóng</Button></header>
      <section>
        <strong>{String(record.data.document_no)} · {String(record.data.subject)}</strong>
        <p>Phiên bản {record.version} · Người duyệt {record.updated_by}</p>
        {error && <p role="alert">{error}</p>}
        {proof ? <>
          <p role="status">Đã xác minh bản ký · {new Date(proof.signed_at).toLocaleString('vi-VN')}</p>
          <p className="office-hash">SHA-256 · {proof.pdf_sha256}</p>
          <label>Đối chiếu PDF trên máy <input type="file" accept="application/pdf" onChange={event => {
            const file = event.target.files?.[0];
            if (file) void compare(file);
            event.target.value = '';
          }} /></label>
          {comparison && <p role="status">{comparison}</p>}
        </> : receipt && !receipt.can_sign && <p>Chưa ký. Chỉ tài khoản đã duyệt văn bản và còn quyền duyệt mới có thể ký.</p>}
        <div className="office-sign-content">
          {preview && receipt?.can_sign && !proof ?
            <Suspense fallback={<p>Đang mở trình ký…</p>}>
              <PlacementEditor key={preview} url={preview} busy={busy} ink={ink} onPlace={setPlacement} />
            </Suspense> :
            preview ? <iframe src={preview + '#toolbar=0&view=Fit'} title="Bản PDF văn bản đi" /> :
            !error && <p>Đang mở văn bản…</p>}
          {receipt?.can_sign && !proof && <div>
            <h3>Chữ ký của tôi</h3>
            <PersonalInk token={token} onChange={setInk} busy={busy} />
            <p className="place-tip">Chọn trang ký. Kéo chữ ký hoặc chạm vào vị trí muốn ký trên PDF. Kéo góc dưới bên phải để đổi kích thước.</p>
          </div>}
        </div>
      </section>
      <footer>
        {preview && <a href={preview} download={filename + (proof ? '-ky-noi-bo.pdf' : '-xem-truoc.pdf')}>
          {proof ? 'Tải PDF đã ký' : 'Tải bản xem trước'}</a>}
        {proof && <Button onClick={() => save(new Blob([JSON.stringify(receipt, null, 2)],
          { type: 'application/json' }), filename + '.json')}>Tải chữ ký rời</Button>}
        {receipt?.can_sign && !proof && <Button type="primary" loading={busy}
          disabled={!preview || !ink || !placement || Boolean(error)} onClick={() => void confirm()}>Xác nhận ký nội bộ</Button>}
      </footer>
    </dialog>, document.body)}
  </>;
}
