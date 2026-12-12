import { wasm } from './ink.generated.js';

type InkKernel = {
  memory: WebAssembly.Memory;
  frame(): number;
  mask(): number;
  extract(photo: number): number;
};

let kernel: InkKernel | undefined;

export function extractMask(pixels: Uint8ClampedArray, imported: boolean): string {
  if (pixels.length !== 540 * 180 * 4) throw new Error('Invalid signature frame');
  if (!kernel) {
    const bytes = Uint8Array.from(atob(wasm), c => c.charCodeAt(0));
    kernel = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports as unknown as InkKernel;
  }
  const frame = new Uint8Array(kernel.memory.buffer, kernel.frame(), pixels.length);
  const mask = new Uint8Array(kernel.memory.buffer, kernel.mask(), pixels.length / 4);
  try {
    frame.set(pixels);
    const ok = kernel.extract(Number(imported));
    if (imported) pixels.set(frame);
    if (!ok) return '';
    let binary = '';
    for (let i = 0; i < mask.length; i += 8192) {
      binary += String.fromCharCode(...mask.subarray(i, i + 8192));
    }
    return btoa(binary);
  } finally {
    frame.fill(0);
    mask.fill(0);
  }
}
