/**
 * One page in the reader: an image (on the phone through the app's native image relay, page-src.ts; elsewhere straight
 * from its host; through the core when the host wants headers off the phone or a load fails: manga.image, which also
 * tries the page's fallback copy), a text page (author notes), or a
 * "reads on the site" card (opens the chapter's own page in the in-app web sheet, never Safari). Until an image of unknown size loads it holds a tall placeholder, then reports its real
 * height so the webtoon strip can keep the reading position (onSized). Crop Borders (crop.ts): webtoon pages are
 * widened and clipped at the sides (no new image, slices still join); paged pages are redrawn cropped on a canvas,
 * held invisible for a moment on the first look so the uncropped page never flashes.
 */
import type { VNode } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Icon } from '@v1/ui/components/icon.tsx';
import { type Crop, type PageScan, scanImage, scanKey, scanned } from './crop.ts';
import { mangaCall } from './data.ts';
import { pageRelayUrl } from './page-src.ts';
import type { MangaPageImage } from './types.ts';
import { readOnSite } from './verify.ts';

export function PageImg(props: {
  sourceId: string;
  chapterKey: string;
  page: MangaPageImage;
  eager: boolean;
  onSized?: (el: HTMLElement, before: number) => void;
  /** A "reads on the site" card was opened in the in-app sheet and closed again. */
  onWebRead?: () => void;
  /** Crop Borders: 'all' (paged) or 'sides' (webtoon). */
  crop?: 'all' | 'sides' | undefined;
  /** Read the page's edge colour too (Auto background). */
  scan?: boolean;
  onScan?: (page: number, scan: PageScan) => void;
}): VNode {
  const p = props.page;
  const key = scanKey(p.url);
  const known = props.crop || props.scan ? scanned(key) : undefined;
  const [cut, setCut] = useState<Crop | null>(known?.crop ?? null);
  const [wide, setWide] = useState((p.width ?? 0) > (p.height ?? Infinity));
  const [hold, setHold] = useState(props.crop === 'all' && known === undefined);
  const imgEl = useRef<HTMLImageElement | null>(null);
  const heightBefore = useRef(-1);
  const live = useRef(props);
  live.current = props;
  const c = props.crop ? cut : null;
  // On the phone: the native image relay (page-src.ts; canvas-readable). Else headers mean the core path.
  const [relayed] = useState(() => pageRelayUrl(p));
  const proxied = !relayed && p.headers !== undefined;
  const [src, setSrc] = useState<string | null>(relayed ?? (proxied ? null : p.url));
  const [failed, setFailed] = useState(false);
  const tried = useRef(false);
  const box = useRef<HTMLElement | null>(null);
  const setBox = (el: HTMLElement | null): void => {
    box.current = el;
  };
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  function runScan(el: HTMLImageElement): void {
    if (!live.current.crop && !live.current.scan) return setHold(false);
    const t = window.setTimeout(() => alive.current && setHold(false), 600);
    void scanImage(el, key).then((r) => {
      window.clearTimeout(t);
      if (!alive.current) return;
      if (r) {
        heightBefore.current = box.current?.offsetHeight ?? -1;
        setCut(r.crop);
        live.current.onScan?.(p.index, r);
      }
      setHold(false);
    });
  }
  // Crop or Auto background switched on after the page loaded.
  useEffect(() => {
    const el = imgEl.current;
    if ((props.crop || props.scan) && el?.complete && el.naturalWidth) runScan(el);
  }, [props.crop, props.scan]);
  // Webtoon: the cropped page got taller; keep the reading position. Paged: draw the cropped canvas.
  useLayoutEffect(() => {
    const el = box.current;
    if (el instanceof HTMLCanvasElement && c && imgEl.current) {
      el.getContext('2d')?.drawImage(imgEl.current, c.l * imgEl.current.naturalWidth, c.t * imgEl.current.naturalHeight, imgEl.current.naturalWidth * (1 - c.l - c.r), imgEl.current.naturalHeight * (1 - c.t - c.b), 0, 0, el.width, el.height);
    }
    if (el && heightBefore.current >= 0) props.onSized?.(el, heightBefore.current);
    heightBefore.current = -1;
  }, [c, props.crop]);

  async function viaCore(): Promise<void> {
    tried.current = true;
    try {
      // A saved page whose file URL didn't load: its bytes from the core (still offline).
      const r = p.local
        ? await mangaCall<{ dataUrl: string }>('manga.downloads.image', p.local)
        : await mangaCall<{ dataUrl: string }>('manga.image', { sourceId: props.sourceId, url: p.url, ...(p.headers ? { headers: p.headers } : {}), ...(p.fallback ? { fallback: p.fallback } : {}) });
      setSrc(r.dataUrl);
    } catch {
      setFailed(true);
    }
  }

  // Through the core: once it comes near (or at once for the first pages).
  useEffect(() => {
    if (!proxied || src || !p.url) return;
    const el = box.current;
    if (props.eager || !el || typeof IntersectionObserver === 'undefined') {
      void viaCore();
      return;
    }
    const io = new IntersectionObserver(
      (e) => {
        if (e.some((x) => x.isIntersecting)) {
          io.disconnect();
          void viaCore();
        }
      },
      { rootMargin: '2000px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [p.url]);

  const data = { 'data-page': p.index, 'data-chapter': props.chapterKey, ...(p.local ? { 'data-local': '1' } : {}) };
  if (p.text !== undefined)
    return (
      <div class="mg-textpage selectable" {...data} ref={setBox}>
        {p.text}
      </div>
    );
  if (p.web)
    return (
      <div class="mg-webpage" {...data} ref={setBox} data-testid="manga-web-page">
        <Icon name="safari" size={34} />
        <span class="mg-end-title">This chapter reads on the site</span>
        <button
          type="button"
          class="btn btn-tinted btn-medium tap tap-dim"
          data-testid="manga-read-on-site"
          onClick={() => {
            const web = p.web;
            if (web) void readOnSite(props.sourceId, web).then((shown) => shown && props.onWebRead?.());
          }}
        >
          <span>Read in App</span>
        </button>
      </div>
    );
  if (failed)
    return (
      <div class="mg-pagefail" {...data} ref={setBox} data-testid="manga-page-failed">
        <Icon name="exclamationmark.triangle" size={26} />
        <span>Page {p.index + 1} didn’t load</span>
        <button
          type="button"
          class="btn btn-tinted btn-small tap tap-dim"
          onClick={() => {
            setFailed(false);
            void viaCore();
          }}
        >
          <span>Retry</span>
        </button>
      </div>
    );
  const sized = p.width !== undefined && p.height !== undefined;
  const wideCls = wide ? ' is-wide' : '';
  const im = imgEl.current;
  if (c && props.crop === 'all' && im?.naturalWidth) {
    // At most ~16 M pixels (iOS canvas limit).
    const cw = im.naturalWidth * (1 - c.l - c.r);
    const ch = im.naturalHeight * (1 - c.t - c.b);
    const f = Math.min(1, Math.sqrt(16e6 / (cw * ch)));
    return <canvas ref={setBox} class={`mg-page${wideCls}`} {...data} width={Math.round(cw * f)} height={Math.round(ch * f)} role="img" aria-label={`Page ${p.index + 1}`} />;
  }
  const style: Record<string, string> = sized ? { aspectRatio: `${p.width} / ${p.height}` } : {};
  if (c && props.crop === 'sides' && c.l + c.r >= 0.01) {
    // Wider than the strip by the cut, shifted left by the left cut, clipped to the strip (the strip hides the rest).
    const k = 1 / (1 - c.l - c.r);
    style['width'] = `${k * 100}%`;
    style['marginLeft'] = `${-c.l * k * 100}%`;
    style['clipPath'] = `inset(0 ${c.r * 100}% 0 ${c.l * 100}%)`;
  }
  return (
    <img
      ref={setBox}
      class={`mg-page${sized ? '' : ' is-unsized'}${wideCls}${hold && props.crop === 'all' ? ' is-hold' : ''}`}
      crossOrigin={relayed && src === relayed ? 'anonymous' : undefined}
      src={src ?? undefined}
      alt={`Page ${p.index + 1}`}
      {...data}
      loading={props.eager ? 'eager' : 'lazy'}
      decoding="async"
      draggable={false}
      style={style}
      onLoad={(e) => {
        const el = e.currentTarget;
        const before = el.offsetHeight;
        el.classList.remove('is-unsized');
        imgEl.current = el;
        if (el.naturalWidth > el.naturalHeight !== wide) setWide(!wide);
        props.onSized?.(el, before);
        runScan(el);
      }}
      onError={() => {
        if (!tried.current && p.url) void viaCore();
        else setFailed(true);
      }}
    />
  );
}
