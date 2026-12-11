/**
 * Cover tiles at their own pixel size. On the phone a grid cover loads through the app's native image relay with
 * &t=<w>x<h>, the tile in device pixels (ios/App/App/Native/Shell/MangaImageProxy.swift + TileImageScaler.swift).
 * The relay decodes the picture just big enough to cover the tile (never upscaled), keeps only the first frame of an
 * animated picture, keeps the result on disk and passes an already small picture through untouched. Many sites
 * serve only the full picture (a 2400 x 1600 photo, a 2667 x 4000 poster, a 10 MB animated GIF), which WebKit would
 * decode at full size for a 400 px tile: 42 MB of bitmap for one poster, and GIFs keep decoding frames while a grid
 * scrolls at 120 Hz. Elsewhere (the PC shell, demo, web build), and on app builds whose relay predates tile sizes (a
 * 1 x 1 probe picture fails there: probeTileImages), these return null and the plain address is used; every caller
 * falls back to the plain address if a relayed load fails.
 */
import { Capacitor } from '@capacitor/core';

export interface TileBox {
  w: number;
  h: number;
}

let ready = false;
let probe: Promise<boolean> | null = null;

/**
 * Whether this build's relay makes tile-sized covers (TileImageScaler.swift answers tnimg://i?probe=tile with a 1 x 1
 * PNG; an older relay fails the address). Started once at launch (src/ui/tile-covers.ts); until it answers, covers
 * use their plain addresses. A web view running a newer UI over an older app (Live Reload) keeps the old behaviour.
 */
export function probeTileImages(native = Capacitor.isNativePlatform(), personal = __FLAVOR__ === 'personal'): Promise<boolean> {
  // The tnimg: relay and its CSP entry exist only in the personal flavor (tools/build.ts img-src); the store page
  // would log a CSP refusal for the probe.
  if (!personal || !native || typeof Image === 'undefined') return Promise.resolve(false);
  probe ??= new Promise<boolean>((resolve) => {
    const im = new Image();
    let settled = false;
    const done = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      ready = ok;
      resolve(ok);
    };
    im.onload = () => done(im.naturalWidth === 1);
    im.onerror = () => done(false);
    setTimeout(() => done(false), 5000);
    im.src = 'tnimg://i?probe=tile';
  });
  return probe;
}

/** Tile-sized covers are on: the phone, and its relay answered the probe. */
export function tileImagesOn(): boolean {
  return ready && Capacitor.isNativePlatform();
}

/** Tile sizes round up to this many pixels, so a rotation or a slightly different layout reuses the disk copy. */
const STEP = 48;
/** TileBox.parse in TileImageScaler.swift accepts 16...2048. */
const MIN = 16;
const MAX = 2048;

/**
 * A tile `1/columns` of the screen wide and `heightPerWidth` times as tall, in device pixels. A whole column share
 * (gaps and margins included) is a little more than the tile itself, so a cover is never softer than the screen.
 */
export function tileBox(columns: number, heightPerWidth: number, viewportCss = globalThis.innerWidth ?? 440, dpr = globalThis.devicePixelRatio ?? 3): TileBox {
  const round = (px: number): number => Math.min(MAX, Math.max(MIN, Math.ceil(px / STEP) * STEP));
  const w = (Math.max(1, viewportCss) / Math.max(1, columns)) * Math.max(1, dpr || 1);
  return { w: round(w), h: round(w * heightPerWidth) };
}

/**
 * The long side a `width` x `height` picture is decoded to for `box` (object-fit: cover), or null when it is already
 * within `slack` of that and passes through. Mirror of TileBox.longSide in TileImageScaler.swift (pinned by a test).
 */
export function tileLongSide(box: TileBox, width: number, height: number, slack = 1.25): number | null {
  if (!(width > 0 && height > 0)) return null;
  const scale = Math.max(box.w / width, box.h / height);
  if (scale * slack >= 1) return null;
  return Math.ceil(Math.max(width, height) * scale);
}

/**
 * The relayed, tile-sized address of a cover (tnimg://i?u=<url>&t=<w>x<h>[&b=<rrggbb>][&h=<base64 headers>]), or
 * null: not on the phone, not an http(s) picture, or a header value btoa can't encode (the caller keeps the plain
 * address). `back` = the opaque colour the picture sits on (tileBackground): a picture whose only transparency is a
 * few faint pixels is stored as JPEG drawn over it, exactly as the screen would show it (no back: kept as PNG).
 */
export function tileImageUrl(url: string | undefined, box: TileBox, headers?: Record<string, string>, native = tileImagesOn(), back?: string): string | null {
  if (!native || !url || !/^https?:\/\//i.test(url)) return null;
  let h = '';
  if (headers && Object.keys(headers).length) {
    try {
      h = `&h=${encodeURIComponent(btoa(JSON.stringify(headers)))}`;
    } catch {
      return null;
    }
  }
  const b = back && /^[0-9a-f]{6}$/.test(back) ? `&b=${back}` : '';
  return `tnimg://i?u=${encodeURIComponent(url)}&t=${box.w}x${box.h}${b}${h}`;
}

type Rgba = readonly [number, number, number, number];

/** A computed CSS colour (rgb()/rgba(), what WebKit reports) as 0-255 channels + alpha 0-1, or null. */
export function parseCssColor(css: string): Rgba | null {
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(css.trim());
  if (!m) return null;
  const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
  const c = [Number(m[1]), Number(m[2]), Number(m[3]), a] as const;
  return c.every((x) => Number.isFinite(x)) ? c : null;
}

/** `top` over the opaque `under`. */
function over(top: Rgba, under: Rgba): Rgba {
  const a = Math.min(1, Math.max(0, top[3]));
  const ch = (i: 0 | 1 | 2): number => top[i] * a + under[i] * (1 - a);
  return [ch(0), ch(1), ch(2), 1];
}

/** `top` over the opaque `under`, as rrggbb. */
export function overHex(top: Rgba, under: Rgba): string {
  const c = over(top, under);
  const ch = (i: 0 | 1 | 2): string => Math.round(c[i]).toString(16).padStart(2, '0');
  return `${ch(0)}${ch(1)}${ch(2)}`;
}

/** The colour scheme in force: the system's and the app's own Appearance setting (tokens.css data-appearance). */
function schemeKey(): string {
  const dark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
  return `${dark ? 'dark' : 'light'}|${globalThis.document?.documentElement?.getAttribute('data-appearance') ?? ''}`;
}

const backs = new Map<string, string | undefined>();
let backsFor = '';

/**
 * The opaque colour behind a tile's picture in the current scheme: the tile's own background (an element with the
 * tile's classes, so the screen's tokens apply) over the page's. Measured once per class and scheme; a scheme or
 * Appearance change measures again (the relay keeps a copy per colour). Undefined where it can't be read.
 */
export function tileBackground(classes: string): string | undefined {
  const doc = globalThis.document;
  if (!doc?.body || typeof getComputedStyle !== 'function') return undefined;
  const scheme = schemeKey();
  if (scheme !== backsFor) {
    backs.clear();
    backsFor = scheme;
  }
  if (!backs.has(classes)) backs.set(classes, measureBackground(doc, classes, isDark(doc)));
  return backs.get(classes);
}

/** Dark in force: the app's Appearance setting, else the system's scheme. */
function isDark(doc: Document): boolean {
  const forced = doc.documentElement?.getAttribute('data-appearance');
  if (forced === 'dark' || forced === 'light') return forced === 'dark';
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
}

/** The opaque colour really under `el`: its own background and its ancestors', composited (rrggbb), or undefined. */
export function colourUnder(el: Element | null, dark: boolean): string | undefined {
  if (!el || typeof getComputedStyle !== 'function') return undefined;
  const layers: Rgba[] = [];
  for (let e: Element | null = el; e; e = e.parentElement) {
    const c = parseCssColor(getComputedStyle(e).backgroundColor);
    if (c && c[3] > 0) layers.push(c);
    if (c && c[3] >= 1) break;
  }
  let acc: Rgba = dark ? [0, 0, 0, 1] : [255, 255, 255, 1];
  for (const l of layers.reverse()) acc = over(l, acc);
  return overHex(acc, acc);
}

/**
 * Tiles already on screen re-pointed at the colour now behind them (their b=), after the colour scheme or the
 * Appearance setting changed: the relay answers the new colour's copy, so no tile keeps the other scheme's flattening.
 * Reader pages (no t=) are left alone. Returns how many tiles changed.
 */
export function refreshTileBackgrounds(doc: Document = globalThis.document): number {
  if (!doc?.querySelectorAll) return 0;
  const dark = isDark(doc);
  let changed = 0;
  for (const img of Array.from(doc.querySelectorAll('img[src^="tnimg://"]'))) {
    const src = img.getAttribute('src') ?? '';
    if (!/[?&]t=\d+x\d+/.test(src)) continue;
    const now = colourUnder(img.parentElement, dark);
    if (!now) continue;
    const next = /[?&]b=[0-9a-f]{6}/.test(src) ? src.replace(/([?&]b=)[0-9a-f]{6}/, `$1${now}`) : src.replace(/([?&]t=\d+x\d+)/, `$1&b=${now}`);
    if (next === src) continue;
    img.setAttribute('src', next);
    changed++;
  }
  return changed;
}

/**
 * Watches the system scheme (prefers-color-scheme) and the Appearance setting (<html data-appearance>, set by the
 * shell) and refreshes the tiles on screen after either changes. Returns a stop function.
 */
export function watchTileScheme(doc: Document = globalThis.document): () => void {
  if (!doc?.documentElement || typeof matchMedia !== 'function') return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Once the new scheme's styles apply (the attribute or media change lands before the next style pass).
  const soon = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      refreshTileBackgrounds(doc);
    }, 50);
  };
  const media = matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', soon);
  const mo = typeof MutationObserver === 'function' ? new MutationObserver(soon) : null;
  mo?.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-appearance'] });
  return () => {
    media.removeEventListener('change', soon);
    mo?.disconnect();
    if (timer !== undefined) clearTimeout(timer);
  };
}

function measureBackground(doc: Document, classes: string, dark: boolean): string | undefined {
  const opaque = (c: Rgba | null): c is Rgba => c !== null && c[3] >= 1;
  const body = parseCssColor(getComputedStyle(doc.body).backgroundColor);
  const root = parseCssColor(getComputedStyle(doc.documentElement).backgroundColor);
  const fallback: Rgba = dark ? [0, 0, 0, 1] : [255, 255, 255, 1];
  const pageTop = opaque(body) ? body : opaque(root) ? root : fallback;
  const probe = doc.createElement('span');
  probe.className = classes;
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:1px;height:1px;visibility:hidden;pointer-events:none';
  doc.body.appendChild(probe);
  const own = parseCssColor(getComputedStyle(probe).backgroundColor);
  probe.remove();
  return own ? overHex(own, pageTop) : undefined;
}
