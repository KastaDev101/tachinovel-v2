/**
 * Browse › Galleries (personal flavor): media sources' photos and videos, drawn in the v2 panel style.
 *
 *  - Browse gets a "Galleries" block above the novel sources (one row per media source, and Add Gallery Source).
 *  - A source: Latest (All / Videos / Photos, with Continue Watching and Following on top) and its two group tabs
 *    (e.g. People / Series) as photo grids with search.
 *  - A group: Follow, and its All / Videos / Photos gallery.
 *  - A post: its video in the app's own player (inline, native fullscreen, picture-in-picture, AirPlay, resume) and its
 *    photos (a swipe viewer with pinch and double-tap zoom, swipe down to close).
 *  - Hold any post for a preview (the video, muted, from a quarter in; or its photos flipping); let go to open it.
 *
 * Everything an adapter returns is untrusted: text goes through esc(), and the core only passes http(s) URLs.
 */
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import type { GroupKind, MediaGroupRef, MediaPage, MediaPhoto, MediaPost, MediaPostDetail, MediaStream, PostFilter } from '../../core/media/contract.ts';
import { callCore } from '../capacitor-client.ts';
import { confirmStep, esc, icon, panel, type Panel, toast } from '../native/panel.ts';
import { peekStart, resumeAt, shortDate } from './media-time.ts';

export { clock, peekStart, resumeAt, shortDate } from './media-time.ts';

export interface MediaSourceInfo {
  id: string;
  name: string;
  site: string;
  version: string;
  icon?: string;
  groupLabels: Record<GroupKind, string>;
  /** Group kinds it lists, in tab order. */
  kinds: GroupKind[];
}

interface GenreEntry {
  key: string;
  name: string;
  sources: { sourceId: string; group: MediaGroupRef; count?: number }[];
}

interface GroupCard extends MediaGroupRef {
  count?: number;
  cover?: string;
}

interface HistoryEntry {
  sourceId: string;
  post: Pick<MediaPost, 'id' | 'title' | 'cover' | 'hasVideo'>;
  at: number;
  position?: number;
  duration?: number;
}

interface FollowEntry {
  sourceId: string;
  group: MediaGroupRef;
  cover?: string;
}

/** following: "<kind>|<id>" of the post's groups that are followed. */
type PostDetail = MediaPostDetail & { position?: number; duration?: number; following: string[] };

export const MEDIA_SOURCES_CHANGED = 'tn-media-sources-changed';
/** Hold this long on a post for its preview. */
export const PEEK_MS = 420;
/** A finger that moves this far before the hold completes is scrolling. */
export const PEEK_SLOP_PX = 10;
/** Save the video position at most this often while it plays. */
const PROGRESS_EVERY_MS = 5000;

const CSS = `
.tn-m-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:12px}
.tn-m-grid.g3{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.tn-m-tile{position:relative;display:block;width:100%;border-radius:14px;overflow:hidden;background:var(--fill-3);aspect-ratio:3/4;
  -webkit-touch-callout:none;touch-action:manipulation;transition:transform .15s var(--ease-ios)}
.tn-m-tile:active,.tn-m-tile.is-held{transform:scale(.96)}
.tn-m-tile img,.tn-m-av img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .25s;-webkit-user-drag:none;pointer-events:none}
.tn-m-tile img.is-in,.tn-m-av img.is-in,.tn-m-ph img.is-in{opacity:1}
.tn-m-cap{position:absolute;left:0;right:0;bottom:0;padding:28px 10px 9px;background:linear-gradient(transparent,rgba(0,0,0,.78));color:#fff;
  font-size:var(--fs-footnote);line-height:1.25;text-align:left;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.tn-m-badge{position:absolute;top:8px;left:8px;display:flex;align-items:center;gap:4px;padding:3px 8px;border-radius:10px;
  background:rgba(0,0,0,.55);color:#fff;font-size:12px;font-weight:600;-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}
.tn-m-resume{position:absolute;left:0;bottom:0;height:3px;background:var(--tint)}
.tn-m-gcard{display:flex;flex-direction:column;align-items:stretch;gap:6px;width:100%;text-align:center;-webkit-touch-callout:none}
.tn-m-av{position:relative;display:block;width:100%;aspect-ratio:1;border-radius:18px;overflow:hidden;background:var(--fill-3)}
.tn-m-gcard:active .tn-m-av{transform:scale(.96)}
.tn-m-gname{font-size:var(--fs-footnote);line-height:1.2;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.tn-m-gcount{font-size:12px;color:var(--label-2);margin-top:-4px}
.tn-m-chips{display:flex;gap:8px;overflow-x:auto;padding:12px 0 2px;margin:0 -16px;padding-left:16px;padding-right:16px;scrollbar-width:none}
.tn-m-chips::-webkit-scrollbar{display:none}
.tn-m-chip{flex:none;min-height:34px;padding:0 14px;border-radius:17px;background:var(--bg-grouped-2);color:var(--label);font-size:var(--fs-subhead,15px);white-space:nowrap}
.tn-m-chip.on{background:var(--tint);color:var(--on-tint);font-weight:600}
.tn-m-shelf{display:flex;gap:10px;overflow-x:auto;margin:0 -16px;padding:4px 16px 2px;scrollbar-width:none;scroll-snap-type:x proximity}
.tn-m-shelf::-webkit-scrollbar{display:none}
.tn-m-shelf>*{flex:none;width:31%;scroll-snap-align:start}
.tn-m-shelf .tn-m-gcard{width:22%}
.tn-m-search{display:flex;gap:8px;align-items:center;margin-top:10px}
.tn-m-search input{flex:1}
.tn-m-more{display:flex;justify-content:center;padding:18px 0 4px;color:var(--label-2);font-size:var(--fs-footnote);min-height:24px}
.tn-m-empty{padding:48px 24px;text-align:center;color:var(--label-2)}
.tn-m-empty b{display:block;color:var(--label);font-size:var(--fs-headline,17px);margin-bottom:6px}
.tn-m-player{position:relative;margin:4px -16px 0;background:#000;aspect-ratio:16/9;overflow:hidden}
.tn-m-player video,.tn-m-player img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000}
.tn-m-player .msg{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;color:#fff;font-size:var(--fs-footnote);text-align:center;padding:16px}
.tn-m-player .spin{width:28px;height:28px;border-radius:50%;border:3px solid rgba(255,255,255,.25);border-top-color:#fff;animation:tn-m-spin .8s linear infinite}
@keyframes tn-m-spin{to{transform:rotate(360deg)}}
.tn-m-title{margin:14px 0 0;font-size:var(--fs-title3,20px);font-weight:600;line-height:1.25;-webkit-user-select:text;user-select:text}
.tn-m-meta{margin-top:4px;color:var(--label-2);font-size:var(--fs-footnote)}
.tn-m-vids{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.tn-m-ph{position:relative;display:block;width:100%;aspect-ratio:2/3;border-radius:8px;overflow:hidden;background:var(--fill-3);-webkit-touch-callout:none}
.tn-m-ph img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .25s;pointer-events:none}
.tn-m-viewer{position:fixed;inset:0;z-index:120;background:#000;color:#fff;touch-action:none;opacity:0;transition:opacity .2s}
.tn-m-viewer.is-open{opacity:1}
.tn-m-track{position:absolute;inset:0;display:flex;overflow-x:auto;overflow-y:hidden;scroll-snap-type:x mandatory;scrollbar-width:none;overscroll-behavior:contain}
.tn-m-track::-webkit-scrollbar{display:none}
.tn-m-slide{position:relative;flex:none;width:100vw;height:100%;scroll-snap-align:center;scroll-snap-stop:always;overflow:hidden}
.tn-m-zoom{position:absolute;inset:0;overflow:hidden;display:flex;align-items:center;justify-content:center}
.tn-m-zoom.is-zoomed{overflow:auto;display:block}
.tn-m-zoom img{max-width:100%;max-height:100%;object-fit:contain;-webkit-user-drag:none;user-select:none;-webkit-touch-callout:none;transition:opacity .2s}
.tn-m-zoom.is-zoomed img{max-width:none;max-height:none}
.tn-m-vbar{position:absolute;left:0;right:0;top:0;display:flex;align-items:center;justify-content:space-between;padding:calc(var(--safe-top) + 4px) 8px 10px;
  background:linear-gradient(rgba(0,0,0,.55),transparent);transition:opacity .2s;z-index:2}
.tn-m-viewer.chrome-off .tn-m-vbar{opacity:0;pointer-events:none}
.tn-m-vbar button{min-width:44px;min-height:44px;display:flex;align-items:center;justify-content:center;color:#fff;background:transparent;border:0}
.tn-m-vbar .n{font-size:15px;font-variant-numeric:tabular-nums}
.tn-m-peek{position:fixed;inset:0;z-index:130;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;
  background:rgba(0,0,0,.45);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);opacity:0;transition:opacity .18s;pointer-events:none}
.tn-m-peek.is-open{opacity:1}
.tn-m-peek .card{position:relative;width:min(86vw,520px);max-height:68vh;aspect-ratio:var(--ar,3/4);border-radius:18px;overflow:hidden;background:#000;
  box-shadow:0 20px 60px rgba(0,0,0,.5);transform:scale(.92);transition:transform .22s var(--ease-ios)}
.tn-m-peek.is-open .card{transform:none}
.tn-m-peek video,.tn-m-peek img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.tn-m-peek .t{max-width:min(86vw,520px);color:#fff;font-size:var(--fs-subhead,15px);font-weight:600;text-align:center;text-shadow:0 1px 6px rgba(0,0,0,.5)}
.tn-m-peek .hint{color:rgba(255,255,255,.75);font-size:12px}
.tn-m-srcicon{position:relative;display:inline-flex;width:42px;height:42px;border-radius:10px;overflow:hidden;background:var(--fill-3);align-items:center;justify-content:center;color:var(--tint);flex:none}
.tn-m-srcicon img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .25s}
.tn-m-srcicon img.is-in{opacity:1}
`;

let styled = false;
function ensureStyle(): void {
  if (styled) return;
  styled = true;
  const s = document.createElement('style');
  s.textContent = CSS;
  document.head.append(s);
}

function fadeIn(root: HTMLElement): void {
  for (const img of root.querySelectorAll<HTMLImageElement>('img[data-fade]')) {
    img.removeAttribute('data-fade');
    if (img.complete && img.naturalWidth > 0) img.classList.add('is-in');
    else {
      img.addEventListener('load', () => img.classList.add('is-in'), { once: true });
      img.addEventListener('error', () => img.remove(), { once: true });
    }
  }
}

function img(url: string | undefined, alt = ''): string {
  return url ? `<img src="${esc(url)}" alt="${esc(alt)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-fade>` : '';
}

function emptyHtml(title: string, message: string): string {
  return `<div class="tn-m-empty"><b>${esc(title)}</b>${esc(message)}</div>`;
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function haptic(): void {
  void Haptics.impact({ style: ImpactStyle.Light }).catch(() => undefined);
}

// ---------------------------------------------------------------------------------------------------------------
// Browse › Galleries block

let sources: MediaSourceInfo[] | null = null;
let loadingSources: Promise<void> | null = null;

export function refreshMediaSources(): Promise<void> {
  loadingSources ??= callCore<MediaSourceInfo[]>('media.sources')
    .then((list) => {
      sources = Array.isArray(list) ? list : [];
      window.dispatchEvent(new Event(MEDIA_SOURCES_CHANGED));
    })
    .catch(() => {
      sources = sources ?? [];
    })
    .finally(() => {
      loadingSources = null;
    });
  return loadingSources;
}

async function addSource(): Promise<void> {
  try {
    const info = await callCore<MediaSourceInfo | null>('media.add');
    if (!info) return;
    await refreshMediaSources();
    toast(`${info.name} added`);
    openSource(info);
  } catch (err) {
    toast(errText(err), true);
  }
}

function sourceIcon(s: MediaSourceInfo): string {
  return `<span class="tn-m-srcicon" aria-hidden="true">${icon('photo.on.rectangle', 22)}${s.icon ? `<img src="${esc(s.icon)}" alt="" referrerpolicy="no-referrer" data-fade>` : ''}</span>`;
}

/** Called from v1-hooks on every Browse re-render: keeps the Galleries block above the novel sources. */
export function addGalleriesBlock(): void {
  const list = document.querySelector<HTMLElement>('[data-testid="screen-browse"] [data-testid="source-list"], [data-testid="source-list"]');
  if (!list) return;
  if (sources === null) {
    void refreshMediaSources();
    return;
  }
  const key = JSON.stringify(sources.map((s) => [s.id, s.name, s.icon, s.kinds]));
  let block = list.querySelector<HTMLElement>(':scope > [data-testid="galleries"]');
  if (block && block.dataset.key === key) return;
  ensureStyle();
  if (!block) {
    block = document.createElement('div');
    block.dataset.testid = 'galleries';
    list.prepend(block);
  }
  block.dataset.key = key;
  const rows = sources
    .map(
      (s) =>
        `<div class="src-row"><button type="button" class="src-main tap tap-row" data-media-src="${esc(s.id)}" data-testid="gallery-${esc(s.id)}">${sourceIcon(s)}<span class="src-text"><span class="src-name ellipsis">${esc(s.name)}</span><span class="src-sub ellipsis">Photos &amp; videos</span></span></button></div>`,
    )
    .join('');
  const genres = sources.some((s) => s.kinds?.includes('genre'))
    ? `<div class="src-row"><button type="button" class="src-main tap tap-row" data-media-genres data-testid="gallery-genres"><span class="tn-m-srcicon" aria-hidden="true">${icon('tag', 20)}</span><span class="src-text"><span class="src-name ellipsis">Genres</span><span class="src-sub ellipsis">One genre across every gallery source</span></span></button></div>`
    : '';
  const add = `<div class="src-row"><button type="button" class="src-main tap tap-row" data-media-add data-testid="gallery-add"><span class="tn-m-srcicon" aria-hidden="true">${icon('plus', 20)}</span><span class="src-text"><span class="src-name ellipsis">${sources.length ? 'Add Gallery Source' : 'Add a Gallery Source'}</span><span class="src-sub ellipsis">A photo &amp; video source file from Files</span></span></button></div>`;
  block.innerHTML = `<h3 class="list-header">Galleries</h3>${genres}${rows}${add}`;
  fadeIn(block);
  if (!block.dataset.wired) {
    block.dataset.wired = '1';
    block.addEventListener('click', (ev) => {
      const t = ev.target as Element;
      const src = t.closest<HTMLElement>('[data-media-src]');
      if (src) {
        const s = sources?.find((x) => x.id === src.dataset.mediaSrc);
        if (s) openSource(s);
        return;
      }
      if (t.closest('[data-media-genres]')) {
        openGenres();
        return;
      }
      if (t.closest('[data-media-add]')) void addSource();
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Grids, paging and hold-to-preview

interface PostGridCtx {
  source: MediaSourceInfo;
  posts: Map<string, MediaPost>;
  /** Resume fractions by post id (Continue Watching bars). */
  resume?: Map<string, number>;
}

function postTile(p: MediaPost, resume?: number): string {
  const badge = p.hasVideo
    ? `<span class="tn-m-badge">${icon('play.fill', 11)}${p.photoCount ? ` ${p.photoCount}` : ''}</span>`
    : `<span class="tn-m-badge">${icon('photo.on.rectangle', 12)}${p.photoCount ? ` ${p.photoCount}` : ''}</span>`;
  return `<button type="button" class="tn-m-tile" data-post="${esc(p.id)}" aria-label="${esc(p.title)}${p.hasVideo ? ', video' : ''}">${img(p.cover)}${badge}<span class="tn-m-cap">${esc(p.title)}</span>${resume ? `<span class="tn-m-resume" style="width:${Math.round(Math.min(1, resume) * 100)}%"></span>` : ''}</button>`;
}

function groupCard(g: GroupCard): string {
  return `<button type="button" class="tn-m-gcard" data-group="${esc(g.kind)}|${esc(g.id)}" aria-label="${esc(g.name)}"><span class="tn-m-av">${img(g.cover)}</span><span class="tn-m-gname">${esc(g.name)}</span>${g.count !== undefined ? `<span class="tn-m-gcount">${g.count}</span>` : ''}</button>`;
}

/** Infinite paging into `grid`: loads page 1 now and the next page when the sentinel nears the screen. */
function pager<T>(
  scroller: HTMLElement,
  host: HTMLElement,
  load: (page: number) => Promise<MediaPage<T>>,
  render: (items: T[]) => string,
  empty: () => string,
  gridClass = 'tn-m-grid',
): { stop: () => void } {
  let page = 1;
  let busy = false;
  let done = false;
  let stopped = false;
  let first = true;
  let failed = false;
  let grid: HTMLElement;
  let more: HTMLElement;
  const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && void next(), { root: scroller, rootMargin: '0px 0px 900px 0px' });
  const start = (): void => {
    page = 1;
    done = false;
    failed = false;
    first = true;
    host.innerHTML = `<div class="${gridClass}" aria-busy="true">${Array.from({ length: 6 }, () => '<span class="tn-m-tile skel"></span>').join('')}</div><div class="tn-m-more"></div>`;
    grid = host.firstElementChild as HTMLElement;
    more = host.lastElementChild as HTMLElement;
    io.disconnect();
    io.observe(more);
    void next();
  };
  const next = async (): Promise<void> => {
    if (busy || done || stopped || failed) return;
    busy = true;
    more.textContent = first ? '' : 'Loading…';
    try {
      const res = await load(page);
      if (stopped) return;
      if (first) {
        grid.innerHTML = '';
        grid.removeAttribute('aria-busy');
        first = false;
      }
      if (res.items.length === 0 && page === 1) {
        host.innerHTML = empty();
        done = true;
        return;
      }
      grid.insertAdjacentHTML('beforeend', render(res.items));
      fadeIn(grid);
      page++;
      done = !res.hasNext;
      more.textContent = '';
    } catch (err) {
      if (stopped) return;
      if (first) {
        host.innerHTML = `<div class="card"><div class="row">${icon('exclamationmark.triangle', 20, 'warn')}<div class="main">${esc(errText(err))}</div></div></div><button type="button" class="btn alt" data-retry>Try Again</button>`;
        host.querySelector('[data-retry]')?.addEventListener('click', start);
        done = true;
        return;
      }
      // Wait for a tap: no automatic retries against a failing site.
      failed = true;
      more.innerHTML = `<button type="button" class="link">Couldn't load more. Try Again</button>`;
      more.querySelector('button')?.addEventListener('click', () => {
        failed = false;
        void next();
      });
    } finally {
      busy = false;
    }
    // Short pages: keep filling until the sentinel is off screen.
    if (!done && !stopped && !failed && more.getBoundingClientRect().top < scroller.getBoundingClientRect().bottom + 600) void next();
  };
  start();
  const stop = (): void => {
    stopped = true;
    io.disconnect();
  };
  return { stop };
}

/** Lazy group pictures: a card with no cover asks the core for its newest post's cover once it nears the screen. */
function lazyGroupCovers(scroller: HTMLElement, root: HTMLElement, source: MediaSourceInfo, groups: Map<string, GroupCard>): () => void {
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const el = e.target as HTMLElement;
        io.unobserve(el);
        const g = groups.get(el.dataset.group ?? '');
        if (!g || g.cover) continue;
        void callCore<{ cover: string | null }>('media.groupCover', { sourceId: source.id, group: { kind: g.kind, id: g.id, name: g.name } })
          .then((r) => {
            if (!r.cover) return;
            g.cover = r.cover;
            const av = el.querySelector('.tn-m-av');
            if (av && !av.querySelector('img')) {
              av.innerHTML = img(r.cover);
              fadeIn(av as HTMLElement);
            }
          })
          .catch(() => undefined);
      }
    },
    { root: scroller, rootMargin: '300px' },
  );
  const scan = (): void => {
    for (const el of root.querySelectorAll<HTMLElement>('.tn-m-gcard:not([data-io])')) {
      el.dataset.io = '1';
      if (!el.querySelector('.tn-m-av img')) io.observe(el);
    }
  };
  const mo = new MutationObserver(scan);
  mo.observe(root, { childList: true, subtree: true });
  scan();
  return () => {
    io.disconnect();
    mo.disconnect();
  };
}

/** Taps open posts/groups; a hold on a post shows its preview, and letting go opens it. */
function wireGrid(root: HTMLElement, ctx: PostGridCtx, groups: Map<string, GroupCard>): void {
  let timer = 0;
  let startX = 0;
  let startY = 0;
  let held: HTMLElement | null = null;
  let peek: Peek | null = null;
  let suppressClick = false;

  const cancel = (): void => {
    clearTimeout(timer);
    timer = 0;
    held?.classList.remove('is-held');
    held = null;
  };

  root.addEventListener('pointerdown', (ev) => {
    const tile = (ev.target as Element).closest<HTMLElement>('[data-post]');
    if (!tile || ev.button !== 0 || !ev.isPrimary || peek) return;
    cancel();
    held = tile;
    startX = ev.clientX;
    startY = ev.clientY;
    timer = window.setTimeout(() => {
      timer = 0;
      const post = ctx.posts.get(tile.dataset.post ?? '');
      if (!post) return;
      haptic();
      tile.classList.add('is-held');
      peek = openPeek(ctx.source, post);
    }, PEEK_MS);
  });
  root.addEventListener('pointermove', (ev) => {
    if (timer && (Math.abs(ev.clientX - startX) > PEEK_SLOP_PX || Math.abs(ev.clientY - startY) > PEEK_SLOP_PX)) cancel();
  });
  // While a preview is open the page must not scroll (a pan would cancel the pointer).
  root.addEventListener(
    'touchmove',
    (ev) => {
      if (peek) ev.preventDefault();
    },
    { passive: false },
  );
  const release = (open: boolean): void => {
    const p = peek;
    const tile = held;
    cancel();
    if (!p) return;
    peek = null;
    p.close();
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 400);
    const post = ctx.posts.get(tile?.dataset.post ?? '');
    if (open && post) openPost(ctx.source, post, { autoplay: true, startAt: p.position() });
  };
  // Let go over the preview to open it; slide off it (or a system cancel) just closes it.
  root.addEventListener('pointerup', (ev) => release(peek?.contains(ev.clientX, ev.clientY) ?? false));
  root.addEventListener('pointercancel', () => release(false));
  root.addEventListener('contextmenu', (ev) => ev.preventDefault());

  root.addEventListener('click', (ev) => {
    if (suppressClick) {
      ev.preventDefault();
      return;
    }
    const t = ev.target as Element;
    const tile = t.closest<HTMLElement>('[data-post]');
    if (tile) {
      const post = ctx.posts.get(tile.dataset.post ?? '');
      if (post) openPost(ctx.source, post, { autoplay: post.hasVideo });
      return;
    }
    const g = t.closest<HTMLElement>('[data-group]');
    if (g) {
      const card = groups.get(g.dataset.group ?? '');
      if (card) openGroup(ctx.source, card);
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Preview (hold)

interface Peek {
  close(): void;
  /** Whether a screen point is over the preview card. */
  contains(x: number, y: number): boolean;
  /** Where the preview video was (so opening continues from there), or undefined. */
  position(): number | undefined;
}

function openPeek(source: MediaSourceInfo, post: MediaPost): Peek {
  ensureStyle();
  const root = document.createElement('div');
  root.className = 'tn-m-peek';
  root.setAttribute('aria-hidden', 'true');
  root.innerHTML = `<div class="card">${post.cover ? `<img src="${esc(post.cover)}" alt="" referrerpolicy="no-referrer">` : ''}</div><div class="t">${esc(post.title)}</div><div class="hint">Let go to open · slide off to cancel</div>`;
  document.body.append(root);
  requestAnimationFrame(() => root.classList.add('is-open'));
  const card = root.querySelector('.card') as HTMLElement;
  let closed = false;
  let video: HTMLVideoElement | null = null;
  let flip = 0;
  void (async () => {
    try {
      const d = await callCore<PostDetail>('media.post', { sourceId: source.id, postId: post.id, peek: true });
      if (closed) return;
      const v = d.videos[0];
      if (v) {
        const s = await callCore<MediaStream>('media.video', { sourceId: source.id, ref: v.ref });
        if (closed) return;
        video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.loop = true;
        video.preload = 'auto';
        video.setAttribute('playsinline', '');
        video.addEventListener('loadedmetadata', () => {
          if (!video) return;
          card.style.setProperty('--ar', `${video.videoWidth || 16}/${video.videoHeight || 9}`);
          video.currentTime = peekStart(video.duration);
          void video.play().catch(() => undefined);
        });
        video.src = s.url;
        card.append(video);
        return;
      }
      const photos = d.photos.slice(0, 10);
      if (photos.length > 1) {
        const first = photos[0];
        if (first?.width && first.height) card.style.setProperty('--ar', `${first.width}/${first.height}`);
        let i = 0;
        const el = card.querySelector('img') ?? card.appendChild(document.createElement('img'));
        const tick = (): void => {
          const p = photos[i % photos.length];
          if (p) el.src = p.url;
          i++;
        };
        tick();
        flip = window.setInterval(tick, 750);
      }
    } catch {
      // the cover stays
    }
  })();
  return {
    close() {
      closed = true;
      clearInterval(flip);
      root.classList.remove('is-open');
      if (video) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
      setTimeout(() => root.remove(), 200);
    },
    position: () => (video && video.currentTime > 0 ? video.currentTime : undefined),
    contains(x, y) {
      const r = card.getBoundingClientRect();
      const pad = 24;
      return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Source screen

type SourceTab = 'latest' | GroupKind;

export function openSource(source: MediaSourceInfo): Panel {
  ensureStyle();
  const p = panel(source.name, 'media-source');
  const posts = new Map<string, MediaPost>();
  const groups = new Map<string, GroupCard>();
  const resume = new Map<string, number>();
  const ctx: PostGridCtx = { source, posts, resume };
  let tab: SourceTab = 'latest';
  let filter: PostFilter = 'all';
  let query = '';
  let stopPager: (() => void) | null = null;
  const stopCovers = lazyGroupCovers(p.body, p.body, source, groups);
  p.onClose(() => {
    stopPager?.();
    stopCovers();
  });

  p.right.innerHTML = `<button type="button" data-act="menu" aria-label="More">${icon('ellipsis.circle', 22)}</button>`;
  p.right.querySelector('[data-act="menu"]')?.addEventListener('click', () => {
    void confirmStep(`Remove ${source.name}?`, 'Its follows and recently viewed list go too. You can add the file again later.', 'Remove').then(async (yes) => {
      if (!yes) return;
      try {
        await callCore('media.remove', { sourceId: source.id });
        await refreshMediaSources();
        p.close();
        toast(`${source.name} removed`);
      } catch (err) {
        toast(errText(err), true);
      }
    });
  });

  const tabs: [SourceTab, string][] = [['latest', 'Latest'], ...(source.kinds ?? ['person', 'series']).map((k): [SourceTab, string] => [k, source.groupLabels[k] ?? k])];

  const render = (): void => {
    stopPager?.();
    stopPager = null;
    const tabBar = `<div class="seg-bar"><div class="segmented" role="tablist" aria-label="Show" style="--n:${tabs.length};--i:${tabs.findIndex(([t]) => t === tab)}"><div class="segmented-thumb"></div>${tabs
      .map(([t, label]) => `<button type="button" role="tab" class="segmented-item${t === tab ? ' is-selected' : ''}" aria-selected="${t === tab}" data-tab="${t}">${esc(label)}</button>`)
      .join('')}</div></div>`;
    const search = `<div class="tn-m-search"><input type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="${tab === 'latest' ? `Search ${esc(source.name)}` : `Search ${esc(source.groupLabels[tab])}`}" value="${esc(query)}" data-search></div>`;
    const chips =
      tab === 'latest' && !query
        ? `<div class="tn-m-chips" role="tablist">${(
            [
              ['all', 'All'],
              ['video', 'Videos'],
              ['photo', 'Photos'],
            ] as const
          )
            .map(([f, label]) => `<button type="button" class="tn-m-chip${f === filter ? ' on' : ''}" data-filter="${f}" role="tab" aria-selected="${f === filter}">${label}</button>`)
            .join('')}</div>`
        : '';
    p.body.innerHTML = `${tabBar}${search}${chips}<div data-shelves></div><div data-list></div>`;
    const list = p.body.querySelector('[data-list]') as HTMLElement;
    if (tab === 'latest') {
      if (!query && filter === 'all') void renderShelves(p.body.querySelector('[data-shelves]') as HTMLElement);
      stopPager = pager(
        p.body,
        list,
        (page) => (query ? callCore<MediaPage<MediaPost>>('media.search', { sourceId: source.id, query, page }) : callCore<MediaPage<MediaPost>>('media.latest', { sourceId: source.id, page, filter })),
        (items) => items.map((x) => (posts.set(x.id, x), postTile(x, resume.get(x.id)))).join(''),
        () => (query ? emptyHtml('No Results', `Nothing on ${source.name} matches "${query}".`) : emptyHtml('Nothing Here', 'This source has no posts of this kind.')),
      ).stop;
    } else {
      const kind = tab;
      stopPager = pager(
        p.body,
        list,
        (page) => callCore<MediaPage<GroupCard>>('media.groups', { sourceId: source.id, kind, page, ...(query ? { query } : {}) }),
        (items) => items.map((g) => (groups.set(`${g.kind}|${g.id}`, g), groupCard(g))).join(''),
        () => emptyHtml('No Results', query ? `No ${source.groupLabels[kind].toLowerCase()} match "${query}".` : 'This source lists none.'),
        'tn-m-grid g3',
      ).stop;
    }
  };

  async function renderShelves(host: HTMLElement): Promise<void> {
    try {
      const [hist, follows] = await Promise.all([callCore<HistoryEntry[]>('media.history'), callCore<FollowEntry[]>('media.follows')]);
      const mine = hist.filter((h) => h.sourceId === source.id);
      const watching = mine.filter((h) => h.post.hasVideo && resumeAt(h.position, h.duration) > 0).slice(0, 12);
      const viewed = mine.filter((h) => !watching.includes(h)).slice(0, 12);
      const fol = follows.filter((f) => f.sourceId === source.id);
      let html = '';
      if (watching.length) {
        html += `<div class="sec">Continue Watching</div><div class="tn-m-shelf">${watching
          .map((h) => {
            const post: MediaPost = { ...h.post };
            posts.set(post.id, post);
            const frac = h.duration && h.position ? h.position / h.duration : 0;
            resume.set(post.id, frac);
            return postTile(post, frac);
          })
          .join('')}</div>`;
      }
      if (fol.length) {
        html += `<div class="sec">Following</div><div class="tn-m-shelf">${fol
          .map((f) => {
            const g: GroupCard = { ...f.group, ...(f.cover ? { cover: f.cover } : {}) };
            groups.set(`${g.kind}|${g.id}`, g);
            return groupCard(g);
          })
          .join('')}</div>`;
      }
      if (viewed.length) {
        html += `<div class="sec">Recently Viewed</div><div class="tn-m-shelf">${viewed
          .map((h) => {
            const post: MediaPost = { ...h.post };
            posts.set(post.id, post);
            return postTile(post);
          })
          .join('')}</div>`;
      }
      if (html && host.isConnected) {
        host.innerHTML = `${html}<div class="sec">Latest</div>`;
        fadeIn(host);
      }
    } catch {
      // shelves are extras
    }
  }

  wireGrid(p.body, ctx, groups);
  p.body.addEventListener('click', (ev) => {
    const t = ev.target as Element;
    const tb = t.closest<HTMLElement>('[data-tab]');
    if (tb) {
      const next = tb.dataset.tab as SourceTab;
      if (next !== tab) {
        tab = next;
        query = '';
        render();
        p.body.scrollTop = 0;
      }
      return;
    }
    const f = t.closest<HTMLElement>('[data-filter]');
    if (f) {
      const next = f.dataset.filter as PostFilter;
      if (next !== filter) {
        filter = next;
        render();
      }
    }
  });
  let debounce = 0;
  p.body.addEventListener('input', (ev) => {
    const input = (ev.target as Element).closest<HTMLInputElement>('[data-search]');
    if (!input) return;
    clearTimeout(debounce);
    const run = (): void => {
      if (input.value.trim() === query) return;
      query = input.value.trim();
      render();
      const again = p.body.querySelector<HTMLInputElement>('[data-search]');
      again?.focus();
      again?.setSelectionRange(again.value.length, again.value.length);
    };
    // Group names filter instantly (the core has them all); post search waits for a pause in typing.
    debounce = window.setTimeout(run, tab === 'latest' ? 450 : 200);
  });
  p.body.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') (ev.target as HTMLElement).blur?.();
  });
  render();
  return p;
}

// ---------------------------------------------------------------------------------------------------------------
// Group screen

export function openGroup(source: MediaSourceInfo, group: GroupCard): Panel {
  ensureStyle();
  const p = panel(group.name, 'media-group');
  const posts = new Map<string, MediaPost>();
  const ctx: PostGridCtx = { source, posts };
  let filter: PostFilter = 'all';
  let following = false;
  let stopPager: (() => void) | null = null;
  p.onClose(() => stopPager?.());

  const drawFollow = (): void => {
    p.right.innerHTML = `<button type="button" data-act="follow" aria-pressed="${following}" aria-label="${following ? 'Unfollow' : 'Follow'}">${icon(following ? 'heart.fill' : 'heart', 22)}</button>`;
  };
  drawFollow();
  void callCore<FollowEntry[]>('media.follows')
    .then((list) => {
      following = list.some((f) => f.sourceId === source.id && f.group.kind === group.kind && f.group.id === group.id);
      drawFollow();
    })
    .catch(() => undefined);
  p.right.addEventListener('click', (ev) => {
    if (!(ev.target as Element).closest('[data-act="follow"]')) return;
    following = !following;
    drawFollow();
    haptic();
    void callCore('media.follow', { sourceId: source.id, group: { kind: group.kind, id: group.id, name: group.name }, on: following })
      .then(() => toast(following ? `Following ${group.name}` : `Unfollowed ${group.name}`))
      .catch((err: unknown) => {
        following = !following;
        drawFollow();
        toast(errText(err), true);
      });
  });

  const render = (): void => {
    stopPager?.();
    const chips = `<div class="tn-m-chips" role="tablist">${(
      [
        ['all', 'All'],
        ['video', 'Videos'],
        ['photo', 'Photos'],
      ] as const
    )
      .map(([f, label]) => `<button type="button" class="tn-m-chip${f === filter ? ' on' : ''}" data-filter="${f}" role="tab" aria-selected="${f === filter}">${label}</button>`)
      .join('')}</div>`;
    const count = group.count !== undefined ? `<p class="note" style="padding-left:0">${group.count} posts</p>` : '';
    p.body.innerHTML = `${count}${chips}<div data-list></div>`;
    stopPager = pager(
      p.body,
      p.body.querySelector('[data-list]') as HTMLElement,
      (page) => callCore<MediaPage<MediaPost>>('media.groupPosts', { sourceId: source.id, group: { kind: group.kind, id: group.id, name: group.name }, page, filter }),
      (items) => items.map((x) => (posts.set(x.id, x), postTile(x))).join(''),
      () => emptyHtml(filter === 'video' ? 'No Videos' : filter === 'photo' ? 'No Photo Sets' : 'Nothing Here', `${group.name} has none on ${source.name}.`),
    ).stop;
  };
  wireGrid(p.body, ctx, new Map());
  p.body.addEventListener('click', (ev) => {
    const f = (ev.target as Element).closest<HTMLElement>('[data-filter]');
    if (!f) return;
    const next = f.dataset.filter as PostFilter;
    if (next === filter) return;
    filter = next;
    render();
  });
  render();
  return p;
}

// ---------------------------------------------------------------------------------------------------------------
// Post screen

export function openPost(source: MediaSourceInfo, post: MediaPost, opts: { autoplay?: boolean; startAt?: number } = {}): Panel {
  ensureStyle();
  const p = panel(post.title || source.name, 'media-post');
  let detail: PostDetail | null = null;
  let video: HTMLVideoElement | null = null;
  let lastSave = 0;
  let current = 0;
  let playToken = 0;

  const save = (force = false): void => {
    if (!video || !detail || !Number.isFinite(video.duration) || video.currentTime <= 0) return;
    const now = Date.now();
    if (!force && now - lastSave < PROGRESS_EVERY_MS) return;
    lastSave = now;
    void callCore('media.progress', { sourceId: source.id, postId: post.id, position: video.currentTime, duration: video.duration }).catch(() => undefined);
  };
  p.onClose(() => {
    save(true);
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
  });

  const playerHtml = (cover?: string): string =>
    `<div class="tn-m-player" data-player>${cover ? `<img src="${esc(cover)}" alt="" referrerpolicy="no-referrer">` : ''}<div class="msg"><span class="spin"></span></div></div>`;

  p.body.innerHTML = `${post.hasVideo ? playerHtml(post.cover) : ''}<h2 class="tn-m-title">${esc(post.title)}</h2><div class="tn-m-meta">${esc(shortDate(post.date))}</div><div data-detail>${'<div class="tn-m-grid g3">' + '<span class="tn-m-ph skel"></span>'.repeat(9) + '</div>'}</div>`;

  async function playVideo(index: number, autoplay: boolean, startAt?: number): Promise<void> {
    if (!detail) return;
    const v = detail.videos[index];
    if (!v) return;
    current = index;
    const token = ++playToken;
    let box = p.body.querySelector<HTMLElement>('[data-player]');
    if (!box) {
      p.body.insertAdjacentHTML('afterbegin', playerHtml(v.poster ?? detail.cover));
      box = p.body.querySelector<HTMLElement>('[data-player]');
      if (!box) return;
    }
    save(true);
    if (video) {
      video.pause();
      video.remove();
      video = null;
    }
    const msg = box.querySelector('.msg') ?? box.appendChild(Object.assign(document.createElement('div'), { className: 'msg' }));
    msg.innerHTML = '<span class="spin"></span>';
    try {
      const s = await callCore<MediaStream>('media.video', { sourceId: source.id, ref: v.ref });
      if (!box.isConnected || token !== playToken) return; // a newer pick won
      for (const old of box.querySelectorAll('video')) {
        old.pause();
        old.remove();
      }
      const el = document.createElement('video');
      el.controls = true;
      el.playsInline = true;
      el.setAttribute('playsinline', '');
      el.preload = 'metadata';
      if (s.poster ?? v.poster ?? detail.cover) el.poster = (s.poster ?? v.poster ?? detail.cover) as string;
      const start = startAt ?? (index === 0 ? resumeAt(detail.position, detail.duration) : 0);
      el.addEventListener(
        'loadedmetadata',
        () => {
          if (start > 0 && start < el.duration) el.currentTime = start;
        },
        { once: true },
      );
      el.addEventListener('playing', () => msg.remove());
      el.addEventListener('canplay', () => msg.remove(), { once: true });
      el.addEventListener('timeupdate', () => index === 0 && save());
      el.addEventListener('pause', () => index === 0 && save(true));
      el.addEventListener('ended', () => index === 0 && save(true));
      el.addEventListener('error', () => {
        msg.innerHTML = `${icon('exclamationmark.triangle', 24)}<span>This video didn't load.</span><button type="button" class="btn alt" style="width:auto;margin:0" data-again>Try Again</button>`;
        box?.append(msg);
        msg.querySelector('[data-again]')?.addEventListener('click', () => void playVideo(index, true));
      });
      el.src = s.url;
      box.querySelector('img')?.remove();
      box.prepend(el);
      video = el;
      if (autoplay) void el.play().catch(() => msg.remove());
      else msg.remove();
    } catch (err) {
      if (token !== playToken) return;
      msg.innerHTML = `${icon('exclamationmark.triangle', 24)}<span>${esc(errText(err))}</span><button type="button" class="btn alt" style="width:auto;margin:0" data-again>Try Again</button>`;
      msg.querySelector('[data-again]')?.addEventListener('click', () => void playVideo(index, true));
    }
  }

  const draw = (d: PostDetail): void => {
    const host = p.body.querySelector('[data-detail]') as HTMLElement;
    const chips = d.groups.length
      ? `<div class="tn-m-chips">${d.groups.map((g) => `<button type="button" class="tn-m-chip${d.following.includes(`${g.kind}|${g.id}`) ? ' on' : ''}" data-group="${esc(g.kind)}|${esc(g.id)}">${esc(g.name)}</button>`).join('')}</div>`
      : '';
    const vids =
      d.videos.length > 1
        ? `<div class="tn-m-vids">${d.videos.map((v, i) => `<button type="button" class="tn-m-chip${i === current ? ' on' : ''}" data-video="${i}">${esc(v.title || `Video ${i + 1}`)}</button>`).join('')}</div>`
        : '';
    const photos = d.photos.length
      ? `<div class="sec" style="padding-left:0">${d.photos.length} ${d.photos.length === 1 ? 'Photo' : 'Photos'}</div><div class="tn-m-grid g3">${d.photos
          .map((ph, i) => `<button type="button" class="tn-m-ph" data-photo="${i}" aria-label="Photo ${i + 1}">${img(ph.url)}</button>`)
          .join('')}</div>`
      : d.videos.length
        ? ''
        : emptyHtml('Nothing to Show', 'This post has no photos or videos the app can open.');
    host.innerHTML = `${vids}${chips}${photos}`;
    fadeIn(host);
  };

  void (async () => {
    try {
      const d = await callCore<PostDetail>('media.post', { sourceId: source.id, postId: post.id });
      detail = d;
      if (!d.videos.length) p.body.querySelector('[data-player]')?.remove();
      draw(d);
      if (d.videos.length) void playVideo(0, opts.autoplay === true, opts.startAt);
    } catch (err) {
      p.body.querySelector('[data-player]')?.remove();
      (p.body.querySelector('[data-detail]') as HTMLElement).innerHTML = `<div class="card" style="margin-top:16px"><div class="row">${icon('exclamationmark.triangle', 20, 'warn')}<div class="main">${esc(errText(err))}</div></div></div>`;
    }
  })();

  p.body.addEventListener('click', (ev) => {
    const t = ev.target as Element;
    const ph = t.closest<HTMLElement>('[data-photo]');
    if (ph && detail) {
      video?.pause();
      openViewer(detail.photos, Number(ph.dataset.photo));
      return;
    }
    const vb = t.closest<HTMLElement>('[data-video]');
    if (vb && detail) {
      void playVideo(Number(vb.dataset.video), true);
      for (const b of p.body.querySelectorAll('[data-video]')) b.classList.toggle('on', b === vb);
      return;
    }
    const g = t.closest<HTMLElement>('[data-group]');
    if (g && detail) {
      const ref = detail.groups.find((x) => `${x.kind}|${x.id}` === g.dataset.group);
      if (ref) {
        video?.pause();
        openGroup(source, ref);
      }
    }
  });
  return p;
}

// ---------------------------------------------------------------------------------------------------------------
// Photo viewer

export const MAX_ZOOM = 4;

export function openViewer(photos: MediaPhoto[], start: number): void {
  ensureStyle();
  const root = document.createElement('div');
  root.className = 'tn-m-viewer';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'Photos');
  root.innerHTML = `<div class="tn-m-track">${photos
    .map((ph, i) => `<div class="tn-m-slide" data-i="${i}"><div class="tn-m-zoom"><img data-src="${esc(ph.url)}" alt="Photo ${i + 1}" decoding="async" referrerpolicy="no-referrer"></div></div>`)
    .join('')}</div><div class="tn-m-vbar"><button type="button" data-close aria-label="Close">${icon('xmark', 22)}</button><span class="n"></span><span style="width:44px"></span></div>`;
  document.body.append(root);
  const track = root.querySelector('.tn-m-track') as HTMLElement;
  const counter = root.querySelector('.n') as HTMLElement;
  let index = Math.max(0, Math.min(start, photos.length - 1));

  const load = (i: number): void => {
    const im = track.querySelector<HTMLImageElement>(`.tn-m-slide[data-i="${i}"] img[data-src]`);
    if (!im) return;
    im.src = im.dataset.src as string;
    im.removeAttribute('data-src');
  };
  const near = (): void => {
    for (let i = index - 2; i <= index + 3; i++) if (i >= 0 && i < photos.length) load(i);
    counter.textContent = `${index + 1} / ${photos.length}`;
  };
  requestAnimationFrame(() => {
    track.scrollLeft = index * track.clientWidth;
    near();
    root.classList.add('is-open');
  });
  let scrollTimer = 0;
  track.addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(() => {
      const i = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
      if (i !== index) {
        unzoom(index);
        index = i;
        near();
      }
    }, 60);
  });

  const close = (): void => {
    root.classList.remove('is-open');
    root.inert = true;
    setTimeout(() => root.remove(), 200);
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);
  root.querySelector('[data-close]')?.addEventListener('click', close);

  // Zoom: double tap toggles 2.5x at the tapped point; pinch (WebKit gesture events) sets 1–4x.
  const zoomOf = new Map<number, number>();
  const zoomBox = (i: number): HTMLElement | null => track.querySelector<HTMLElement>(`.tn-m-slide[data-i="${i}"] .tn-m-zoom`);
  function setZoom(i: number, z: number, cx?: number, cy?: number): void {
    const box = zoomBox(i);
    const im = box?.querySelector('img');
    if (!box || !im) return;
    const scale = Math.min(MAX_ZOOM, Math.max(1, z));
    zoomOf.set(i, scale);
    if (scale <= 1.01) {
      box.classList.remove('is-zoomed');
      im.style.width = '';
      im.style.height = '';
      track.style.overflowX = '';
      return;
    }
    const fx = cx !== undefined ? (box.scrollLeft + cx) / Math.max(1, box.scrollWidth) : 0.5;
    const fy = cy !== undefined ? (box.scrollTop + cy) / Math.max(1, box.scrollHeight) : 0.5;
    // The fitted size, then scaled; the box scrolls (native momentum) to pan.
    const ar = im.naturalWidth && im.naturalHeight ? im.naturalWidth / im.naturalHeight : 2 / 3;
    const fitW = Math.min(box.clientWidth, box.clientHeight * ar);
    box.classList.add('is-zoomed');
    im.style.width = `${fitW * scale}px`;
    im.style.height = `${(fitW * scale) / ar}px`;
    im.style.margin = 'auto';
    track.style.overflowX = 'hidden'; // pan the photo, not the strip
    box.scrollLeft = fx * box.scrollWidth - box.clientWidth / 2;
    box.scrollTop = fy * box.scrollHeight - box.clientHeight / 2;
  }
  function unzoom(i: number): void {
    if ((zoomOf.get(i) ?? 1) > 1) setZoom(i, 1);
  }

  let lastTap = 0;
  let tapTimer = 0;
  root.addEventListener('click', (ev) => {
    if ((ev.target as Element).closest('.tn-m-vbar')) return;
    const now = Date.now();
    if (now - lastTap < 280) {
      clearTimeout(tapTimer);
      lastTap = 0;
      const box = zoomBox(index);
      const r = box?.getBoundingClientRect();
      setZoom(index, (zoomOf.get(index) ?? 1) > 1 ? 1 : 2.5, r ? ev.clientX - r.left : undefined, r ? ev.clientY - r.top : undefined);
      return;
    }
    lastTap = now;
    tapTimer = window.setTimeout(() => root.classList.toggle('chrome-off'), 280);
  });
  let pinchBase = 1;
  root.addEventListener('gesturestart', (ev) => {
    ev.preventDefault();
    pinchBase = zoomOf.get(index) ?? 1;
  });
  root.addEventListener('gesturechange', (ev) => {
    ev.preventDefault();
    const scale = (ev as unknown as { scale: number }).scale;
    setZoom(index, pinchBase * scale);
  });

  // Swipe down (not zoomed) closes.
  let sy = 0;
  let sx = 0;
  let dragging = false;
  root.addEventListener(
    'touchstart',
    (ev) => {
      if (ev.touches.length !== 1 || (zoomOf.get(index) ?? 1) > 1) return;
      const t = ev.touches[0] as Touch;
      sy = t.clientY;
      sx = t.clientX;
      dragging = false;
    },
    { passive: true },
  );
  root.addEventListener(
    'touchmove',
    (ev) => {
      if (ev.touches.length !== 1 || (zoomOf.get(index) ?? 1) > 1) return;
      const t = ev.touches[0] as Touch;
      const dy = t.clientY - sy;
      const dx = Math.abs(t.clientX - sx);
      if (!dragging && dy > 12 && dy > dx * 1.5) dragging = true;
      if (dragging) {
        track.style.transform = `translateY(${Math.max(0, dy)}px)`;
        root.style.backgroundColor = `rgba(0,0,0,${Math.max(0.2, 1 - dy / 500)})`;
      }
    },
    { passive: true },
  );
  const snapBack = (): void => {
    track.style.transition = 'transform .2s';
    track.style.transform = '';
    root.style.backgroundColor = '';
    setTimeout(() => (track.style.transition = ''), 220);
  };
  root.addEventListener('touchend', (ev) => {
    if (!dragging) return;
    dragging = false;
    const t = ev.changedTouches[0];
    const dy = t ? t.clientY - sy : 0;
    if (dy > 120) close();
    else snapBack();
  });
  root.addEventListener('touchcancel', () => {
    if (!dragging) return;
    dragging = false;
    snapBack();
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Universal genre search: every gallery source's genres merged by name; one genre shows a row per source.

export function openGenres(): Panel {
  ensureStyle();
  const p = panel('Genres', 'media-genres');
  let all: GenreEntry[] = [];
  let failedNames: string[] = [];
  let query = '';
  p.right.innerHTML = `<button type="button" data-act="refresh" aria-label="Refresh genres">${icon('arrow.clockwise', 20)}</button>`;

  const draw = (): void => {
    const host = p.body.querySelector<HTMLElement>('[data-genres]');
    if (!host) return;
    const q = query.toLowerCase();
    const shown = q ? all.filter((g) => g.name.toLowerCase().includes(q)) : all;
    host.innerHTML = shown.length
      ? `<div class="tn-m-chips" style="flex-wrap:wrap;overflow:visible;margin:0;padding:12px 0 0">${shown
          .map((g) => `<button type="button" class="tn-m-chip" data-genre="${esc(g.key)}">${esc(g.name)}${g.sources.length > 1 ? ` <span style="opacity:.6">· ${g.sources.length}</span>` : ''}</button>`)
          .join('')}</div>`
      : emptyHtml('No Genres', q ? `No genre matches "${query}".` : 'None of your gallery sources list genres yet.');
    const note = p.body.querySelector('[data-failed]') as HTMLElement;
    note.textContent = failedNames.length ? `Couldn't load genres from ${failedNames.join(', ')}.` : '';
  };

  const load = async (refresh: boolean): Promise<void> => {
    p.body.innerHTML = `<div class="tn-m-search"><input type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Search genres" value="${esc(query)}" data-search></div><p class="note" style="padding-left:0" data-failed></p><div data-genres><div class="tn-m-chips" style="flex-wrap:wrap">${'<span class="tn-m-chip skel" style="width:90px"></span>'.repeat(12)}</div></div>`;
    try {
      if (sources === null) await refreshMediaSources();
      const r = await callCore<{ genres: GenreEntry[]; failed: string[] }>('media.genres', refresh ? { refresh: true } : undefined);
      all = r.genres;
      failedNames = r.failed.map((id) => sources?.find((s) => s.id === id)?.name ?? id);
      draw();
    } catch (err) {
      (p.body.querySelector('[data-genres]') as HTMLElement).innerHTML = `<div class="card"><div class="row">${icon('exclamationmark.triangle', 20, 'warn')}<div class="main">${esc(errText(err))}</div></div></div>`;
    }
  };

  p.right.addEventListener('click', (ev) => {
    if ((ev.target as Element).closest('[data-act="refresh"]')) void load(true);
  });
  p.body.addEventListener('input', (ev) => {
    const input = (ev.target as Element).closest<HTMLInputElement>('[data-search]');
    if (!input) return;
    query = input.value.trim();
    draw();
  });
  p.body.addEventListener('click', (ev) => {
    const b = (ev.target as Element).closest<HTMLElement>('[data-genre]');
    const g = b && all.find((x) => x.key === b.dataset.genre);
    if (g) openGenre(g);
  });
  void load(false);
  return p;
}

export function openGenre(genre: GenreEntry): Panel {
  ensureStyle();
  const p = panel(genre.name, 'media-genre');
  let filter: PostFilter = 'all';
  let gen = 0;

  const render = (): void => {
    const mine = gen + 1;
    gen = mine;
    const list = sources ?? [];
    const withIt = genre.sources.map((x) => ({ ...x, source: list.find((s) => s.id === x.sourceId) })).filter((x): x is typeof x & { source: MediaSourceInfo } => !!x.source);
    const without = list.filter((s) => !genre.sources.some((x) => x.sourceId === s.id));
    const chips = `<div class="tn-m-chips" role="tablist">${(
      [
        ['all', 'All'],
        ['video', 'Videos'],
        ['photo', 'Photos'],
      ] as const
    )
      .map(([f, label]) => `<button type="button" class="tn-m-chip${f === filter ? ' on' : ''}" data-filter="${f}" role="tab" aria-selected="${f === filter}">${label}</button>`)
      .join('')}</div>`;
    p.body.innerHTML = `${chips}${withIt
      .map(
        (x, i) =>
          `<section data-row="${i}"><div class="sec" style="display:flex;justify-content:space-between;align-items:center;padding-left:0">${esc(x.source.name)}<button type="button" class="link" data-all="${i}">See All</button></div><div class="tn-m-shelf">${'<span class="tn-m-tile skel"></span>'.repeat(4)}</div></section>`,
      )
      .join('')}${without.length ? `<p class="note" style="padding-left:0;margin-top:18px">Not on ${esc(without.map((s) => s.name).join(', '))}.</p>` : ''}`;
    withIt.forEach((x, i) => {
      const section = p.body.querySelector(`[data-row="${i}"]`) as HTMLElement;
      const shelf = section.querySelector('.tn-m-shelf') as HTMLElement;
      const posts = new Map<string, MediaPost>();
      wireGrid(section, { source: x.source, posts }, new Map());
      section.querySelector('[data-all]')?.addEventListener('click', () => openGroup(x.source, { ...x.group, ...(x.count !== undefined ? { count: x.count } : {}) }));
      void callCore<MediaPage<MediaPost>>('media.groupPosts', { sourceId: x.source.id, group: x.group, page: 1, filter })
        .then((res) => {
          if (gen !== mine) return;
          shelf.innerHTML = res.items.length
            ? res.items.map((post) => (posts.set(post.id, post), postTile(post))).join('')
            : `<p class="note" style="padding-left:0">None here${filter === 'all' ? '' : ' of this kind'}.</p>`;
          fadeIn(shelf);
        })
        .catch((err: unknown) => {
          if (gen !== mine) return;
          shelf.innerHTML = `<p class="note" style="padding-left:0">${esc(errText(err))}</p>`;
        });
    });
  };
  p.body.addEventListener('click', (ev) => {
    const f = (ev.target as Element).closest<HTMLElement>('[data-filter]');
    if (!f || f.dataset.filter === filter) return;
    filter = f.dataset.filter as PostFilter;
    render();
  });
  p.onClose(() => (gen = -1));
  render();
  return p;
}

/** Install: Browse rows (v1-hooks calls addGalleriesBlock), and refresh the list when sources change. */
export function installGalleries(): void {
  void refreshMediaSources();
}
