/**
 * Tiles on screen, read ahead once the owner rests on them (Wi-Fi only, src/ui/net-policy.ts): when scrolling has
 * been still for DWELL_MS (tiles flicked past are never asked), or a newly drawn screen has settled for SETTLE_MS (its
 * first tiles are what he looks at; a slow site's post page then has seconds of head start), the first MAX visible
 * tiles' pages are asked of the core's idle
 * prefetch (src/core/net/prefetch.ts: lowest priority, only while that source is idle, dropped when another screen
 * asks), so opening one is instant:
 *   - ERO gallery tiles (.tn-m-tile with its Save key "sourceId|postId") -> media.prefetch 'posts';
 *   - Anime tiles (.an-grid [data-id] "sourceId\u0001key") -> anime.prefetch 'series' (details + episode list).
 * (Manhwa's source grid asks for its own tiles: src/ui/manga/source.tsx.) One scope per screen element, so jobs of a
 * screen the owner left are dropped. A tile already asked for in the last ASKED_MS is not asked again.
 * A press on a gallery tile (pressWarm): once the finger has stayed put PRESS_MS (a scroll moves on before that), the
 * post's page and, for a video, its address (core media.warmVideo: background work behind his own calls, kept until
 * the link's expiry) are looked up, so a preview (hold) or a tap joins them on their way
 * (docs/perf/2026-12-31/loading.md).
 */
import { callCore } from './capacitor-client.ts';
import { prefetchLevel } from './net-policy.ts';

const DWELL_MS = 1200;
const SETTLE_MS = 300;
/** A screen that keeps changing (images, counters) is swept at most this long after it first changed. */
const LATEST_MS = 2000;
const MAX = 4;
const ASKED_MS = 120_000;
const PRESS_MS = 80;

let timer = 0;
let scrolledAt = Number.NEGATIVE_INFINITY;
let armedAt = 0;
const asked = new Map<string, number>();
const scopes = new WeakMap<Element, string>();
let nextScope = 0;

function scopeOf(el: Element): string {
  const screen = el.closest('[data-testid^="screen-"]') ?? document.body;
  let s = scopes.get(screen);
  if (!s) scopes.set(screen, (s = `tiles:${++nextScope}`));
  return s;
}

function visible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
}

function sweep(): void {
  if (prefetchLevel() !== 'full') return;
  const now = Date.now();
  for (const [k, at] of asked) if (now - at > ASKED_MS) asked.delete(k);
  // sourceId -> [scope, ids]
  const media = new Map<string, [string, string[]]>();
  const anime = new Map<string, [string, string[]]>();
  let n = 0;
  const take = (into: Map<string, [string, string[]]>, el: Element, sourceId: string, id: string, tag: string): void => {
    const k = `${tag}|${sourceId}|${id}`;
    if (n >= MAX || asked.has(k) || !visible(el)) return;
    asked.set(k, now);
    n++;
    const row = into.get(sourceId) ?? [scopeOf(el), []];
    row[1].push(id);
    into.set(sourceId, row);
  };
  for (const s of document.querySelectorAll<HTMLElement>('.tn-m-tile [data-tsave]')) {
    const key = s.dataset.tsave ?? '';
    const i = key.indexOf('|');
    if (i > 0) take(media, s.closest('.tn-m-tile') ?? s, key.slice(0, i), key.slice(i + 1), 'm');
    if (n >= MAX) break;
  }
  for (const t of document.querySelectorAll<HTMLElement>('.an-grid [data-id]')) {
    if (n >= MAX) break;
    const [sourceId, key] = (t.dataset.id ?? '').split('\u0001');
    if (sourceId && key) take(anime, t, sourceId, key, 'a');
  }
  for (const [sourceId, [scope, ids]] of media) void callCore('media.prefetch', { sourceId, scope, kind: 'posts', ids }).catch(() => undefined);
  for (const [sourceId, [scope, keys]] of anime) void callCore('anime.prefetch', { sourceId, scope, kind: 'series', keys }).catch(() => undefined);
}

/** Video addresses looked up on a press lately ("sourceId|postId" → when; the core keeps each until its link expires). */
const warmedVideos = new Map<string, number>();
const WARMED_MS = 600_000;
function warmVideo(sourceId: string, postId: string): void {
  const k = `${sourceId}|${postId}`;
  const now = Date.now();
  if (now - (warmedVideos.get(k) ?? Number.NEGATIVE_INFINITY) < WARMED_MS) return;
  warmedVideos.set(k, now);
  if (warmedVideos.size > 200) warmedVideos.delete(warmedVideos.keys().next().value as string);
  void callCore('media.warmVideo', { sourceId, postId }).catch(() => warmedVideos.delete(k));
}

let pressTimer = 0;
/**
 * A finger went down on a gallery tile: unless it moves on (pressWarmCancel) within PRESS_MS, the post's page and,
 * for a video, its address are looked up (not in Low Data / Low Power Mode, nor in the background).
 */
export function pressWarm(sourceId: string, postId: string, hasVideo: boolean): void {
  pressWarmCancel();
  if (prefetchLevel() === 'none') return;
  pressTimer = window.setTimeout(() => {
    pressTimer = 0;
    if (hasVideo) warmVideo(sourceId, postId);
    else void callCore('media.prefetch', { sourceId, scope: `press:${sourceId}`, kind: 'posts', ids: [postId] }).catch(() => undefined);
  }, PRESS_MS);
}
/** The finger moved (a scroll), was lifted (a tap opens the post itself) or the press was cancelled. */
export function pressWarmCancel(): void {
  clearTimeout(pressTimer);
  pressTimer = 0;
}

function arm(ms: number): void {
  const now = Date.now();
  if (!timer) armedAt = now;
  clearTimeout(timer);
  // Never later than LATEST_MS after the first change (a busy screen still gets swept), never before `ms` of rest.
  const wait = Math.max(Math.min(ms, armedAt + LATEST_MS - now), 0);
  timer = window.setTimeout(() => {
    timer = 0;
    sweep();
  }, wait);
}

function scrolled(): void {
  scrolledAt = Date.now();
  clearTimeout(timer);
  timer = 0;
  arm(DWELL_MS);
}

function drawn(): void {
  // Right after a scroll the scroll's dwell holds (lazy tiles drawing in mid-flick are not "a new screen").
  arm(Date.now() - scrolledAt < DWELL_MS ? DWELL_MS : SETTLE_MS);
}

/** Once at boot: scrolling anywhere arms the dwell timer, a newly drawn screen the settle timer. */
export function installTilePrefetch(): void {
  if (typeof document === 'undefined') return;
  document.addEventListener('scroll', scrolled, { capture: true, passive: true });
  new MutationObserver(drawn).observe(document.body, { childList: true, subtree: true });
}
