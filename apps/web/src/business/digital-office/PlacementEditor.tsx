import { useEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import interact from 'interactjs';
import { InkImage } from './PersonalInk';

GlobalWorkerOptions.workerSrc = worker;
export type Placement = { page: number; width: number; x: number; y: number };
type Box = Omit<Placement, 'page'>;
const initial = { x: 0.59, y: 0.81, width: 0.31 };
const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max));
function fit({ x, y, width }: Box): Box {
  width = Math.max(0.12, Math.min(0.48, width));
  return { width, x: clamp(x, 1 - width), y: clamp(y, 0.91 - width * 210 / 297 / 3) };
}

interface Props {
  url: string;
  ink: string;
  busy: boolean;
  onPlace: (value?: Placement) => void;
}

export default function PlacementEditor({ url, ink, busy, onPlace }: Props) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(0);
  const [ready, setReady] = useState(0);
  const [box, setBox] = useState(initial);
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState(false);
  const sheet = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const mark = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    const load = getDocument({ url, disableWorkerRendering: true });
    void load.promise.then(doc => {
      if (active) { setPdf(doc); setPage(doc.numPages); }
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; void load.destroy(); };
  }, [url]);
  useEffect(() => {
    if (!pdf || !page) return;
    let active = true;
    let task: RenderTask | undefined;
    setReady(0);
    setError(false);
    void pdf.getPage(page).then(async source => {
      if (!active) return;
      const target = canvas.current!;
      const viewport = source.getViewport({ scale: 2.25 });
      target.width = Math.ceil(viewport.width);
      target.height = Math.ceil(viewport.height);
      task = source.render({ canvas: target, viewport });
      await task.promise;
      if (active) setReady(page);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; task?.cancel(); };
  }, [page, pdf]);

  const visible = Boolean(ink && page && ready === page);
  useEffect(() => {
    onPlace(visible ? { ...box, page } : undefined);
  }, [box, page, visible, onPlace]);

  useEffect(() => {
    if (!visible || busy) return;
    const node = mark.current!;
    const area = sheet.current!;
    const move = interact(node).draggable({
      ignoreFrom: '.ink-grip',
      listeners: { move: ({ dx, dy }: { dx: number; dy: number }) => {
        const rect = area.getBoundingClientRect();
        setBox(b => fit({ ...b, x: b.x + dx / rect.width, y: b.y + dy / rect.height }));
      } },
    });
    const grip = interact(node.querySelector<HTMLElement>('.ink-grip')!).draggable({
      listeners: { move: ({ dx }: { dx: number }) => {
        const delta = dx / area.getBoundingClientRect().width;
        setBox(b => fit({ ...b, width: b.width + delta }));
      } },
    });
    return () => { move.unset(); grip.unset(); };
  }, [visible, busy]);

  return <div className="place-editor">
    <div className="place-tools">
      <label>Trang ký <select aria-label="Trang ký" value={page} disabled={!pdf || busy}
        onChange={event => setPage(Number(event.target.value))}>
        {Array.from({ length: pdf?.numPages ?? 0 }, (_, i) =>
          <option key={i} value={i + 1}>{i + 1} / {pdf?.numPages}</option>)}
      </select></label>
      <button type="button" disabled={zoom === 1} aria-label="Thu nhỏ trang" onClick={() => setZoom(zoom - 0.5)}>−</button>
      <span>{zoom * 100}%</span>
      <button type="button" disabled={zoom === 3} aria-label="Phóng to trang" onClick={() => setZoom(zoom + 0.5)}>+</button>
    </div>
    {error && <p role="alert">Không mở được trang PDF. Hãy đóng và mở lại hồ sơ.</p>}
    <div className="page-well">
      <div style={{ width: zoom * 100 + '%' }}>
        <div ref={sheet} className="sign-sheet" style={{ maxWidth: zoom * 39 + 'dvh' }}
          onClick={event => {
            if (!visible || busy || mark.current?.contains(event.target as Node)) return;
            const r = event.currentTarget.getBoundingClientRect();
            const x = (event.clientX - r.left) / r.width, y = (event.clientY - r.top) / r.height;
            setBox(b => fit({ ...b, x: x - b.width / 2, y: y - b.width * 210 / 297 / 6 }));
          }}>
          <canvas ref={canvas} title="Bản PDF văn bản đi" style={{visibility: ready && ready === page ? 'visible' : 'hidden'}} />
          {visible && <div ref={mark} className="ink-position" role="group" tabIndex={0}
            aria-label="Di chuyển chữ ký" style={{ left: box.x * 100 + '%', top: box.y * 100 + '%', width: box.width * 100 + '%' }}
            onKeyDown={event => {
              if (busy || !['ArrowRight','ArrowLeft','ArrowDown','ArrowUp'].includes(event.key)) return;
              event.preventDefault();
              const step = event.shiftKey ? 0.02 : 0.004;
              const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
              const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
              setBox(b => fit({ ...b, x: b.x + dx, y: b.y + dy }));
            }}>
            <InkImage ink={ink} />
            <span className="ink-grip" title="Kéo để đổi kích thước" />
          </div>}
        </div>
      </div>
    </div>
    <div className="place-tools">
      <label>Kích thước <input type="range" aria-label="Kích thước chữ ký" min="12" max="48"
        value={Math.round(box.width * 100)} disabled={!visible || busy}
        onChange={event => setBox(fit({ ...box, width: Number(event.target.value) / 100 }))} /></label>
      <button type="button" disabled={!visible || busy} onClick={() => setBox(initial)}>Đặt lại</button>
    </div>
  </div>;
}
