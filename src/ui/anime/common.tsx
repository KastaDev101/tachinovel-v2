/** Small pieces the Anime screens share: async loading, tiles, the cover grid, the progress bar, the demo note. */
import { Capacitor } from '@capacitor/core';
import type { ComponentChildren, VNode } from 'preact';
import { useCallback, useEffect, useRef, useState, type Inputs } from 'preact/hooks';
import { toUiError, type UiError } from '@v1/ui/bridge/client.ts';
import { Icon } from '@v1/ui/components/icon.tsx';
import { attachLongPress } from '@v1/ui/lib/gestures.ts';
import type { AnimeEntry, AnimeFormat, AnimeGroupTag, AnimeStatus, AnimeTitle } from '../../core/anime/contract.ts';
import { displayTitle } from '../../core/anime/playback.ts';
import { animeReselect, type AnimeTab } from '../shell/sections.ts';
import { animeDemo, animeLibraryKeys, animeSources } from './data.ts';
import { tileBackground, tileBox, tileImageUrl, tileImagesOn } from '../tile-image.ts';

export interface Async<T> {
  status: 'loading' | 'ready' | 'error';
  data: T | null;
  error: UiError | null;
  reload: () => Promise<void>;
}

/** Runs `load` (again when `deps` change); keeps the last data while reloading. Stale answers are dropped. */
export function useAsync<T>(load: () => Promise<T>, deps: Inputs): Async<T> {
  const [state, setState] = useState<{ status: Async<T>['status']; data: T | null; error: UiError | null }>({ status: 'loading', data: null, error: null });
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    setState((s) => ({ ...s, status: 'loading' }));
    try {
      const data = await load();
      if (n === seq.current) setState({ status: 'ready', data, error: null });
    } catch (err) {
      if (n === seq.current) setState((s) => ({ status: 'error', data: s.data, error: animeUiError(err) }));
    }
  }, deps);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { ...state, reload };
}

const REMOVED_MESSAGE = 'The site removed this title.';

/** A title the site took down reads as removed (no retry, nothing routed around it). */
export function animeUiError(err: unknown): UiError {
  const e = toUiError(err);
  const reason = (err as { reason?: unknown } | null)?.reason;
  if (reason === 'removed') return { ...e, message: REMOVED_MESSAGE, retryable: false };
  return e;
}

/** The error is a takedown (animeUiError): the series page shows its Removed state instead. */
export const isRemovedTitle = (e: UiError | null | undefined): boolean => e?.message === REMOVED_MESSAGE;

/** Scrolls `scroller` to the top when the Anime tab `tab` is tapped again. */
export function useAnimeReselect(tab: AnimeTab, scroller: { current: HTMLElement | null }): void {
  useEffect(() => {
    let first = true;
    return animeReselect.subscribe((r) => {
      if (first) {
        first = false;
        return;
      }
      if (r.tab === tab) scroller.current?.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }, [tab]);
}

/** "Demo" note while the demo answers (made-up shows, no site contacted). */
export function DemoNote(): VNode | null {
  if (!animeDemo.value) return null;
  return (
    <p class="an-demo" data-testid="anime-demo-note">
      <Icon name="info.circle" size={14} />
      Demo sources: made-up shows, no site is contacted.
    </p>
  );
}

export const nameOf = (t: AnimeTitle | undefined, fallback = ''): string => displayTitle(t) || fallback;

export const FORMAT_LABEL: Record<AnimeFormat, string> = { TV: 'TV', TV_SHORT: 'TV Short', MOVIE: 'Movie', OVA: 'OVA', ONA: 'ONA', SPECIAL: 'Special', MUSIC: 'Music' };
export const STATUS_LABEL: Record<AnimeStatus, string> = { RELEASING: 'Airing', FINISHED: 'Finished', NOT_YET_RELEASED: 'Not Yet Aired', HIATUS: 'On Hiatus', CANCELLED: 'Cancelled' };

/** The thin watched-progress bar (0..1) on covers, stills and rows. */
export function ProgressBar({ value, class: cls }: { value: number | undefined; class?: string }): VNode | null {
  if (value === undefined || !(value > 0)) return null;
  return (
    <span class={`an-progress ${cls ?? ''}`} aria-hidden="true">
      <span style={{ width: `${Math.min(100, Math.max(3, value * 100))}%` }} />
    </span>
  );
}

/**
 * A source's picture address for an <img>: when the source says its images need headers (a Referer: imageHeaders,
 * src/core/anime/js/host.ts), they load through the app's relay (tnvid://, GalleryVideoProxy.swift, which sends
 * them and passes the image's own type through); elsewhere (the PC shell, the web build) the plain address.
 */
export function animeImage(sourceId: string | undefined, url: string | undefined): string | undefined {
  if (!url || !sourceId || !/^https:\/\//i.test(url)) return url;
  const h = animeSources.value?.find((s) => s.id === sourceId)?.imageHeaders;
  if (!h || Object.keys(h).length === 0 || !Capacitor.isNativePlatform()) return url;
  return `tnvid://v?u=${encodeURIComponent(url)}&h=${encodeURIComponent(btoa(JSON.stringify(h)))}`;
}

/**
 * A poster's picture at its own pixel size on the phone (src/ui/tile-image.ts): posters a third of the screen wide,
 * banners and stills up to its full width. A relayed source address (tnvid://, headers) stays as it is.
 */
function posterTile(src: string | undefined, cls: string | undefined): string | null {
  const wide = cls !== undefined && /\b(is-wide|is-still|is-still-sm|an-hero-art)\b/.test(cls);
  if (!tileImagesOn()) return null;
  return tileImageUrl(src, wide ? tileBox(1, 9 / 16) : tileBox(3, 1.5), undefined, true, tileBackground(`an-poster ${cls ?? ''}`.trim()));
}

/** A cover picture with a placeholder (fixed 2:3 box, fades in, no layout shift). */
export function Poster(props: { src?: string | undefined; alt?: string; eager?: boolean; class?: string; children?: ComponentChildren }): VNode {
  const [failed, setFailed] = useState(false);
  // The tile-sized relay load first; if it fails, the plain address, then the placeholder.
  const [plain, setPlain] = useState<string | undefined>(undefined);
  const tile = plain === props.src ? null : posterTile(props.src, props.class);
  const src = tile ?? props.src;
  return (
    <span class={`an-poster ${props.class ?? ''}`}>
      <span class="an-poster-ph" aria-hidden="true">
        <Icon name="tv" size={24} />
      </span>
      {src && !failed && (
        <img
          key={src}
          src={src}
          alt={props.alt ?? ''}
          loading={props.eager ? 'eager' : 'lazy'}
          decoding="async"
          draggable={false}
          onLoad={(e) => e.currentTarget.classList.add('is-loaded')}
          ref={(img) => {
            if (img?.complete && img.naturalWidth > 0) img.classList.add('is-loaded', 'no-fade');
          }}
          onError={() => (tile ? setPlain(props.src) : setFailed(true))}
        />
      )}
      {props.children}
    </span>
  );
}

export interface TileItem {
  id: string;
  /** Its source (its images may need that source's headers). */
  sourceId?: string;
  entry: Pick<AnimeEntry, 'key' | 'title' | 'cover' | 'format' | 'year' | 'episodes' | 'counts' | 'status'> & { group?: AnimeGroupTag | undefined };
  sub?: string;
  badge?: string;
  progress?: number;
}

/** A cover tile: poster (badge top-left, "in library" mark, progress bar), title, one line below. */
export function AnimeTile(props: { item: TileItem; onOpen: () => void; libraryKey?: string; testId?: string; /** Select mode: the check circle (on / off). */ selected?: boolean }): VNode {
  const { item } = props;
  // A season of a longer show is shown as the show (one tile, its name; anime/franchise.ts).
  const name = item.entry.group?.name || nameOf(item.entry.title, item.entry.key);
  const inLib = props.libraryKey ? animeLibraryKeys.value.has(props.libraryKey) : false;
  const selecting = props.selected !== undefined;
  return (
    <button type="button" class={`an-tile tap tap-dim${props.selected ? ' is-selected' : ''}`} onClick={props.onOpen} data-testid={props.testId ?? 'anime-tile'} data-id={item.id} aria-label={name} aria-pressed={selecting ? props.selected : undefined}>
      <Poster src={animeImage(item.sourceId, item.entry.cover)} alt="">
        {selecting && (
          <span class={`select-mark${props.selected ? ' is-on' : ''}`} aria-hidden="true">
            <Icon name={props.selected ? 'checkmark.circle.fill' : 'circle'} size={24} />
          </span>
        )}
        {item.badge && <span class="an-badge tabular">{item.badge}</span>}
        {inLib && (
          <span class="an-inlib" aria-label="In library">
            <Icon name="checkmark" size={11} />
          </span>
        )}
        <ProgressBar value={item.progress} class="is-cover" />
      </Poster>
      <span class="an-tile-title">{name}</span>
      {item.sub && <span class="an-tile-sub ellipsis">{item.sub}</span>}
    </button>
  );
}

/** "3 Seasons · 2 Extras" for a show of several parts (franchise.ts tag; extras = movies, OVAs, specials). */
export function groupLine(g: Pick<AnimeGroupTag, 'seasons' | 'extras'>): string {
  const seasons = g.seasons > 0 ? `${g.seasons} Season${g.seasons === 1 ? '' : 's'}` : '';
  // Movies, OVAs and specials: "Extras" (Apple TV's word), short enough for a tile's one line.
  const extras = g.extras > 0 ? `${g.extras} Extra${g.extras === 1 ? '' : 's'}` : '';
  return [seasons, extras].filter(Boolean).join(' · ');
}

/** "TV · 2026 · 12 eps" under a tile; "3 Seasons · 1 Extra" for a show of several parts. */
export function entryLine(e: Pick<AnimeEntry, 'format' | 'year' | 'episodes' | 'counts'> & { group?: AnimeGroupTag | undefined }): string {
  if (e.group && (e.group.seasons > 1 || e.group.extras > 0)) return groupLine(e.group);
  const eps = e.counts?.sub ?? e.episodes;
  return [e.format ? FORMAT_LABEL[e.format] : '', e.year ? String(e.year) : '', eps ? `${eps} ep${eps === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
}

/** The 3-column cover grid; long-press opens `onLongPress` for that tile. */
export function AnimeGrid(props: { items: readonly TileItem[]; onOpen: (item: TileItem) => void; onLongPress?: (item: TileItem) => void; libraryKey?: (item: TileItem) => string; testId?: string; footer?: ComponentChildren; /** Select mode: the picked tile ids (each tile shows a check circle). */ selected?: ReadonlySet<string> }): VNode {
  const root = useRef<HTMLDivElement>(null);
  const itemsRef = useRef(props.items);
  itemsRef.current = props.items;
  const longRef = useRef(props.onLongPress);
  longRef.current = props.onLongPress;
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    return attachLongPress(el, '[data-id]', (t) => {
      const it = itemsRef.current.find((x) => x.id === t.dataset['id']);
      if (it) longRef.current?.(it);
    });
  }, []);
  return (
    <div class="an-grid" ref={root} data-testid={props.testId}>
      {props.items.map((it) => (
        <AnimeTile key={it.id} item={it} onOpen={() => props.onOpen(it)} {...(props.libraryKey ? { libraryKey: props.libraryKey(it) } : {})} {...(props.selected ? { selected: props.selected.has(it.id) } : {})} />
      ))}
      {props.footer}
    </div>
  );
}

/** Calls `onMore` when the sentinel nears the screen (endless lists; the engine paces the site's requests). */
export function MoreSentinel(props: { onMore: () => void; active: boolean; children?: ComponentChildren }): VNode {
  const el = useRef<HTMLDivElement>(null);
  const cb = useRef(props.onMore);
  cb.current = props.onMore;
  useEffect(() => {
    const node = el.current;
    if (!node || !props.active) return;
    const io = new IntersectionObserver((list) => list.some((e) => e.isIntersecting) && cb.current(), { rootMargin: '600px 0px' });
    io.observe(node);
    return () => io.disconnect();
  }, [props.active]);
  return (
    <div class="an-more" ref={el} data-testid="anime-more-sentinel">
      {props.children}
    </div>
  );
}

/** Seconds → "24m" / "1h 50m". */
export function minutes(sec: number | undefined): string {
  if (!sec || sec <= 0) return '';
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}

/** Epoch seconds → "in 3 days" / "2h ago". */
export function relSeconds(at: number, now = Date.now()): string {
  const d = at * 1000 - now;
  const abs = Math.abs(d);
  const unit = abs < 3600_000 ? [Math.max(1, Math.round(abs / 60_000)), 'min'] : abs < 86400_000 ? [Math.round(abs / 3600_000), 'h'] : [Math.round(abs / 86400_000), abs < 2 * 86400_000 ? 'day' : 'days'];
  return d > 0 ? `in ${unit[0]} ${unit[1]}` : `${unit[0]} ${unit[1]} ago`;
}
