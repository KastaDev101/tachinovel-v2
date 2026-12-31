/**
 * One page in the reader: an image (on the phone through the app's native image relay, page-src.ts; elsewhere straight
 * from its host; through the core when the host wants headers off the phone or a load fails: manga.image, which also
 * tries the page's fallback copy), a text page (author notes), or a
 * "reads on the site" card (opens the chapter's own page in the in-app web sheet, never Safari). Until an image of unknown size loads it holds a tall placeholder, then reports its real
 * height so the webtoon strip can keep the reading position (onSized). Crop Borders (crop.ts): webtoon pages are
 * widened and clipped at the sides (no new image, slices still join); paged pages are redrawn cropped on a canvas,
 * held invisible for a moment on the first look so the uncropped page never flashes.
 * Webtoon speed (docs/perf/2026-12-11/manhwa-reader.md, docs/perf/2026-12-31/loading.md, `virtual`): the strip's
 * loader (strip-loader.ts) says when a page asks for its picture (on screen, then ahead nearest first, deeper while
 * flinging, a few at a time) and decodes arrived ones ahead; a page scrolled past before its picture came gives the
 * request up (no src: its box stays the same size). A loaded page more than 6 screens away swaps for an empty box of
 * exactly its height (its size is remembered per image), so WebKit can drop the decoded bitmap: a long strip keeps
 * only the pages around the screen in memory. Never a layout shift.
 */
import type { VNode } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Icon } from '@v1/ui/components/icon.tsx';
import { type Crop, type PageScan, scanImage, scanKey, scanned } from './crop.ts';
import { mangaCall } from './data.ts';
import { pageRelayUrl, relayFailed, relayLoaded } from './page-src.ts';
import { joinStrip, stripLoaded } from './strip-loader.ts';
import type { MangaPageImage } from './types.ts';
import { readOnSite } from './verify.ts';

/** Natural sizes of pages seen this run (by URL): a page shown again (or a box standing in for it) is sized at once. */
const natural = new Map<string, readonly [number, number]>();
/** A page image loaded ahead (reader.tsx warmPages): a page mounting later with this URL is sized at once. */
export function rememberSize(url: string, width: number, height: number): void {
  if (url && width > 0 && height > 0) natural.set(url, [width, height]);
}

/** One IntersectionObserver per scroll container and margin, shared by every page in it. */
type Shared = Map<string, { io: IntersectionObserver; fns: Map<Element, (on: boolean) => void> }>;
const observers = new WeakMap<Element, Shared>();
function watch(root: Element, margin: string, el: Element, fn: (on: boolean) => void): () => void {
  let byMargin = observers.get(root);
  if (!byMargin) observers.set(root, (byMargin = new Map() as Shared));
  let o = byMargin.get(margin);
  if (!o) {
    const fns = new Map<Element, (on: boolean) => void>();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) fns.get(e.target)?.(e.isIntersecting);
    }, { root, rootMargin: margin });
    o = { io, fns };
    byMargin.set(margin, o);
  }
  const { io, fns } = o;
  fns.set(el, fn);
  io.observe(el);
  return () => {
    io.unobserve(el);
    fns.delete(el);
  };
}
/** Mounted (a loaded page's picture kept): 6 screens either way. */
const KEEP = '600% 0px 600% 0px';

export function PageImg(props: {
  sourceId: string;
  chapterKey: string;
  page: MangaPageImage;
  eager: boolean;
  /** The page's height changed from `before` (its exact height, getBoundingClientRect). */
  onSized?: (el: HTMLElement, before: number) => void;
  /** A "reads on the site" card was opened in the in-app sheet and closed again. */
  onWebRead?: () => void;
  /** Crop Borders: 'all' (paged) or 'sides' (webtoon). */
  crop?: 'all' | 'sides' | undefined;
  /** Read the page's edge colour too (Auto background). */
  scan?: boolean;
  onScan?: (page: number, scan: PageScan) => void;
  /** Webtoon strip: loads in reading order (strip-loader.ts), and stands in an empty box for a page far off screen. */
  virtual?: boolean;
  /** Webtoon: when a page above the reading line may change its height (its real size, its crop, its failure card):
   * not mid-fling, where keeping the place would stop the scroll (scroll-still.ts). Until then it keeps its height.
   * Absent: at once. */
  settle?: (el: HTMLElement, apply: () => void) => void;
  /** Webtoon: a page of unknown size stands this tall (height / width) until its image arrives, instead of 70vh
   * (reader-logic.ts shapeEstimate). Read once, when the page mounts. */
  estimate?: number | undefined;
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
  /** Webtoon: the strip's loader asked for the picture / took the request back (scrolled past before it came). */
  const [want, setWant] = useState(false);
  const [dropped, setDropped] = useState(false);
  const droppedRef = useRef(false);
  /** The picture arrived once (also while far away, standing in as an empty box). */
  const done = useRef(false);
  /** More than 6 screens away (an empty box stands in). */
  const [far, setFar] = useState(false);
  const tried = useRef(false);
  /** The page's height before it swapped to (or from) its failure card: reported to onSized after the swap. */
  const swapBefore = useRef(-1);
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
        live.current.onScan?.(p.index, r);
        // A crop changes the page's height: when it may (settle), reported to onSized (the layout effect below).
        const apply = (): void => {
          if (!alive.current) return;
          heightBefore.current = box.current?.getBoundingClientRect().height ?? -1;
          setCut(r.crop);
        };
        const b = box.current;
        if (b && live.current.settle) live.current.settle(b, apply);
        else apply();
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

  /** The failure card (or back from it): a height change, when it may (settle), reported to onSized after the swap. */
  function showFailed(on: boolean): void {
    const go = (): void => {
      if (!alive.current) return;
      swapBefore.current = box.current?.getBoundingClientRect().height ?? -1;
      setFailed(on);
    };
    const b = box.current;
    if (on && b && live.current.settle) live.current.settle(b, go);
    else go();
  }
  useLayoutEffect(() => {
    const el = box.current;
    if (el && swapBefore.current >= 0) live.current.onSized?.(el, swapBefore.current);
    swapBefore.current = -1;
  }, [failed]);

  async function viaCore(): Promise<void> {
    tried.current = true;
    try {
      // A saved page whose file URL didn't load: its bytes from the core (still offline).
      const r = p.local
        ? await mangaCall<{ dataUrl: string }>('manga.downloads.image', p.local)
        : await mangaCall<{ dataUrl: string }>('manga.image', { sourceId: props.sourceId, url: p.url, ...(p.headers ? { headers: p.headers } : {}), ...(p.fallback ? { fallback: p.fallback } : {}) });
      setSrc(r.dataUrl);
    } catch {
      showFailed(true);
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

  // Webtoon: decode ahead, and drop far pages (only once loaded, so the box knows its exact height).
  // The size is fixed when the page mounts and changes only by its own load (size() below): another page with the same
  // address (a credits page at the end of every chapter) learning it must never resize this one, which may be above
  // the reading line mid-fling, with nothing keeping the place.
  const [dims, setDims] = useState<readonly [number, number] | undefined>(() => (p.width !== undefined && p.height !== undefined ? ([p.width, p.height] as const) : natural.get(p.url)));
  const [estimate] = useState(props.estimate);
  const canVirtual = props.virtual === true && p.text === undefined && !p.web && !failed;
  useEffect(() => {
    const el = box.current;
    const root = el?.closest('.mg-scroll');
    if (!canVirtual || !el || !root || typeof IntersectionObserver === 'undefined') return;
    return watch(root, KEEP, el, (on) => {
      if (!alive.current) return;
      if (!on && el instanceof HTMLImageElement && el.complete && el.naturalWidth) setFar(true);
      else if (on) setFar(false);
    });
  }, [canVirtual, far, src]);
  // Webtoon: when to ask for the picture, from the strip's loader (pages through the core keep their own way).
  useEffect(() => {
    const root = box.current?.closest('.mg-scroll');
    if (!canVirtual || proxied || !(root instanceof HTMLElement)) return;
    return joinStrip(
      root,
      {
        el: () => box.current,
        want: (on) => {
          if (!alive.current) return;
          if (on) {
            droppedRef.current = false;
            setDropped(false);
            setWant(true);
          } else if (!done.current) {
            droppedRef.current = true;
            setWant(false);
            setDropped(true);
          }
        },
        done: () => done.current,
        decode: () => {
          const im = box.current;
          return im instanceof HTMLImageElement && im.complete && im.naturalWidth ? im.decode() : undefined;
        },
      },
      props.eager,
    );
  }, [canVirtual]);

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
            showFailed(false);
            void viaCore();
          }}
        >
          <span>Retry</span>
        </button>
      </div>
    );
  const sized = dims !== undefined;
  // Unknown size: the series' usual page shape holds the place (webtoon), else 70vh (manga.css).
  const est = !sized && props.virtual === true && estimate !== undefined ? estimate : undefined;
  const wideCls = wide ? ' is-wide' : '';
  const im = imgEl.current;
  if (c && props.crop === 'all' && im?.naturalWidth) {
    // At most ~16 M pixels (iOS canvas limit).
    const cw = im.naturalWidth * (1 - c.l - c.r);
    const ch = im.naturalHeight * (1 - c.t - c.b);
    const f = Math.min(1, Math.sqrt(16e6 / (cw * ch)));
    return <canvas ref={setBox} class={`mg-page${wideCls}`} {...data} width={Math.round(cw * f)} height={Math.round(ch * f)} role="img" aria-label={`Page ${p.index + 1}`} />;
  }
  const style: Record<string, string> = dims ? { aspectRatio: `${dims[0]} / ${dims[1]}` } : est !== undefined ? { aspectRatio: `1 / ${est}` } : {};
  if (c && props.crop === 'sides' && c.l + c.r >= 0.01) {
    // Wider than the strip by the cut, shifted left by the left cut, clipped to the strip (the strip hides the rest).
    const k = 1 / (1 - c.l - c.r);
    style['width'] = `${k * 100}%`;
    style['marginLeft'] = `${-c.l * k * 100}%`;
    style['clipPath'] = `inset(0 ${c.r * 100}% 0 ${c.l * 100}%)`;
  }
  // Far off screen: an empty box of the page's exact height (same width rules), nothing decoded.
  if (far && canVirtual && dims) return <div ref={setBox} class={`mg-page mg-ph${wideCls}`} {...data} style={style} aria-hidden="true" />;
  return (
    <img
      ref={setBox}
      class={`mg-page${sized ? '' : ' is-unsized'}${est !== undefined ? ' is-est' : ''}${wideCls}${hold && props.crop === 'all' ? ' is-hold' : ''}`}
      crossOrigin={relayed && src === relayed ? 'anonymous' : undefined}
      src={(dropped ? null : src) ?? undefined}
      alt={`Page ${p.index + 1}`}
      {...data}
      loading={props.eager || want ? 'eager' : 'lazy'}
      decoding="async"
      draggable={false}
      style={style}
      onLoad={(e) => {
        const el = e.currentTarget;
        if (relayed && src === relayed) relayLoaded();
        imgEl.current = el;
        done.current = true;
        stripLoaded(el.closest<HTMLElement>('.mg-scroll'));
        const size = (): void => {
          if (!alive.current || !el.isConnected) return;
          // Exact (offsetHeight rounds: a few pages sized at once were kept in place a few pixels off).
          const before = el.getBoundingClientRect().height;
          el.classList.remove('is-unsized', 'is-est');
          // The estimated shape goes with the placeholder; the render below sets the real one (the same height).
          if (!sized) el.style.removeProperty('aspect-ratio');
          if (el.naturalWidth && el.naturalHeight) {
            const d = [el.naturalWidth, el.naturalHeight] as const;
            natural.set(p.url, d);
            setDims((o) => o ?? d);
          }
          setWide(el.naturalWidth > el.naturalHeight);
          props.onSized?.(el, before);
          runScan(el);
        };
        if (!sized && props.settle) props.settle(el, size);
        else size();
      }}
      onError={(e) => {
        // A request the strip's loader took back (scrolled past) isn't a failure.
        if (droppedRef.current) return;
        stripLoaded(e.currentTarget.closest<HTMLElement>('.mg-scroll'));
        if (relayed && src === relayed) relayFailed();
        if (!tried.current && p.url) void viaCore();
        else showFailed(true);
      }}
    />
  );
}
