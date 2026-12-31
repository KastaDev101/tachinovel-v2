/**
 * The Manhwa reader. Modes (per series, Settings › Manhwa sets the default):
 *   - Webtoon: one vertical strip; the next chapter joins at the end as you scroll (at most 3 chapters mounted, the
 *     oldest dropped with the scroll position kept). Gap between pages optional.
 *   - Left to Right / Right to Left: one page at a time, swipe (the page follows the finger) or tap the sides.
 *   - Double Page: two pages side by side (the first page and wide spreads stay alone), in the reading direction.
 * Pinch to zoom in every mode (webtoon: the strip widens and scrolls both ways; paged: the page zooms and pans);
 * a double tap while zoomed goes back to fit. Tap the middle for the bars, the sides (or an L shape) to turn.
 * Pages ahead are loaded early (Preload), the screen stays awake while reading (setting), brightness from the
 * settings sheet (put back on leaving). Progress (chapter + page) saves as you read; the last page marks it read.
 * Extras (reader-prefs.ts, for all series or just this one): scale/fit for the paged modes (a page bigger than the
 * screen scrolls inside its spread; a swipe past its edge turns), webtoon side padding, Crop Borders and the Auto
 * background (crop.ts), more tap layouts and invert, double tap to zoom, the page number, grayscale, and webtoon
 * auto-scroll (auto-scroll.ts: a tap pauses/resumes, scrolling yourself stops it).
 * Full screen: the pages draw edge to edge, under the status bar and the home indicator (manga.css); with the bars
 * hidden the status bar hides and the home indicator auto-hides (src/ui/native/immersive.ts). The bars float over
 * the pages in the app's glass material: series, chapter and source on top; page scrubber, reading modes,
 * auto-scroll and settings in a floating panel at the bottom.
 * Bars hidden = nothing but the pages (Kasta 2026-12-11, "literally just the story"): no page number (Show Page
 * Number is off unless chosen), the chapter rows between chapters keep their space but go blank, no toasts (the
 * reader's own or the app's; an error brings the bars back instead), no scroll indicator, no status bar, home
 * indicator or LIVE badge (MainViewController.swift).
 * Scrolling speed (docs/perf/2026-12-11/manhwa-reader.md): the strip's pages don't re-render on page turns (Memo), the
 * page being read is found by a binary search, pages decode ahead and far pages give up their bitmaps (page-img.tsx).
 * Loading (docs/perf/2026-12-31/loading.md): the strip's pages load in reading order, deeper while flinging
 * (strip-loader.ts); the next chapter's page list is read from 30 % of a chapter, and on Wi-Fi the next chapter joins
 * the strip as far ahead as pages load, so its first pages are on their way before the end comes into view.
 */
import { Component, type ComponentChildren, type VNode } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { toUiError, type UiError } from '@v1/ui/bridge/client.ts';
import { Row, Segmented, SelectRow, Section, Slider, Spinner, SwitchRow } from '@v1/ui/components/controls.tsx';
import { ErrorState } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { pop, replaceTop, stack, type Route } from '@v1/ui/state/nav.ts';
import { pushV2 } from '../shell/routes.tsx';
import { callCore } from '../capacitor-client.ts';
import { mangaCall, mangaChanged, mangaSources, prefetchChapter } from './data.ts';
import { mangaPrefs, modeFor, setMangaPrefs, setSeriesMode, type ReaderMode, type TapZones } from './prefs.ts';
import { AUTO_SPEED, readerSettingsFor, readerStore, resetSeriesSettings, setReaderSetting, type ReaderBg, type ScaleMode, type SeriesOverrides } from './reader-prefs.ts';
import { useAutoScroll } from './auto-scroll.ts';
import { useImmersive } from '../native/use-immersive.ts';
import { isLight, type PageScan } from './crop.ts';
import { PageImg, rememberSize } from './page-img.tsx';
import { pageRelayUrl } from './page-src.ts';
import { prefetchLevel } from '../net-policy.ts';
import { savedChapterPages } from './downloads.ts';
import { makeSpreads, noteShape, shapeEstimate, tapZone, webOnlyChapter } from './reader-logic.ts';
import type { MangaChapter, MangaDetails, MangaPageImage } from './types.ts';
import { needsVerify, verifyThen } from './verify.ts';
import { trackStill, whenStill } from '../scroll-still.ts';
import { aheadScreens, setStripMinPages, stripShifted, stripSpeed } from './strip-loader.ts';

interface Loaded {
  chapter: MangaChapter;
  pages: MangaPageImage[];
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const MAX_ZOOM = 3;

function dist(t: TouchList): number {
  const a = t[0] as Touch;
  const b = t[1] as Touch;
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}
function mid(t: TouchList): { x: number; y: number } {
  const a = t[0] as Touch;
  const b = t[1] as Touch;
  return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
}

/** Renders again only when one of `deps` changed: the webtoon strip's chapters don't follow every page turn. */
class Memo extends Component<{ deps: readonly unknown[]; render: () => VNode }> {
  override shouldComponentUpdate(next: { deps: readonly unknown[] }): boolean {
    const a = this.props.deps;
    return a.length !== next.deps.length || a.some((v, i) => v !== next.deps[i]);
  }
  override render(): VNode {
    return this.props.render();
  }
}

/**
 * Webtoon: the reading line is a third down the screen; the page under it is the one being read (onScroll), and the
 * content under it is what must never move except by the reader's own scroll.
 */
const readingLine = (sc: HTMLElement): number => sc.scrollTop + sc.clientHeight / 3;

/** What is under the reading line (a page, a chapter row), and where it is on screen. */
interface LineAnchor {
  el: HTMLElement;
  chapter: string;
  /** data-page, or 'prev' / 'end' for a chapter row. */
  part: string;
  y: number;
}
function lineAnchor(sc: HTMLElement): LineAnchor | null {
  const line = readingLine(sc);
  // In strip order; offsetTop is in the scroller's content (its offset parent): a binary search, a handful of reads.
  const els = sc.querySelectorAll<HTMLElement>('section[data-section] > *');
  let lo = 0;
  let hi = els.length - 1;
  let hit: HTMLElement | undefined;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    const el = els[m] as HTMLElement;
    if (el.offsetTop <= line) {
      hit = el;
      lo = m + 1;
    } else hi = m - 1;
  }
  if (!hit) return null;
  const chapter = (hit.parentElement as HTMLElement).dataset['section'] ?? '';
  const part = hit.dataset['page'] ?? (hit.tagName === 'BUTTON' ? 'prev' : 'end');
  return { el: hit, chapter, part, y: hit.getBoundingClientRect().top };
}
/** Puts the anchor back where it was on screen (the same element, or the one standing in for it after a re-render). */
function restoreAnchor(sc: HTMLElement, a: LineAnchor): void {
  const sel = a.part === 'prev' ? '> button.mg-transition' : a.part === 'end' ? '> .mg-transition.is-end' : `> [data-page="${a.part}"]`;
  const el = a.el.isConnected ? a.el : sc.querySelector<HTMLElement>(`section[data-section="${CSS.escape(a.chapter)}"] ${sel}`);
  if (!el) return;
  const diff = el.getBoundingClientRect().top - a.y;
  if (Math.abs(diff) >= 0.5) shiftScroll(sc, diff);
}

/**
 * Moves the scroll position by `d` (fractional) to keep the place. WebKit keeps whole-pixel scroll positions, so
 * what one move couldn't apply is carried into the next one while nothing else moved the scroll in between (several
 * pages sized in one go stayed a few pixels off otherwise).
 */
const scrollCarry = new WeakMap<HTMLElement, { at: number; v: number }>();
function shiftScroll(sc: HTMLElement, d: number): void {
  const c = scrollCarry.get(sc);
  const from = sc.scrollTop;
  const want = from + d + (c && c.at === from ? c.v : 0);
  sc.scrollTop = want;
  scrollCarry.set(sc, { at: sc.scrollTop, v: want - sc.scrollTop });
  // Not the reader's own movement: the strip's loader doesn't count it as speed or direction.
  stripShifted(sc, sc.scrollTop - from);
}

/**
 * Webtoon: any re-render of the strip (a chapter joining or dropping out, the previous-chapter row appearing on the
 * new first chapter, the chapter list or a layout setting changing) keeps the content under the reading line exactly
 * where it is on screen. WebKit on iOS has no CSS scroll anchoring (and the strip turns Chromium's off, manga.css), so
 * this is the one place that does it: measured before the DOM changes, put back right after, before paint. Nothing
 * above the line changes = no scroll write (a fling is never stopped by a chapter joining below).
 */
class KeepPlace extends Component<{ scroller: { current: HTMLDivElement | null }; deps: readonly unknown[]; children: ComponentChildren }> {
  override getSnapshotBeforeUpdate(prev: Readonly<{ deps: readonly unknown[] }>): LineAnchor | null {
    const a = prev.deps;
    const b = this.props.deps;
    if (a.length === b.length && a.every((v, i) => v === b[i])) return null;
    const sc = this.props.scroller.current;
    return sc ? lineAnchor(sc) : null;
  }
  override componentDidUpdate(_p: unknown, _s: unknown, snap: LineAnchor | null): void {
    const sc = this.props.scroller.current;
    if (sc && snap) restoreAnchor(sc, snap);
  }
  override render(): ComponentChildren {
    return this.props.children;
  }
}

function noMotion(): boolean {
  return window.__TACHI_DEV__?.noAnimations === true || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Warms page images ahead: the same address (and CORS mode) the page's own <img> uses, so WebKit's cache serves it
 * (the native relay on the phone); pages needing headers off the phone load through the core, so they are skipped.
 * Each one's size is noted too, so a page of the next chapter warmed this way joins the strip at its real height.
 */
function warmPages(pages: MangaPageImage[]): void {
  for (const p of pages) {
    const relay = pageRelayUrl(p);
    const u = relay ?? (p.headers || p.text !== undefined || p.web ? '' : p.url);
    if (!u) continue;
    const img = new Image();
    if (relay) img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => rememberSize(p.url, img.naturalWidth, img.naturalHeight);
    img.src = u;
  }
}

/** Per series (this run): the shapes of its pages measured so far (reader-logic.ts noteShape / shapeEstimate). */
const seriesShapes = new Map<string, Map<string, number>>();
function shapesOf(id: string): Map<string, number> {
  let m = seriesShapes.get(id);
  if (!m) {
    seriesShapes.set(id, (m = new Map<string, number>()));
    while (seriesShapes.size > 20) seriesShapes.delete(seriesShapes.keys().next().value as string);
  }
  return m;
}

export function MangaReaderScreen(props: { sourceId: string; mangaKey: string; chapterKey: string; title?: string; atEnd?: boolean }): VNode {
  const id = `${props.sourceId}:${props.mangaKey}`;
  const known = { sourceId: props.sourceId, key: props.mangaKey, title: props.title ?? '' };
  const [chapters, setChapters] = useState<MangaChapter[] | null>(null);
  const [details, setDetails] = useState<MangaDetails | null>(null);
  const [loaded, setLoaded] = useState<Loaded[]>([]);
  const [error, setError] = useState<UiError | null>(null);
  const [bars, setBars] = useState(true);
  const [sheet, setSheet] = useState(false);
  const [cur, setCur] = useState<{ chapterKey: string; page: number }>({ chapterKey: props.chapterKey, page: 0 });
  const [spread, setSpread] = useState(0);
  const [appending, setAppending] = useState(false);
  /** Chapters that read only on the site, opened there (in-app sheet) this visit: those get their read mark. */
  const [webRead, setWebRead] = useState<readonly string[]>([]);
  const prefs = mangaPrefs.value;
  const rs = readerSettingsFor(id);
  const own = readerStore.value.series[id];
  const [scope, setScope] = useState<'all' | 'series'>(own ? 'series' : 'all');
  const set = (patch: SeriesOverrides): void => setReaderSetting(scope === 'series' ? id : 'all', patch, setMangaPrefs);
  const mode: ReaderMode = modeFor(id, details?.viewer, prefs);
  const paged = mode !== 'webtoon';
  const rtl = mode === 'rtl' || (mode === 'double' && (details?.viewer ?? 'rtl') === 'rtl');
  const scroller = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const zoom = useRef(1);
  const [zoomed, setZoomed] = useState(false);
  const startPage = useRef<number | null>(null);
  /** The first chapter is on screen: the chapter list arriving again never resets the strip or the start page. */
  const shown = useRef(false);

  // ---------- data ----------
  useEffect(() => {
    void mangaCall<MangaChapter[]>('manga.chapters', known)
      .then(setChapters)
      .catch((err: unknown) => setError(toUiError(err)));
    void mangaCall<MangaDetails>('manga.details', known)
      .then(setDetails)
      .catch(() => undefined);
  }, [id]);

  async function loadChapter(key: string): Promise<Loaded | null> {
    const ch = chapters?.find((c) => c.key === key) ?? { key, title: '' };
    try {
      // A chapter saved on this phone reads from its files (offline too); otherwise it streams.
      const pages = (await savedChapterPages(props.sourceId, props.mangaKey, key)) ?? (await mangaCall<MangaPageImage[]>('manga.pages', { sourceId: props.sourceId, key: props.mangaKey, chapterKey: key }));
      return { chapter: ch, pages };
    } catch (err) {
      setError(toUiError(err));
      return null;
    }
  }

  // The first chapter, once the list says where it was left.
  useEffect(() => {
    if (!chapters || shown.current) return;
    const ch = chapters.find((c) => c.key === props.chapterKey);
    startPage.current = props.atEnd ? Number.MAX_SAFE_INTEGER : ch && !ch.read && ch.lastPage ? ch.lastPage : 0;
    setError(null);
    void loadChapter(props.chapterKey).then((l) => {
      if (!l || shown.current) return;
      shown.current = true;
      const page = Math.min(l.pages.length - 1, startPage.current ?? 0);
      setLoaded([l]);
      setCur({ chapterKey: l.chapter.key, page });
    });
  }, [chapters]);

  const index = chapters?.findIndex((c) => c.key === cur.chapterKey) ?? -1;
  // Newest first: the next chapter is the one before.
  const nextCh = index > 0 ? chapters?.[index - 1] : undefined;
  const prevCh = index >= 0 ? chapters?.[index + 1] : undefined;
  const curLoaded = loaded.find((l) => l.chapter.key === cur.chapterKey) ?? loaded[0];
  const pageCount = curLoaded?.pages.length ?? 0;
  const chTitle = (chapters?.find((c) => c.key === cur.chapterKey) ?? curLoaded?.chapter)?.title ?? '';

  /** Another chapter from scratch (prev/next buttons, end card). */
  function goTo(ch: MangaChapter | undefined, atEnd = false): void {
    if (!ch) return;
    if (ch.locked) {
      setError({ code: 'LOCKED', message: 'This chapter is locked on the site', retryable: false, offline: false });
      return;
    }
    flush();
    replaceTop({ name: 'mangaReader', sourceId: props.sourceId, key: props.mangaKey, chapterKey: ch.key, ...(props.title ? { title: props.title } : {}), ...(atEnd ? { atEnd: true } : {}) } as unknown as Route);
  }

  const goToRef = useRef(goTo);
  goToRef.current = goTo;

  // ---------- progress ----------
  const pending = useRef<{ chapterKey: string; page: number; pageCount?: number; read: boolean } | null>(null);
  const saveTimer = useRef(0);
  function flush(): void {
    window.clearTimeout(saveTimer.current);
    const p = pending.current;
    pending.current = null;
    if (!p) return;
    // Title and cover: for History when the series isn't in the library.
    const meta = { ...(details?.title || props.title ? { title: details?.title ?? props.title } : {}), ...(details?.cover ? { cover: details.cover } : {}) };
    void mangaCall('manga.progress.set', { sourceId: props.sourceId, key: props.mangaKey, ...p, ...meta })
      .then(() => mangaChanged())
      .catch(() => undefined);
  }
  // The newest flush (it reads this render's details/title): the timer, hide and unmount handlers are made once or
  // earlier, and a captured first-render flush would save History without the series' title and cover.
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    if (!curLoaded || !pageCount) return;
    // A chapter that reads only on the site (one "Read in App" card): History now, the read mark once it was opened
    // there (without a page count the core doesn't count the single card as the last page).
    const webOnly = webOnlyChapter(curLoaded.pages);
    const read = webOnly ? webRead.includes(cur.chapterKey) : cur.page >= pageCount - 1;
    pending.current = { chapterKey: cur.chapterKey, page: cur.page, ...(webOnly && !read ? {} : { pageCount }), read };
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => flushRef.current(), read ? 0 : 800);
  }, [cur.chapterKey, cur.page, pageCount, webRead]);
  useEffect(() => {
    const onHide = (): void => {
      if (document.visibilityState === 'hidden') flushRef.current();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      flushRef.current();
    };
  }, []);

  // ---------- keep awake + brightness ----------
  useEffect(() => {
    if (!prefs.keepAwake || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let gone = false;
    void navigator.wakeLock
      .request('screen')
      .then((l) => {
        if (gone) void l.release();
        else lock = l;
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      void lock?.release();
    };
  }, [prefs.keepAwake]);
  const [brightness, setBrightness] = useState<number | null>(null);
  const original = useRef<number | null>(null);
  const changed = useRef(false);
  const bTimer = useRef(0);
  useEffect(() => {
    void callCore<{ brightness: number }>('native.device')
      .then((d) => {
        original.current = d.brightness;
        setBrightness(d.brightness);
      })
      .catch(() => undefined);
    return () => {
      window.clearTimeout(bTimer.current);
      if (changed.current && original.current !== null) void callCore('native.setBrightness', { value: original.current }).catch(() => undefined);
    };
  }, []);
  function onBrightness(v: number): void {
    setBrightness(v);
    changed.current = true;
    window.clearTimeout(bTimer.current);
    bTimer.current = window.setTimeout(() => void callCore('native.setBrightness', { value: v }).catch(() => undefined), 60);
  }

  // ---------- preload ----------
  useEffect(() => {
    if (!curLoaded) return;
    // Webtoon: the strip's loader asks for at least this many pages past the screen (in order, a few at a time).
    if (!paged) {
      if (scroller.current) setStripMinPages(scroller.current, prefs.preload);
      return;
    }
    // The same address (and CORS mode) the page's own <img> uses, so WebKit's cache serves it: the native relay on
    // the phone; pages needing headers off the phone load through the core, so a plain preload would only waste a request.
    warmPages(curLoaded.pages.slice(cur.page + 1, cur.page + 1 + prefs.preload));
  }, [curLoaded, cur.page, prefs.preload, paged]);

  // ---------- next chapter, before it is asked for ----------
  // 30 % into a chapter: the next one's page list is read at the lowest priority (core net/prefetch.ts, only while
  // the source is idle) so it opens or joins at once; on Wi-Fi its first images are warmed too.
  const warmedNext = useRef('');
  useEffect(() => {
    if (!curLoaded || !nextCh || nextCh.locked || nextCh.downloaded || warmedNext.current === nextCh.key) return;
    if (cur.page + 1 < Math.ceil(pageCount * 0.3)) return;
    const level = prefetchLevel();
    if (level === 'none') return;
    warmedNext.current = nextCh.key;
    void prefetchChapter(props.sourceId, props.mangaKey, nextCh.key).then((r) => level === 'full' && warmPages((r.pages ?? []).slice(0, 3)));
  }, [curLoaded, nextCh, cur.page, pageCount]);

  // ---------- webtoon ----------
  // Start where it was left (once). Joining and dropping chapters keep the place by themselves (KeepPlace).
  useLayoutEffect(() => {
    const sc = scroller.current;
    if (!sc || paged) return;
    if (loaded.length === 1 && startPage.current !== null) {
      const want = Math.min(startPage.current, (loaded[0]?.pages.length ?? 1) - 1);
      startPage.current = null;
      const el = sc.querySelector<HTMLElement>(`[data-page="${want}"]`);
      sc.scrollTop = want > 0 && el ? el.offsetTop : 0;
    }
  }, [loaded, paged]);

  const ticking = useRef(false);
  function onScroll(): void {
    if (ticking.current) return;
    ticking.current = true;
    requestAnimationFrame(() => {
      ticking.current = false;
      const sc = scroller.current;
      if (!sc) return;
      // The page under the screen's upper third is the one being read: a binary search over the pages in strip order
      // (offsetTop is in the scroller's content, which is their offset parent), a handful of reads per frame.
      const line = readingLine(sc);
      const els = sc.querySelectorAll<HTMLElement>('[data-page]');
      let lo = 0;
      let hi = els.length - 1;
      let hit: HTMLElement | undefined;
      while (lo <= hi) {
        const m = (lo + hi) >> 1;
        const el = els[m] as HTMLElement;
        if (el.offsetTop <= line) {
          hit = el;
          lo = m + 1;
        } else hi = m - 1;
      }
      if (hit && hit.offsetTop + hit.offsetHeight > line) {
        const key = hit.dataset['chapter'] ?? '';
        const page = Number(hit.dataset['page']);
        setCur((c) => (c.chapterKey === key && c.page === page ? c : { chapterKey: key, page }));
      }
      // The last page fully scrolled past the bottom: read. Only the chapter being read (the line in its last page or
      // end row): a short chapter after it, all on screen below the line, is not read yet (and isn't current).
      if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4) {
        const last = loaded[loaded.length - 1];
        if (last && last.pages.length && hit?.dataset['chapter'] === last.chapter.key) setCur({ chapterKey: last.chapter.key, page: last.pages.length - 1 });
      }
      // The next chapter joins 2 screens before the strip's end; on Wi-Fi as far ahead as the loader reads (4-6
      // screens), so its first pages are on their way before the end comes into view (only while the strip holds at
      // most 3 chapters: the far one drops out as before).
      const join = loaded.length <= 3 && prefetchLevel() === 'full' ? Math.min(6, aheadScreens(stripSpeed(sc), sc.clientHeight)) : 2;
      if (sc.scrollHeight - sc.scrollTop - sc.clientHeight < sc.clientHeight * join) void appendNext();
    });
  }

  // ---------- auto-scroll (webtoon) ----------
  const auto = useAutoScroll(
    scroller,
    () => readerSettingsFor(id).autoSpeed,
    () => setBars(true),
  );
  useEffect(() => {
    if (paged && auto.mode !== 'off') auto.stop();
  }, [paged]);

  // ---------- full screen: bars hidden → status bar and home indicator hide (src/ui/native/immersive.ts) ----------
  const clean = !bars && !sheet;
  useImmersive(clean);
  // The app's own toasts (download done, update check…) stay off the pages too (manga.css .mg-clean).
  useEffect(() => {
    document.documentElement.classList.toggle('mg-clean', clean);
  }, [clean]);
  useEffect(() => () => document.documentElement.classList.remove('mg-clean'), []);
  // A problem while reading (the next chapter didn't load, a site check): the bars come back with it, never a toast
  // over the clean pages.
  useEffect(() => {
    if (error && loaded.length) setBars(true);
  }, [error]);
  function startAuto(): void {
    setSheet(false);
    setBars(false);
    auto.start();
  }

  // ---------- Auto background: the edge colour of the page being read ----------
  const edges = useRef(new Map<string, [number, number, number]>());
  const [, setEdgeTick] = useState(0);
  function onScan(chapterKey: string, page: number, r: PageScan): void {
    edges.current.set(`${chapterKey}:${page}`, r.edge);
    if (chapterKey === curRef.current.chapterKey && page === curRef.current.page) setEdgeTick((n) => n + 1);
  }
  const curRef = useRef(cur);
  curRef.current = cur;

  async function appendNext(): Promise<void> {
    if (appending || !chapters || paged) return;
    const last = loaded[loaded.length - 1];
    if (!last) return;
    const i = chapters.findIndex((c) => c.key === last.chapter.key);
    const nx = i > 0 ? chapters[i - 1] : undefined;
    if (!nx || nx.locked) return;
    setAppending(true);
    const l = await loadChapter(nx.key);
    setAppending(false);
    if (!l) return;
    setLoaded((old) => (old.some((o) => o.chapter.key === l.chapter.key) ? old : [...old, l]));
  }

  // More than 3 chapters: the oldest go once the strip is still (keeping the place writes the scroll position, which
  // would stop a fling: scroll-still.ts); KeepPlace keeps what is being read where it is. Never the chapter being read
  // (scrolled back up into it): it goes once the reading moves on.
  useEffect(() => {
    const sc = scroller.current;
    if (paged || loaded.length <= 3 || !sc) return;
    const drop = (): void =>
      setLoaded((old) => {
        const n = old.length - 3;
        if (n <= 0) return old;
        const at = scroller.current ? lineAnchor(scroller.current) : null;
        if (at && old.slice(0, n).some((l) => l.chapter.key === at.chapter)) return old;
        return old.slice(n);
      });
    // Auto-scroll has no fling to stop (and the strip is never still while it runs).
    if (auto.mode === 'running') drop();
    else whenStill(sc, null, drop);
  }, [loaded, paged, cur.chapterKey]);
  useEffect(() => {
    if (scroller.current) trackStill(scroller.current);
  });

  function seekPage(p: number): void {
    if (paged) {
      const s = spreads.findIndex((x) => x.kind === 'pages' && x.pages.includes(p));
      if (s >= 0) setSpread(s);
      return;
    }
    const el = scroller.current?.querySelector<HTMLElement>(`[data-section="${cur.chapterKey}"] [data-page="${p}"]`);
    if (el && scroller.current) scroller.current.scrollTop = el.offsetTop;
  }

  // ---------- paged ----------
  const spreads = useMemo(() => (curLoaded ? makeSpreads(curLoaded.pages, mode === 'double') : []), [curLoaded, mode]);
  // Open on the saved page; keep the page when the mode changes.
  useLayoutEffect(() => {
    if (!paged || !spreads.length) return;
    const want = startPage.current ?? cur.page;
    startPage.current = null;
    const p = want === Number.MAX_SAFE_INTEGER ? pageCount - 1 : want;
    const s = spreads.findIndex((x) => x.kind === 'pages' && x.pages.includes(p));
    setSpread(Math.max(0, s));
  }, [spreads, paged]);
  useEffect(() => {
    if (!paged) return;
    const sp = spreads[spread];
    if (sp?.kind === 'pages') {
      const page = sp.pages[sp.pages.length - 1] ?? 0;
      setCur((c) => (c.page === page && c.chapterKey === curLoaded?.chapter.key ? c : { chapterKey: curLoaded?.chapter.key ?? c.chapterKey, page }));
    }
  }, [spread, spreads, paged]);

  const track = useRef<HTMLDivElement>(null);
  /** A spread bigger than the screen (fit width/height, original, smart) starts at its top, and at its right in RTL. */
  function alignSpread(): void {
    const el = track.current?.querySelector<HTMLElement>('.mg-spread.is-current');
    if (!el) return;
    el.scrollTop = 0;
    el.scrollLeft = rtl ? el.scrollWidth : 0;
  }
  useLayoutEffect(alignSpread, [spread, rs.scale, paged]);
  const pageZoom = useRef<{ s: number; x: number; y: number }>({ s: 1, x: 0, y: 0 });
  function applyPageZoom(): void {
    const el = track.current?.querySelector<HTMLElement>('.mg-spread.is-current .mg-zoom');
    const z = pageZoom.current;
    if (el) el.style.transform = z.s === 1 ? '' : `translate(${z.x}px, ${z.y}px) scale(${z.s})`;
    setZoomed(z.s > 1.01);
  }
  function resetPageZoom(): void {
    pageZoom.current = { s: 1, x: 0, y: 0 };
    applyPageZoom();
  }

  function turn(dir: 1 | -1): void {
    if (paged) {
      if (pageZoom.current.s > 1) resetPageZoom();
      const to = spread + dir;
      if (to < 0) return goTo(prevCh, true);
      if (to >= spreads.length) return goTo(nextCh);
      animateTo(dir, () => setSpread(to));
    } else {
      const sc = scroller.current;
      sc?.scrollBy({ top: dir * sc.clientHeight * 0.8, behavior: noMotion() ? 'auto' : 'smooth' });
    }
  }

  /** Slides the track one page (the page follows a swipe, then settles: 300 ms, iOS easing). */
  function animateTo(dir: 1 | -1, done: () => void, from = 0): void {
    const el = track.current;
    const w = el?.clientWidth ?? 0;
    const visualDir = rtl ? dir : -dir;
    if (!el || noMotion() || !w) {
      done();
      return;
    }
    const a = el.animate([{ transform: `translate3d(${from}px,0,0)` }, { transform: `translate3d(${visualDir * w}px,0,0)` }], { duration: 300, easing: 'cubic-bezier(0.32,0.72,0,1)' });
    a.onfinish = () => {
      el.style.transform = '';
      done();
    };
  }

  // ---------- gestures (both modes) ----------
  const gesture = useRef<{ kind: 'none' | 'pinch' | 'swipe' | 'pan' | 'edge'; atL?: boolean; atR?: boolean; d0: number; z0: number; m0: { x: number; y: number }; x0: number; y0: number; t0: number; s0: { x: number; y: number }; sx: number; sy: number; scale: number }>({
    kind: 'none',
    d0: 0,
    z0: 1,
    m0: { x: 0, y: 0 },
    x0: 0,
    y0: 0,
    t0: 0,
    s0: { x: 0, y: 0 },
    sx: 0,
    sy: 0,
    scale: 1,
  });
  const lastTap = useRef(0);
  const tapTimer = useRef(0);

  function onTouchStart(e: TouchEvent): void {
    const g = gesture.current;
    if (e.touches.length === 2) {
      g.kind = 'pinch';
      g.d0 = dist(e.touches);
      g.m0 = mid(e.touches);
      g.z0 = paged ? pageZoom.current.s : zoom.current;
      g.s0 = { x: pageZoom.current.x, y: pageZoom.current.y };
      g.sx = scroller.current?.scrollLeft ?? 0;
      g.sy = scroller.current?.scrollTop ?? 0;
      g.scale = g.z0;
      return;
    }
    const t = e.touches[0] as Touch;
    g.x0 = t.clientX;
    g.y0 = t.clientY;
    g.t0 = performance.now();
    g.s0 = { x: pageZoom.current.x, y: pageZoom.current.y };
    g.kind = paged ? (pageZoom.current.s > 1 ? 'pan' : 'swipe') : 'none';
    // A page wider than the screen scrolls natively; a swipe that starts at its edge (toward that edge) turns.
    const sp = paged ? track.current?.querySelector<HTMLElement>('.mg-spread.is-current') : null;
    if (g.kind === 'swipe' && sp && sp.scrollWidth > sp.clientWidth + 1) {
      g.kind = 'edge';
      g.atL = sp.scrollLeft <= 1;
      g.atR = sp.scrollLeft >= sp.scrollWidth - sp.clientWidth - 1;
    }
  }

  function onTouchMove(e: TouchEvent): void {
    const g = gesture.current;
    if (g.kind === 'pinch' && e.touches.length === 2) {
      e.preventDefault();
      const s = clamp((g.z0 * dist(e.touches)) / g.d0, 1, MAX_ZOOM);
      g.scale = s;
      if (paged) {
        const m = mid(e.touches);
        pageZoom.current = { s, x: g.s0.x + (m.x - g.m0.x), y: g.s0.y + (m.y - g.m0.y) };
        applyPageZoom();
      } else if (strip.current) {
        // Visual only while pinching; committed as a wider strip on release.
        const rel = s / g.z0;
        const box = scroller.current?.getBoundingClientRect();
        const ox = g.sx + g.m0.x - (box?.left ?? 0);
        const oy = g.sy + g.m0.y - (box?.top ?? 0);
        strip.current.style.transformOrigin = `${ox}px ${oy}px`;
        strip.current.style.transform = `scale(${rel})`;
      }
      return;
    }
    const t = e.touches[0];
    if (!t) return;
    const dx = t.clientX - g.x0;
    const dy = t.clientY - g.y0;
    if (g.kind === 'edge' && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) g.kind = (dx > 0 && g.atL) || (dx < 0 && g.atR) ? 'swipe' : 'none';
    if (g.kind === 'pan') {
      e.preventDefault();
      const z = pageZoom.current;
      const el = track.current;
      const maxX = ((el?.clientWidth ?? 0) * (z.s - 1)) / 2;
      const maxY = ((el?.clientHeight ?? 0) * (z.s - 1)) / 2;
      pageZoom.current = { s: z.s, x: clamp(g.s0.x + dx, -maxX, maxX), y: clamp(g.s0.y + dy, -maxY, maxY) };
      applyPageZoom();
    } else if (g.kind === 'swipe' && Math.abs(dx) > Math.abs(dy) && track.current) {
      e.preventDefault();
      track.current.style.transform = `translate3d(${dx}px,0,0)`;
    }
  }

  function onTouchEnd(e: TouchEvent): void {
    const g = gesture.current;
    if (g.kind === 'pinch') {
      if (e.touches.length > 0) return;
      g.kind = 'none';
      if (paged) {
        if (pageZoom.current.s <= 1.02) resetPageZoom();
        return;
      }
      commitStripZoom(g.scale, g.m0);
      return;
    }
    if (g.kind === 'swipe' && track.current) {
      const t = e.changedTouches[0];
      const dx = t ? t.clientX - g.x0 : 0;
      const w = track.current.clientWidth;
      const fast = Math.abs(dx) / Math.max(1, performance.now() - g.t0) > 0.5;
      g.kind = 'none';
      if (Math.abs(dx) > w * 0.2 || (fast && Math.abs(dx) > 30)) {
        const forward = rtl ? dx > 0 : dx < 0;
        const dir: 1 | -1 = forward ? 1 : -1;
        const to = spread + dir;
        if (to < 0 || to >= spreads.length) {
          track.current.style.transform = '';
          if (to < 0) goTo(prevCh, true);
          else goTo(nextCh);
          return;
        }
        animateTo(dir, () => setSpread(to), dx);
      } else if (Math.abs(dx) > 2) {
        const el = track.current;
        el.animate([{ transform: `translate3d(${dx}px,0,0)` }, { transform: 'translate3d(0,0,0)' }], { duration: 250, easing: 'cubic-bezier(0.32,0.72,0,1)' }).onfinish = () => {
          el.style.transform = '';
        };
        el.style.transform = '';
      }
    }
  }

  function commitStripZoom(s: number, focal: { x: number; y: number }): void {
    const sc = scroller.current;
    const el = strip.current;
    if (!sc || !el) return;
    const g = gesture.current;
    const box = sc.getBoundingClientRect();
    const fx = focal.x - box.left;
    const fy = focal.y - box.top;
    const rel = s / g.z0;
    el.style.transform = '';
    el.style.transformOrigin = '';
    zoom.current = s < 1.05 ? 1 : s;
    el.style.width = `${zoom.current * 100}%`;
    setZoomed(zoom.current > 1);
    const r = zoom.current === 1 ? 1 / g.z0 : rel;
    sc.scrollLeft = (g.sx + fx) * r - fx;
    sc.scrollTop = (g.sy + fy) * r - fy;
  }

  function resetZoom(): void {
    if (paged) resetPageZoom();
    else {
      const sc = scroller.current;
      const z = zoom.current;
      gesture.current.z0 = z;
      gesture.current.sx = sc?.scrollLeft ?? 0;
      gesture.current.sy = sc?.scrollTop ?? 0;
      const box = sc?.getBoundingClientRect();
      commitStripZoom(1, { x: (box?.left ?? 0) + (sc?.clientWidth ?? 0) / 2, y: (box?.top ?? 0) + (sc?.clientHeight ?? 0) / 2 });
    }
  }

  /** Double Tap to Zoom: 2x around the finger. */
  function zoomAt(cx: number, cy: number): void {
    if (paged) {
      const r = track.current?.getBoundingClientRect();
      if (!r) return;
      pageZoom.current = { s: 2, x: clamp(r.left + r.width / 2 - cx, -r.width / 2, r.width / 2), y: clamp(r.top + r.height / 2 - cy, -r.height / 2, r.height / 2) };
      applyPageZoom();
      return;
    }
    const g = gesture.current;
    g.z0 = 1;
    g.sx = scroller.current?.scrollLeft ?? 0;
    g.sy = scroller.current?.scrollTop ?? 0;
    commitStripZoom(2, { x: cx, y: cy });
  }

  function onTap(e: MouseEvent): void {
    if (sheet || (e.target as Element).closest('button, a, input, select, .rd-top, .rd-bottom')) return;
    // Auto-scroll on: a tap pauses (the bars show, to change the speed or stop) or resumes. The finger itself only held
    // the strip (auto-scroll.ts), so this click is the one thing that decides.
    if (auto.mode !== 'off' && !paged) {
      const m = auto.toggle();
      setBars(m === 'paused');
      return;
    }
    const now = performance.now();
    const isZoomed = paged ? pageZoom.current.s > 1 : zoom.current > 1;
    if (!isZoomed && rs.doubleTapZoom) {
      if (now - lastTap.current < 300) {
        window.clearTimeout(tapTimer.current);
        lastTap.current = 0;
        zoomAt(e.clientX, e.clientY);
        return;
      }
      lastTap.current = now;
      const x = e.clientX;
      const y = e.clientY;
      tapTimer.current = window.setTimeout(() => act(x, y), 300);
      return;
    }
    // Zoomed: a double tap goes back to fit (single taps wait a moment to tell).
    if (isZoomed) {
      if (now - lastTap.current < 300) {
        window.clearTimeout(tapTimer.current);
        lastTap.current = 0;
        resetZoom();
        return;
      }
      lastTap.current = now;
      const x = e.clientX;
      const y = e.clientY;
      tapTimer.current = window.setTimeout(() => act(x, y), 300);
      return;
    }
    act(e.clientX, e.clientY);
  }

  function act(cx: number, cy: number): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const z = tapZone(cx / w, cy / h, rs.tapZones, paged && rtl, rs.invertTaps);
    if (z === 'menu') setBars((b) => !b);
    else {
      if (bars) setBars(false);
      turn(z === 'next' ? 1 : -1);
    }
  }

  // Arrow keys (and Space) on a keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (sheet) return;
      if (e.key === 'ArrowRight') turn(rtl && paged ? -1 : 1);
      else if (e.key === 'ArrowLeft') turn(rtl && paged ? 1 : -1);
      else if (e.key === ' ' || e.key === 'ArrowDown') turn(1);
      else if (e.key === 'ArrowUp') turn(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Mode switch: zoom back to fit.
  useEffect(() => {
    zoom.current = 1;
    if (strip.current) strip.current.style.width = '';
    pageZoom.current = { s: 1, x: 0, y: 0 };
    setZoomed(false);
  }, [mode]);

  // Touch listeners are non-passive (pinch and swipe stop the native gesture).
  const root = useRef<HTMLDivElement>(null);
  const handlers = useRef({ onTouchStart, onTouchMove, onTouchEnd });
  handlers.current = { onTouchStart, onTouchMove, onTouchEnd };
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const s = (e: TouchEvent): void => handlers.current.onTouchStart(e);
    const m = (e: TouchEvent): void => handlers.current.onTouchMove(e);
    const en = (e: TouchEvent): void => handlers.current.onTouchEnd(e);
    el.addEventListener('touchstart', s, { passive: true });
    el.addEventListener('touchmove', m, { passive: false });
    el.addEventListener('touchend', en, { passive: true });
    el.addEventListener('touchcancel', en, { passive: true });
    return () => {
      el.removeEventListener('touchstart', s);
      el.removeEventListener('touchmove', m);
      el.removeEventListener('touchend', en);
      el.removeEventListener('touchcancel', en);
    };
  }, []);

  // ---------- render ----------
  /**
   * Webtoon: a page above the reading line that changes height (its real size arrived, its crop, it failed) would move
   * what is being read; onSized keeps it in place with a scroll write. The page holds its placeholder height until then
   * (manga.css), and mid-fling the change waits for the strip to be still (settle), so the write never stops a fling.
   * A page ending below the reading line changes at once: nothing being read moves. Auto-scroll has no fling to stop.
   */
  function settle(el: HTMLElement, apply: () => void): void {
    const sc = scroller.current;
    if (!sc || paged || auto.mode !== 'off' || el.offsetTop + el.offsetHeight > readingLine(sc)) apply();
    else whenStill(sc, null, apply);
  }
  function onSized(el: HTMLElement, before: number): void {
    const sc = scroller.current;
    if (el instanceof HTMLImageElement) noteShape(shapesOf(id), `${el.dataset['chapter'] ?? ''}:${el.dataset['page'] ?? ''}`, el.naturalWidth, el.naturalHeight);
    if (paged && el.closest('.mg-spread.is-current')) alignSpread();
    if (!sc || paged) return;
    const delta = el.getBoundingClientRect().height - before;
    if (Math.abs(delta) > 0.01 && el.offsetTop + before <= readingLine(sc)) shiftScroll(sc, delta);
  }
  const markWebRead = (key: string): void => setWebRead((w) => (w.includes(key) ? w : [...w, key]));
  const page = (l: Loaded, p: MangaPageImage, eager: boolean, estimate?: number): VNode => (
    <PageImg
      key={`${l.chapter.key}:${p.index}`}
      sourceId={props.sourceId}
      chapterKey={l.chapter.key}
      page={p}
      eager={eager}
      onSized={onSized}
      onWebRead={() => markWebRead(l.chapter.key)}
      crop={rs.crop ? (paged ? 'all' : 'sides') : undefined}
      scan={rs.bg === 'auto'}
      onScan={(n, r) => onScan(l.chapter.key, n, r)}
      virtual={!paged}
      settle={settle}
      estimate={estimate}
    />
  );
  const reloadAll = (): void => {
    setError(null);
    setChapters(null);
    void mangaCall<MangaChapter[]>('manga.chapters', known).then(setChapters).catch((err: unknown) => setError(toUiError(err)));
  };

  // Webtoon: a chapter after the last one in the strip, not locked (appendNext joins it).
  const lastIn = loaded.length && chapters ? chapters.findIndex((c) => c.key === loaded[loaded.length - 1]?.chapter.key) : -1;
  const moreToJoin = lastIn > 0 && chapters?.[lastIn - 1]?.locked !== true;
  let body: VNode;
  if (error && !loaded.length) body = <div class="mg-reader-state"><ErrorState error={error} onRetry={reloadAll} onSolve={verifyThen(props.sourceId, reloadAll)} /></div>;
  else if (!loaded.length) body = <div class="mg-reader-state"><Spinner size={28} /></div>;
  else if (!paged)
    body = (
      <div class={`mg-scroll${zoomed ? ' is-zoomed' : ''}`} ref={scroller} onScroll={onScroll} data-testid="manga-webtoon">
        <KeepPlace scroller={scroller} deps={[loaded, chapters, appending, rs.gap, rs.sidePad, prefs.preload, rs.crop, rs.bg === 'auto']}>
        <div class={`mg-strip${rs.gap ? ' is-gap' : ''}`} ref={strip} style={rs.sidePad ? { '--mg-side': `${rs.sidePad}%` } : undefined}>
          {loaded.map((l, li) => (
            // One Memo per chapter: a page turn renders none of them, a joining chapter renders only itself.
            <Memo
              key={l.chapter.key}
              deps={[l, li === 0, chapters, prefs.preload, rs.crop, rs.bg === 'auto']}
              render={() => {
                  const i = chapters?.findIndex((c) => c.key === l.chapter.key) ?? -1;
                  const before = li === 0 && i >= 0 ? chapters?.[i + 1] : undefined;
                  const after = i > 0 ? chapters?.[i - 1] : undefined;
                  const title = chapters?.[i]?.title ?? l.chapter.title;
                  // Pages of unknown size stand as tall as this series' pages usually are (read when they mount).
                  const est = shapeEstimate(shapesOf(id).values());
                  return (
                    <section data-section={l.chapter.key}>
                      {li === 0 && before && (
                        <button type="button" class="mg-transition tap tap-dim" onClick={() => goToRef.current(before, true)} data-testid="manga-prev-chapter">
                          <Icon name="chevron.up" size={16} />
                          {before.title}
                        </button>
                      )}
                      {l.pages.map((p) => page(l, p, p.index < prefs.preload + 1, est))}
                      <div class="mg-transition is-end" data-testid="manga-chapter-end">
                        <span class="mg-end-title">Finished {title}</span>
                        {after ? (
                          after.locked ? (
                            <span class="mg-end-sub">
                              <Icon name="lock.fill" size={13} /> {after.title} is locked
                            </span>
                          ) : (
                            <span class="mg-end-sub">Next: {after.title}</span>
                          )
                        ) : (
                          <span class="mg-end-sub">No more chapters yet</span>
                        )}
                      </div>
                    </section>
                  );
              }}
            />
          ))}
          {/* Its space stays while there is a next chapter to join (a failed load taking it away would pull the strip's
              bottom up under the reader: the scroll clamps and the page being read jumps). */}
          {(appending || moreToJoin) && <div class="mg-more">{appending && <Spinner />}</div>}
        </div>
        </KeepPlace>
      </div>
    );
  else {
    const renderSpread = (i: number): VNode | null => {
      const sp = spreads[i];
      if (!sp || !curLoaded) return null;
      const offset = (i - spread) * (rtl ? -100 : 100);
      const cls = `mg-spread${i === spread ? ' is-current' : ''}`;
      if (sp.kind === 'end')
        return (
          <div class={cls} key={`end`} style={{ transform: `translate3d(${offset}%,0,0)` }} data-testid="manga-end-card">
            <div class="mg-endcard">
              <span class="mg-end-title">Finished {chTitle}</span>
              {nextCh ? (
                <button type="button" class="btn btn-tinted btn-medium tap tap-dim" onClick={() => goTo(nextCh)} disabled={nextCh.locked} data-testid="manga-next-chapter">
                  <span>{nextCh.locked ? `${nextCh.title} is locked` : `Next: ${nextCh.title}`}</span>
                </button>
              ) : (
                <span class="mg-end-sub">No more chapters yet</span>
              )}
            </div>
          </div>
        );
      return (
        <div class={cls} key={sp.pages.join('-')} style={{ transform: `translate3d(${offset}%,0,0)` }} data-spread={i}>
          <div class={`mg-zoom${sp.pages.length > 1 ? ' is-double' : ''}${rtl ? ' is-rtl' : ''}`}>
            {sp.pages.map((n) => {
              const p = curLoaded.pages[n];
              return p ? page(curLoaded, p, true) : null;
            })}
          </div>
        </div>
      );
    };
    body = (
      <div class={`mg-paged fit-${rs.scale}${zoomed ? ' is-zoomed' : ''}`} data-testid="manga-paged" data-mode={mode} data-scale={rs.scale}>
        <div class="mg-track" ref={track}>
          {[spread - 1, spread, spread + 1].map(renderSpread)}
        </div>
      </div>
    );
  }

  const shownPage = cur.page;
  const sourceName = mangaSources.value?.find((s) => s.id === props.sourceId)?.name ?? '';
  /** The title in the top bar opens this series' page (chapters, Add to Library): back to it when the reader was opened
   *  from it, else the page opens on top (Back returns to the chapter). */
  const openSeriesPage = (): void => {
    const below = stack.value[stack.value.length - 2]?.route as { name?: string; sourceId?: string; key?: string } | undefined;
    if (below?.name === 'mangaSeries' && below.sourceId === props.sourceId && below.key === props.mangaKey) pop();
    else pushV2({ name: 'mangaSeries', sourceId: props.sourceId, key: props.mangaKey });
  };
  // Double Page: a spread of two reads "Pages 4–5 of 9".
  const sp = paged ? spreads[spread] : undefined;
  const two = sp?.kind === 'pages' && sp.pages.length > 1 ? sp.pages : null;
  const pageLabel = pageCount ? (two ? `Pages ${Math.min(...two) + 1}–${Math.max(...two) + 1}` : `Page ${Math.min(shownPage + 1, pageCount)}`) + ` of ${pageCount}` : '';
  // Background: Auto follows the edge colour of the page being read (black until it is known or when unreadable).
  const edge = rs.bg === 'auto' ? edges.current.get(`${cur.chapterKey}:${cur.page}`) : undefined;
  const bg = rs.bg === 'white' ? '#ffffff' : rs.bg === 'gray' ? '#48484a' : edge ? `rgb(${edge.join(',')})` : '#000000';
  const light = rs.bg === 'white' || (edge !== undefined && isLight(edge));
  const tapOpts: { value: TapZones; label: string }[] = [
    { value: 'edges', label: 'Left & Right' },
    { value: 'lr', label: 'L-Shaped' },
    { value: 'kindle', label: 'Kindle-ish' },
    { value: 'edge', label: 'Edge' },
    { value: 'off', label: 'Off (bars only)' },
  ];
  return (
    <div
      class={`reader theme-black mg-reader${bars ? ' bars-visible' : ''}${light ? ' is-lightbg' : ''}${rs.grayscale ? ' is-gray' : ''}`}
      ref={root}
      onClick={onTap}
      data-testid="screen-manga-reader"
      data-mode={mode}
      data-auto={auto.mode}
      data-bg={rs.bg}
      style={{ '--rd-bg': bg }}
    >
      {body}
      {rs.pageNumber && !bars && pageCount > 0 && (
        <div class="rd-pill is-shown mg-pagenum tabular" data-testid="manga-page-number">
          {two ? `${Math.min(...two) + 1}–${Math.max(...two) + 1}` : Math.min(shownPage + 1, pageCount)} / {pageCount}
        </div>
      )}
      <header class="rd-top mg-top" aria-hidden={!bars}>
        <button type="button" class="rd-icon-btn tap tap-dim" onClick={pop} aria-label="Back" data-testid="manga-reader-back">
          <Icon name="chevron.left" size={22} />
        </button>
        <button type="button" class="mg-top-titles tap tap-dim" onClick={openSeriesPage} aria-label={`Open ${details?.title ?? props.title ?? 'series'} page`} data-testid="manga-reader-series">
          <span class="mg-top-series ellipsis">{details?.title ?? props.title ?? ''}</span>
          <span class="mg-top-sub ellipsis">
            <span class="mg-top-chapter" data-testid="manga-reader-chapter">
              {chTitle}
            </span>
            {sourceName && <span class="mg-top-source">{sourceName}</span>}
          </span>
        </button>
        <span class="mg-top-spacer" aria-hidden="true" />
      </header>
      <footer class="rd-bottom mg-bottom" aria-hidden={!bars}>
        {auto.mode !== 'off' && !paged ? (
          <div class="mg-bar-row mg-auto" data-testid="manga-auto-bar">
            <button type="button" class="rd-icon-btn tap tap-dim" onClick={() => setBars(auto.toggle() === 'paused')} aria-label={auto.mode === 'running' ? 'Pause auto-scroll' : 'Resume auto-scroll'} data-testid="manga-auto-toggle">
              <Icon name={auto.mode === 'running' ? 'pause.fill' : 'play.fill'} size={20} />
            </button>
            <span class="mg-scrub-num" aria-hidden="true">
              Slow
            </span>
            <Slider value={rs.autoSpeed} min={AUTO_SPEED.min} max={AUTO_SPEED.max} step={AUTO_SPEED.step} onInput={(v) => set({ autoSpeed: v })} label="Auto-scroll speed" valueText={`${rs.autoSpeed} points per second`} class="rd-slider" />
            <span class="mg-scrub-num" aria-hidden="true">
              Fast
            </span>
            <button type="button" class="rd-icon-btn tap tap-dim" onClick={() => auto.stop()} aria-label="Stop auto-scroll" data-testid="manga-auto-stop">
              <Icon name="stop.fill" size={18} />
            </button>
          </div>
        ) : (
          <div class={`mg-bar-row${paged && rtl ? ' is-rtl rd-progress-row' : ''}`}>
            <button type="button" class="rd-icon-btn tap tap-dim" disabled={!prevCh} onClick={() => goTo(prevCh)} aria-label="Previous chapter" data-testid="manga-reader-prev">
              <Icon name="backward.end.fill" size={18} />
            </button>
            <span class="mg-scrub-num tabular" data-testid="manga-reader-page" aria-label={pageLabel}>
              {pageCount ? (two ? `${Math.min(...two) + 1}–${Math.max(...two) + 1}` : `${Math.min(shownPage + 1, pageCount)}`) : ''}
            </span>
            {pageCount > 1 ? (
              <Slider value={shownPage} min={0} max={pageCount - 1} step={1} onInput={(v) => seekPage(Math.round(v))} label="Page" valueText={pageLabel} class="rd-slider" />
            ) : (
              <span class="mg-flex" />
            )}
            <span class="mg-scrub-num tabular" aria-hidden="true">
              {pageCount || ''}
            </span>
            <button type="button" class="rd-icon-btn tap tap-dim" disabled={!nextCh || nextCh.locked} onClick={() => goTo(nextCh)} aria-label="Next chapter" data-testid="manga-reader-next">
              <Icon name="forward.end.fill" size={18} />
            </button>
          </div>
        )}
        <div class="mg-bar-row mg-bar-tools">
          <div class="mg-modes" role="group" aria-label="Reading mode">
            {(['webtoon', 'rtl', 'ltr', 'double'] as ReaderMode[]).map((m) => (
              <button
                type="button"
                key={m}
                class={`mg-mode tap tap-dim${m === mode ? ' is-on' : ''}`}
                onClick={() => setSeriesMode(id, m)}
                aria-pressed={m === mode}
                aria-label={m === 'webtoon' ? 'Webtoon' : m === 'rtl' ? 'Right to left' : m === 'ltr' ? 'Left to right' : 'Double page'}
                data-testid={`manga-mode-${m}`}
              >
                <Icon name={m === 'webtoon' ? 'rectangle.portrait' : m === 'double' ? 'rectangle.split.2x1' : m === 'rtl' ? 'arrow.left' : 'arrow.right'} size={20} />
              </button>
            ))}
          </div>
          <span class="mg-flex" />
          {!paged && (
            <button type="button" class={`rd-icon-btn tap tap-dim${auto.mode !== 'off' ? ' is-on' : ''}`} onClick={() => (auto.mode === 'off' ? startAuto() : auto.stop())} aria-pressed={auto.mode !== 'off'} aria-label={auto.mode === 'off' ? 'Start auto-scroll' : 'Stop auto-scroll'} data-testid="manga-auto">
              <Icon name="arrow.down" size={21} />
            </button>
          )}
          <button type="button" class="rd-icon-btn tap tap-dim" onClick={() => setSheet(true)} aria-label="Reader settings" data-testid="manga-reader-settings">
            <Icon name="textformat.size" size={21} />
          </button>
        </div>
      </footer>
      {error && loaded.length > 0 && (
        <div class="mg-toast" role="status" onClick={() => setError(null)}>
          {error.message}
          {needsVerify(error) && (
            <button
              type="button"
              class="btn btn-tinted btn-small tap tap-dim mg-toast-action"
              data-testid="manga-reader-verify"
              onClick={(e) => {
                e.stopPropagation();
                void verifyThen(props.sourceId, () => {
                  setError(null);
                  void appendNext();
                })();
              }}
            >
              Open site to verify
            </button>
          )}
        </div>
      )}
      <Sheet open={sheet} onClose={() => setSheet(false)} title="Reader" detents={['fit', 'large']} dimBackdrop testId="manga-reader-sheet">
        <div class="grouped">
          <Section header="Reading Mode" footer="For this series. Settings › Manhwa sets the default.">
            <div class="sheet-pad">
              <Segmented
                options={[
                  { value: 'webtoon', label: 'Webtoon' },
                  { value: 'rtl', label: 'R to L' },
                  { value: 'ltr', label: 'L to R' },
                  { value: 'double', label: 'Double' },
                ]}
                value={mode}
                onChange={(m) => setSeriesMode(id, m)}
                label="Reading mode"
              />
            </div>
          </Section>
          <Section header="Settings Apply To" footer={scope === 'series' ? 'Only this series. The rest follow All Series.' : 'Every series without its own settings.'}>
            <div class="sheet-pad" data-testid="manga-scope">
              <Segmented
                options={[
                  { value: 'all', label: 'All Series' },
                  { value: 'series', label: 'This Series' },
                ]}
                value={scope}
                onChange={setScope}
                label="Settings apply to"
              />
            </div>
            {own && <Row title="Reset This Series" tint onClick={() => { resetSeriesSettings(id); setScope('all'); }} testId="manga-reset-series" />}
          </Section>
          <Section header="Page Layout">
            {paged ? (
              <SelectRow
                title="Scale"
                value={rs.scale}
                options={([['screen', 'Fit Screen'], ['width', 'Fit Width'], ['height', 'Fit Height'], ['original', 'Original Size'], ['smart', 'Smart Fit']] as [ScaleMode, string][]).map(([value, label]) => ({ value, label }))}
                onChange={(v) => set({ scale: v })}
                testId="manga-scale"
              />
            ) : (
              <>
                <SelectRow title="Side Padding" value={String(rs.sidePad)} options={['0', '5', '10', '15', '20', '25'].map((n) => ({ value: n, label: n === '0' ? 'None' : `${n}%` }))} onChange={(v) => set({ sidePad: Number(v) })} testId="manga-sidepad" />
                <SwitchRow title="Gap Between Pages" checked={rs.gap} onChange={(v) => set({ gap: v })} testId="manga-gap" />
              </>
            )}
            <SwitchRow title="Crop Borders" subtitle={paged ? 'White or black margins' : 'White or black side margins'} checked={rs.crop} onChange={(v) => set({ crop: v })} testId="manga-crop" />
            <SelectRow
              title="Background"
              value={rs.bg}
              options={([['black', 'Black'], ['gray', 'Gray'], ['white', 'White'], ['auto', 'Auto (Page Edge)']] as [ReaderBg, string][]).map(([value, label]) => ({ value, label }))}
              onChange={(v) => set({ bg: v })}
              testId="manga-bg"
            />
            <SwitchRow title="Show Page Number" subtitle="Over the pages while the bars are hidden" checked={rs.pageNumber} onChange={(v) => set({ pageNumber: v })} testId="manga-pagenumber" />
            <SwitchRow title="Grayscale" checked={rs.grayscale} onChange={(v) => set({ grayscale: v })} testId="manga-grayscale" />
          </Section>
          <Section header="Controls">
            <SelectRow title="Tap Zones" value={rs.tapZones} options={tapOpts} onChange={(v) => set({ tapZones: v })} testId="manga-tapzones" />
            <SwitchRow title="Invert Tap Zones" checked={rs.invertTaps} onChange={(v) => set({ invertTaps: v })} testId="manga-invert" />
            <SwitchRow title="Double Tap to Zoom" subtitle="Single taps wait a moment" checked={rs.doubleTapZoom} onChange={(v) => set({ doubleTapZoom: v })} testId="manga-doubletap" />
          </Section>
          {!paged && (
            <Section header="Auto-Scroll" footer="A tap pauses or resumes; scrolling yourself stops it. Keeps going into the next chapter.">
              <div class="sheet-pad mg-bright">
                <Icon name="minus" size={16} />
                <Slider value={rs.autoSpeed} min={AUTO_SPEED.min} max={AUTO_SPEED.max} step={AUTO_SPEED.step} onInput={(v) => set({ autoSpeed: v })} label="Auto-scroll speed" valueText={`${rs.autoSpeed} points per second`} />
                <Icon name="plus" size={16} />
              </div>
              <Row title={auto.mode === 'off' ? 'Start Auto-Scroll' : 'Stop Auto-Scroll'} tint onClick={() => (auto.mode === 'off' ? startAuto() : auto.stop())} testId="manga-auto-start" />
            </Section>
          )}
          <Section header="All Series" footer="Preload and Keep Screen On are the same for every series.">
            <SelectRow
              title="Preload"
              value={String(prefs.preload) as '1' | '2' | '3' | '5' | '8'}
              options={(['1', '2', '3', '5', '8'] as const).map((n) => ({ value: n, label: `${n} ${n === '1' ? 'page' : 'pages'}` }))}
              onChange={(v) => setMangaPrefs({ preload: Number(v) })}
              testId="manga-preload"
            />
            <SwitchRow title="Keep Screen On" checked={prefs.keepAwake} onChange={(v) => setMangaPrefs({ keepAwake: v })} testId="manga-keepawake" />
          </Section>
          {brightness !== null && (
            <Section header="Brightness">
              <div class="sheet-pad mg-bright">
                <Icon name="sun.min" size={16} />
                <Slider value={brightness} min={0} max={1} step={0.01} onInput={onBrightness} label="Brightness" valueText={`${Math.round(brightness * 100)} percent`} />
                <Icon name="sun.max.fill" size={18} />
              </div>
            </Section>
          )}
          {zoomed && (
            <Section>
              <div class="sheet-pad">
                <button type="button" class="btn btn-tinted btn-medium tap tap-dim mg-full" onClick={() => { resetZoom(); setSheet(false); }}>
                  <span>Fit to Screen</span>
                </button>
              </div>
            </Section>
          )}
        </div>
      </Sheet>
    </div>
  );
}
