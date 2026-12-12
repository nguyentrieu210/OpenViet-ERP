import { useEffect, useRef, useState } from 'react';
import { Button } from '@arco-design/web-react';
import SignaturePad from 'signature_pad';

const width = 540;
const height = 180;
const blue = 'rgb(23,65,155)';

// The only data sent to the server is a fixed-size 8-bit coverage mask.
function encode(canvas: HTMLCanvasElement, imported: boolean) {
  const small = document.createElement('canvas');
  small.width = width;
  small.height = height;
  const ctx = small.getContext('2d')!;
  ctx.drawImage(canvas, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height);
  const data = pixels.data;
  let mask = '';
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (imported) {
      const light = Math.min(data[i], data[i + 1], data[i + 2]);
      const opacity = Math.min(1, Math.max(0, (230 - light) / 185));
      data[i + 3] = Math.round(data[i + 3] * opacity);
      data[i] = 23;
      data[i + 1] = 65;
      data[i + 2] = 155;
    }
    if (data[i + 3] >= 64) count++;
    mask += String.fromCharCode(data[i + 3]);
  }
  if (imported) {
    ctx.putImageData(pixels, 0, 0);
    const view = canvas.getContext('2d')!;
    view.save();
    view.resetTransform();
    view.clearRect(0, 0, canvas.width, canvas.height);
    view.drawImage(small, 0, 0, canvas.width, canvas.height);
    view.restore();
  }
  return count >= 90 && count <= width * height / 2 ? btoa(mask) : '';
}

export function Handwriting({ onChange, busy }: { onChange: (value: string) => void; busy: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pad = useRef<SignaturePad | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const [imported, setImported] = useState(false);
  const [loading, setLoading] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const [warning, setWarning] = useState('');

  function publish(photo: boolean) {
    const value = encode(canvas.current!, photo);
    onChange(value);
    setWarning(value ? '' : 'Nét ký quá nhỏ hoặc nền ảnh quá tối. Hãy ký lại hoặc chọn ảnh nền trắng.');
  }

  useEffect(() => {
    const target = canvas.current!;
    const pen = new SignaturePad(target, { penColor: blue, minWidth: 0.85, maxWidth: 2.5, minDistance: 1.5 });
    pad.current = pen;
    let prior = 0;
    function resize() {
      const size = target.getBoundingClientRect().width;
      if (!size || size === prior) return;
      const context = target.getContext('2d')!;
      context.setTransform(target.width / size, 0, 0, target.width / size, 0, 0);
      // Keep stroke coordinates consistent for undo after rotating a phone.
      if (prior) {
        const ratio = size / prior;
        for (const line of pen.toData()) {
          line.minWidth *= ratio;
          line.maxWidth *= ratio;
          for (const point of line.points) {
            point.x *= ratio;
            point.y *= ratio;
          }
        }
      }
      prior = size;
    }
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(target);
    pen.addEventListener('beginStroke', () => { resize(); onChange(''); });
    pen.addEventListener('endStroke', () => { setDrawn(true); publish(false); });
    return () => { observer.disconnect(); pen.off(); pad.current = null; };
  }, [onChange]);

  function clear() {
    const pen = pad.current!;
    pen.clear();
    if (imported) pen.on();
    setDrawn(false);
    setImported(false);
    setWarning('');
    onChange('');
  }

  async function upload(image: File) {
    const pen = pad.current!;
    clear();
    setLoading(true);
    pen.off();
    try {
      if (!['image/png', 'image/jpeg'].includes(image.type) || image.size > 4 * 1024 * 1024) throw Error();
      const bitmap = await createImageBitmap(image);
      try {
        if (pad.current !== pen) return;
        const view = canvas.current!.getContext('2d')!;
        const scale = Math.min((width - 12) / bitmap.width, (height - 12) / bitmap.height);
        const w = bitmap.width * scale, h = bitmap.height * scale;
        view.save();
        view.setTransform(2, 0, 0, 2, 0, 0);
        view.drawImage(bitmap, (width - w) / 2, (height - h) / 2, w, h);
        view.restore();
        setImported(true);
        publish(true);
      } finally { bitmap.close(); }
    } catch {
      if (pad.current === pen) {
        pen.on();
        setWarning('Chọn ảnh chữ ký PNG hoặc JPG tối đa 4 MB.');
      }
    } finally { setLoading(false); }
  }

  return <div className="ink-box">
    <div className="ink-tools">
      <strong>{imported ? 'Ảnh chữ ký' : 'Ký tay'}</strong>
      <Button size="small" disabled={busy || loading || !drawn} onClick={() => {
        const pen = pad.current!;
        const remaining = pen.toData().slice(0, -1);
        if (!remaining.length) return clear();
        pen.fromData(remaining);
        publish(false);
      }}>Hoàn tác</Button>
      <Button size="small" disabled={busy || loading} onClick={clear}>Xóa ký lại</Button>
    </div>
    <div className="ink-paper">
      <canvas width={width * 2} height={height * 2} ref={canvas} aria-label="Khung ký tay"
        style={{ pointerEvents: busy || loading || imported ? 'none' : 'auto' }} />
    </div>
    {warning && <p role="alert">{warning}</p>}
    <input ref={file} type="file" hidden accept="image/png,image/jpeg" aria-label="Ảnh chữ ký tay" onChange={event => {
      const image = event.target.files?.[0];
      event.target.value = '';
      if (image) void upload(image);
    }} />
    <Button onClick={() => file.current?.click()} disabled={busy || loading}>Chọn ảnh chữ ký</Button>
    <p>PNG hoặc JPG, tối đa 4 MB. Chọn ảnh đã cắt sát nét ký trên nền trắng hoặc trong suốt.</p>
  </div>;
}
