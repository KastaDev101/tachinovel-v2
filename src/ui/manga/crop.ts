/**
 * Crop Borders and the Auto background: a page is read once on a small copy (about 120 px wide, decoded and scaled by
 * createImageBitmap where the engine does that off the main thread), its uniform white or black margins found, and
 * the result cached per page. One page at a time, a frame apart, so scrolling never stutters. A page whose host
 * sends no CORS headers can't be read (tainted canvas): it is tried once more as a CORS copy, else it stays uncropped.
 * scanPixels is pure (unit tests).
 */

/** Margins to cut, as fractions of the page's width (l, r) and height (t, b). */
export interface Crop {
  l: number;
  t: number;
  r: number;
  b: number;
}
export interface PageScan {
  crop: Crop | null;
  /** The average colour of the page's outer edge (the Auto background). */
  edge: [number, number, number];
}

const lum = (r: number, g: number, b: number): number => 0.299 * r + 0.587 * g + 0.114 * b;

/**
 * Finds the uniform margins of an RGBA image (w × h). The margin colour is the average of the edge pixels that are
 * near-white (luma ≥ 200) or near-black (≤ 55), whichever there are more of, and they must be at least 40% of the
 * edge (a side the artwork touches simply isn't cut). A row or column is margin while at most 1% of its pixels are
 * off that colour. One sample is kept on each cut side (never too tight); nothing is cut when the content would be
 * under 30% of a side (a blank page) or every cut is under 1%.
 */
export function scanPixels(px: ArrayLike<number>, w: number, h: number): PageScan {
  const edgeIdx: number[] = [];
  for (let x = 0; x < w; x++) edgeIdx.push(x * 4, ((h - 1) * w + x) * 4);
  for (let y = 1; y < h - 1; y++) edgeIdx.push(y * w * 4, (y * w + w - 1) * 4);
  // [count, r, g, b] for all, near-white and near-black edge pixels.
  const all = [0, 0, 0, 0];
  const wh = [0, 0, 0, 0];
  const bl = [0, 0, 0, 0];
  for (const i of edgeIdx) {
    const r = px[i] as number;
    const g = px[i + 1] as number;
    const b = px[i + 2] as number;
    const l = lum(r, g, b);
    for (const acc of l >= 200 ? [all, wh] : l <= 55 ? [all, bl] : [all]) {
      acc[0] = (acc[0] as number) + 1;
      acc[1] = (acc[1] as number) + r;
      acc[2] = (acc[2] as number) + g;
      acc[3] = (acc[3] as number) + b;
    }
  }
  const avg = (a: number[]): [number, number, number] => [Math.round((a[1] as number) / (a[0] as number)), Math.round((a[2] as number) / (a[0] as number)), Math.round((a[3] as number) / (a[0] as number))];
  const cls = (wh[0] as number) >= (bl[0] as number) ? wh : bl;
  if ((cls[0] as number) < (all[0] as number) * 0.4) return { crop: null, edge: avg(all) };
  const e = avg(cls);
  const none: PageScan = { crop: null, edge: e };
  const near = (i: number): boolean => Math.abs((px[i] as number) - e[0]) <= 28 && Math.abs((px[i + 1] as number) - e[1]) <= 28 && Math.abs((px[i + 2] as number) - e[2]) <= 28;

  const rowClear = (y: number, x0: number, x1: number): boolean => {
    let off = 0;
    const tol = Math.floor((x1 - x0) * 0.01);
    for (let x = x0; x < x1; x++) if (!near((y * w + x) * 4) && ++off > tol) return false;
    return true;
  };
  const colClear = (x: number, y0: number, y1: number): boolean => {
    let off = 0;
    const tol = Math.floor((y1 - y0) * 0.01);
    for (let y = y0; y < y1; y++) if (!near((y * w + x) * 4) && ++off > tol) return false;
    return true;
  };
  let t = 0;
  while (t < h && rowClear(t, 0, w)) t++;
  let b = h;
  while (b > t && rowClear(b - 1, 0, w)) b--;
  if (b - t < h * 0.3) return none;
  let l = 0;
  while (l < w && colClear(l, t, b)) l++;
  let r = w;
  while (r > l && colClear(r - 1, t, b)) r--;
  if (r - l < w * 0.3) return none;
  const crop: Crop = { l: Math.max(0, l - 1) / w, t: Math.max(0, t - 1) / h, r: Math.max(0, w - r - 1) / w, b: Math.max(0, h - b - 1) / h };
  return { crop: crop.l < 0.01 && crop.t < 0.01 && crop.r < 0.01 && crop.b < 0.01 ? null : crop, edge: e };
}

/** Is a colour light (dark text reads on it)? */
export const isLight = (c: readonly [number, number, number]): boolean => lum(c[0], c[1], c[2]) > 150;

// ---------- in the page (not used by unit tests) ----------

const cache = new Map<string, PageScan | null>();
const pending = new Map<string, Promise<PageScan | null>>();
let chain: Promise<unknown> = Promise.resolve();

/** A short cache key for a page (data: URLs can be hundreds of KB). */
export function scanKey(url: string): string {
  if (url.length < 300) return url;
  let h = 2166136261;
  for (let i = 0; i < url.length; i += 61) h = Math.imul(h ^ url.charCodeAt(i), 16777619);
  return `${url.slice(0, 80)}#${url.length}#${(h >>> 0).toString(36)}`;
}

export const scanned = (key: string): PageScan | null | undefined => cache.get(key);

const frame = (): Promise<void> => new Promise((ok) => setTimeout(ok, 16));

async function readPixels(img: HTMLImageElement): Promise<PageScan | undefined> {
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  if (!W || !H) return undefined;
  const w = Math.max(1, Math.min(W, 120, Math.round((2400 * W) / H)));
  const h = Math.max(1, Math.round((w * H) / W));
  try {
    let src: CanvasImageSource = img;
    if (typeof createImageBitmap === 'function') src = await createImageBitmap(img, { resizeWidth: w, resizeHeight: h, resizeQuality: 'low' }).catch(() => img);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return undefined;
    ctx.drawImage(src, 0, 0, w, h);
    if (src instanceof ImageBitmap) src.close();
    // Throws on a tainted canvas (a host without CORS headers).
    return scanPixels(ctx.getImageData(0, 0, w, h).data, w, h);
  } catch {
    return undefined;
  }
}

function corsCopy(url: string): Promise<HTMLImageElement | null> {
  return new Promise((ok) => {
    const i = new Image();
    i.crossOrigin = 'anonymous';
    i.decoding = 'async';
    const t = setTimeout(() => ok(null), 10_000);
    i.onload = () => {
      clearTimeout(t);
      ok(i);
    };
    i.onerror = () => {
      clearTimeout(t);
      ok(null);
    };
    i.src = url;
  });
}

/** The page's margins and edge colour (null when it can't be read); cached, one page at a time. */
export function scanImage(img: HTMLImageElement, key: string): Promise<PageScan | null> {
  const hit = cache.get(key);
  if (hit !== undefined) return Promise.resolve(hit);
  const busy = pending.get(key);
  if (busy) return busy;
  const url = img.currentSrc || img.src;
  const job = chain.then(async () => {
    await frame();
    let r = await readPixels(img);
    if (r === undefined && /^https?:/i.test(url)) {
      const copy = await corsCopy(url);
      if (copy) r = await readPixels(copy);
    }
    if (cache.size > 600) cache.delete(cache.keys().next().value as string);
    cache.set(key, r ?? null);
    pending.delete(key);
    return r ?? null;
  });
  chain = job.catch(() => undefined);
  pending.set(key, job);
  return job;
}
