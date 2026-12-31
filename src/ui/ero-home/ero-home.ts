/**
 * ERO › Home, Direction A (docs/design/directions/DECISION.md §6): large title + "N sources · N new" subtitle, the
 * type pills (All · Videos · Photos · Cosplay) that filter every block, the Watch card (Play / Shuffle into a
 * newest-first swipe feed), Continue Watching and Following across every source, a 2×2 of genres, the source cards
 * with their "new" counts (Add Source last) and an endless merged grid (New Today, then Earlier).
 *
 * Data (core media.home / media.homeFeed / media.followNew, service.ts; rules in core/media/home.ts):
 *  - every number is a count of posts that came back from the sources (newer than the source's / person's last
 *    visit); a block with nothing to show is hidden, never drawn with placeholders;
 *  - sources are asked at most 4 at a time and each block fills in as its sources answer; one failing source marks
 *    its own card and the rest carry on; every source failing shows the error box (Try Again, Verify Site, offline);
 *  - Hide AI-made posts and hidden people/genres apply in the core; nothing here shares.
 *
 * Its own lazy script (www/ui-ero-home.js, tools/ui-chunk.ts; lazy.ts loads it, ero-section.ts mounts it). DOM-built
 * like the rest of media-ui (the shell's Preact host owns the pane). Tiles: one 3:4 shape for videos and
 * photo sets (duration pill vs count pill), a source tag in the merged grid, a bookmark only on saved posts.
 */
import { actionSheet } from '@v1/ui/state/actions.ts';
import { selectEroTab } from '../shell/sections.ts';
import { callCore } from '../capacitor-client.ts';
import { esc, icon } from '../native/panel.ts';
import { isCosPost, startOfDay, type HomeType } from '../../core/media/home.ts';
import type { MediaGroupRef, PostFilter } from '../../core/media/contract.ts';
import { formatDuration, qualityBadge, qualityLabel } from '../media/media-filters.ts';
import { compactCount, FANOUT, type FetchPage, likeRedrawSig, genreCount, type HomeFeedPage, type HomeFollow, type HomeWatch, homeFeedOff, homeGridSources, type Item, limiter, newLabel, pickGenres, Rounds, shuffle, subtitleText, timeLeft } from './model.ts';
import {
  addSource,
  ensureGalleryStyle,
  errBox,
  fadeIn,
  type FeedPost,
  type GenreEntry,
  gallerySources,
  gallerySourcesFailed,
  genrePayload,
  haptic,
  img,
  isSavedKey,
  MEDIA_PREFS_CHANGED,
  MEDIA_SEEN,
  MEDIA_SOURCES_CHANGED,
  MEDIA_STATE_CHANGED,
  type MediaSourceInfo,
  openFeed,
  openGallerySearch,
  openGenre,
  openGenres,
  openGroup,
  openHidden,
  openPeek,
  openPost,
  openSource,
  PEEK_MS,
  PEEK_SLOP_PX,
  refreshMediaSources,
  relayOf,
  setTileView,
  tapOk,
  warmFeedStart,
  watchSaved,
} from '../media/media-ui.ts';
// See All lists and Home Feed settings: their own script (src/ui/ero-lists), so this one keeps its budget.
import { eroListsScript } from '../ero-lists/lazy.ts';
import { eroTasteScript } from '../ero-taste/lazy.ts';
import { isLiked, leanFeed, onLikes, tasteReady } from '../media/likes.ts';
import { onNetRefreshed } from '../net-refreshed.ts';
import { pressWarm, pressWarmCancel } from '../tile-prefetch.ts';
import { healHidden } from '../heal/state.ts';

/** The sources ERO › Home draws: without those self-healing found broken (src/ui/heal) until they work again. */
function homeSourcesNow(): readonly MediaSourceInfo[] | null {
  const list = gallerySources();
  const broken = healHidden.peek().ero;
  return list && broken.length ? list.filter((s) => !broken.includes(s.id)) : list;
}

export const HOME_TYPES: { id: HomeType; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'video', label: 'Videos' },
  { id: 'photo', label: 'Photos' },
  { id: 'cos', label: 'Cosplay' },
];
/** Followed people whose "new" count is asked (the row shows them first; the rest show without a count). */
const FOLLOW_COUNTS = 16;

/** The Watch feed's pages: no "new" counts (they would read up to 2 more pages of each source before the first). */
const fetchPage: FetchPage = (args) => callCore<HomeFeedPage>('media.homeFeed', { ...args, counts: false });
/** The merged grid's pages: only the kinds Settings › Home Feed lets in (the Watch feed asks fetchPage, every post). */
const gridPage: FetchPage = (args) => callCore<HomeFeedPage>('media.homeFeed', { ...args, grid: true });

const PILL_FILTER: Record<HomeType, PostFilter> = { all: 'all', video: 'video', photo: 'photo', cos: 'all' };

/** What a Home redraw depends on in the source list (a new name, icon or Home Feed switch redraws it). */
const sourcesKey = (list: readonly MediaSourceInfo[]): string => JSON.stringify(list.map((s) => [s.id, s.name, s.icon, s.homeFeed]));
/** The card / See All line of a source switched out of the merged grid (Settings › ERO › Home Feed). */
export const NOT_IN_HOME = 'Hidden from Home';

// ---------------------------------------------------------------------------------------------------------------
// Styles (scoped to the screen; tokens from the Direction A layer with today's values as fallbacks)

const STYLE = `
.tn-eh{--eh-g:var(--gutter-a,20px);--eh-fill:var(--fill,rgba(120,120,128,.24));--eh-card:var(--bg-2,#1c1c1e)}
.tn-eh .navbar-title{opacity:0;font-size:17px;font-weight:600;letter-spacing:-.02em;transition:opacity .18s}
.tn-eh .navbar.is-collapsed .navbar-title{opacity:1}
.tn-eh .navbar-bg{background:linear-gradient(var(--bg),color-mix(in srgb,var(--bg) 78%,transparent) 46%,transparent);border-bottom:0;bottom:-40px;opacity:0;transition:opacity .18s}
.tn-eh .navbar.is-collapsed .navbar-bg{opacity:1;border-bottom-color:transparent}
.tn-eh .navbar-right{padding-right:calc(var(--eh-g) - 6px)}
.tn-eh-cap{display:flex;align-items:center;height:44px;border-radius:22px;background:var(--glass,rgba(30,30,34,.56));-webkit-backdrop-filter:blur(22px) saturate(190%);backdrop-filter:blur(22px) saturate(190%);box-shadow:0 8px 28px rgba(0,0,0,.42),inset 0 .5px 0 rgba(255,255,255,.16),inset 0 0 0 .5px rgba(255,255,255,.08)}
@media (prefers-color-scheme: light){:root:not([data-appearance=dark]) .tn-eh-cap{background:rgba(255,255,255,.62);box-shadow:0 8px 28px rgba(0,0,40,.13),inset 0 0 0 .5px rgba(0,0,0,.06)}}
:root[data-appearance=light] .tn-eh-cap{background:rgba(255,255,255,.62);box-shadow:0 8px 28px rgba(0,0,40,.13),inset 0 0 0 .5px rgba(0,0,0,.06)}
.tn-eh-cap button{width:44px;height:44px;display:grid;place-items:center;color:var(--label)}
.tn-eh-head{padding:2px var(--eh-g) 0}
.tn-eh-title{margin:0;font-size:34px;line-height:41px;font-weight:700;letter-spacing:-.028em;color:var(--label)}
.tn-eh-sub{margin:2px 0 0;min-height:20px;font-size:15px;line-height:20px;color:var(--label-2);font-variant-numeric:tabular-nums}
.tn-eh-pills{display:flex;gap:8px;overflow:visible;padding:14px var(--eh-g) 2px;scrollbar-width:none}
.tn-eh-pills::-webkit-scrollbar{display:none}
.tn-eh-pills button{flex:1 1 0;min-width:0;white-space:nowrap;height:36px;padding:0 8px;border-radius:18px;background:var(--eh-fill);color:var(--label);font-size:15px;line-height:20px;font-weight:600;letter-spacing:-.015em}
.tn-eh-pills button[aria-selected=true]{background:var(--label);color:var(--bg)}
.tn-eh-sec{margin-top:26px}
.tn-eh-sec[hidden]{display:none}
.tn-eh-sh{display:flex;align-items:center;gap:6px;margin:0 var(--eh-g) 11px;font-size:22px;line-height:28px;font-weight:700;letter-spacing:-.022em;color:var(--label);text-align:left}
.tn-eh-sh .chev{color:var(--label-3);display:inline-flex}
.tn-eh-row{display:flex;gap:12px;overflow-x:auto;padding:0 var(--eh-g);scroll-padding-inline:var(--eh-g);scroll-snap-type:x proximity;scrollbar-width:none}
.tn-eh-row::-webkit-scrollbar{display:none}
.tn-eh-row>*{flex:none;scroll-snap-align:start}
.tn-eh img{display:block;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .2s}
.tn-eh img.is-in{opacity:1}
.tn-eh .skel{background:var(--skeleton,rgba(255,255,255,.08))}
/* Watch card */
.tn-eh-hero{position:relative;margin:16px var(--eh-g) 0;height:236px;border-radius:22px;overflow:hidden;background:#2a1a2a;color:#fff;isolation:isolate}
.tn-eh-hero .art{position:absolute;inset:-30px;z-index:-2;filter:blur(26px) saturate(140%);transform:scale(1.1)}
.tn-eh-hero::after{content:'';position:absolute;inset:0;z-index:-1;background:linear-gradient(90deg,rgba(0,0,0,.55),rgba(0,0,0,.18) 60%,rgba(0,0,0,.05))}
.tn-eh-hero .txt{position:absolute;left:24px;top:26px;right:150px}
.tn-eh-hero .eyebrow{font-size:12px;line-height:16px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;opacity:.78}
.tn-eh-hero h2{margin:4px 0 0;font-size:26px;line-height:30px;font-weight:700;letter-spacing:-.025em}
.tn-eh-hero .meta{margin-top:6px;font-size:13px;line-height:18px;opacity:.86;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tn-eh-hero .acts{position:absolute;left:24px;bottom:24px;display:flex;gap:12px}
.tn-eh-hero .play{height:44px;padding:0 22px 0 18px;border-radius:22px;background:#fff;color:#000;display:inline-flex;align-items:center;gap:8px;font-size:17px;font-weight:600}
.tn-eh-hero .shuf{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;color:#fff;background:rgba(255,255,255,.18);-webkit-backdrop-filter:blur(20px) saturate(180%);backdrop-filter:blur(20px) saturate(180%);box-shadow:inset 0 1px 0 rgba(255,255,255,.25)}
.tn-eh-deck{position:absolute;right:20px;top:30px;width:118px;height:180px}
.tn-eh-deck .c{position:absolute;width:96px;height:170px;border-radius:14px;overflow:hidden;background:rgba(255,255,255,.12);box-shadow:0 10px 26px rgba(0,0,0,.45)}
.tn-eh-deck .c.back{right:22px;top:6px;transform:rotate(-8deg)}
.tn-eh-deck .c.front{right:0;top:0;transform:rotate(4deg)}
.tn-eh-deck .c .tn-eh-dur{right:8px;bottom:8px}
/* tiles */
.tn-eh-dur,.tn-eh-cnt{position:absolute;right:6px;bottom:6px;height:20px;padding:0 7px;border-radius:10px;display:inline-flex;align-items:center;gap:3px;background:rgba(0,0,0,.55);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);color:#fff;font-size:11.5px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1}
.tn-eh-q{position:absolute;left:6px;top:6px;height:18px;padding:0 5px;border-radius:5px;background:rgba(0,0,0,.55);color:#fff;font-size:10.5px;font-weight:700;display:inline-flex;align-items:center}
.tn-eh-tag{position:absolute;left:6px;bottom:6px;height:18px;padding:0 5px;border-radius:5px;background:rgba(0,0,0,.55);color:#fff;font-size:10.5px;font-weight:700;display:inline-flex;align-items:center}
.tn-eh-saved{position:absolute;right:6px;top:6px;width:26px;height:26px;border-radius:13px;display:grid;place-items:center;background:rgba(20,20,24,.55);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);color:#ffd166}
.tn-eh-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;padding:0 var(--eh-g)}
.tn-eh-tile{position:relative;aspect-ratio:3/4;border-radius:6px;overflow:hidden;background:var(--cover-placeholder,#1c1c1e);content-visibility:auto;contain-intrinsic-size:auto 170px;-webkit-touch-callout:none}
.tn-eh-grid>.tn-eh-tile:nth-child(1){border-top-left-radius:14px}
.tn-eh-grid>.tn-eh-tile:nth-child(3){border-top-right-radius:14px}
.tn-eh-tile.is-held{transform:scale(.96);transition:transform .15s}
.tn-eh-div{grid-column:1/-1;margin:14px 0 6px;font-size:13px;font-weight:600;color:var(--label-2);text-transform:uppercase;letter-spacing:.04em}
.tn-eh-more{grid-column:1/-1;height:1px}
/* Continue Watching */
.tn-eh-cw{width:220px;text-align:left;color:var(--label)}
.tn-eh-cw .art{position:relative;height:124px;border-radius:12px;overflow:hidden;background:var(--cover-placeholder,#1c1c1e)}
.tn-eh-cw .bar{position:absolute;left:0;right:0;bottom:0;height:3px;background:rgba(255,255,255,.28)}
.tn-eh-cw .bar i{display:block;height:100%;background:#fff}
.tn-eh-cw b{display:block;margin-top:8px;font-size:15px;line-height:20px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tn-eh-cw span{display:block;font-size:13px;line-height:18px;color:var(--label-2);font-variant-numeric:tabular-nums}
/* Following */
.tn-eh-fo{width:72px;padding-top:4px;text-align:center;color:var(--label)}
.tn-eh-fo .av{position:relative;width:64px;height:64px;margin:0 auto;border-radius:50%;overflow:hidden;background:var(--eh-fill);display:grid;place-items:center;font-size:24px;font-weight:700;color:var(--label-2)}
.tn-eh-fo .av img{position:absolute;inset:0}
.tn-eh-fo.is-new .av{box-shadow:0 0 0 2px var(--bg),0 0 0 4px var(--tint)}
.tn-eh-fo b{display:block;margin-top:8px;font-size:12px;line-height:16px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tn-eh-fo span{display:block;min-height:14px;font-size:11px;line-height:14px;color:var(--label-2)}
.tn-eh-fo.is-new span{color:var(--tint)}
/* Genres */
.tn-eh-genres{display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:0 var(--eh-g)}
.tn-eh-gen{position:relative;height:92px;border-radius:14px;overflow:hidden;background:var(--eh-card);color:#fff;text-align:left}
.tn-eh-gen::after{content:'';position:absolute;inset:0;background:linear-gradient(transparent 30%,rgba(0,0,0,.7))}
.tn-eh-gen b{position:absolute;left:14px;bottom:10px;right:56px;z-index:1;font-size:17px;line-height:22px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tn-eh-gen i{position:absolute;right:14px;bottom:12px;z-index:1;font-style:normal;font-size:13px;font-weight:600;opacity:.8;font-variant-numeric:tabular-nums}
/* Sources */
.tn-eh-src{width:132px;min-height:112px;padding:14px;border-radius:16px;background:var(--eh-card);text-align:left;color:var(--label);display:flex;flex-direction:column}
.tn-eh-src .ic{position:relative;width:36px;height:36px;border-radius:9px;overflow:hidden;background:var(--eh-fill);display:grid;place-items:center;color:var(--label-2)}
.tn-eh-src .ic img{position:absolute;inset:0}
.tn-eh-src b{margin-top:auto;padding-top:12px;font-size:15px;line-height:20px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tn-eh-src span{min-height:18px;font-size:13px;line-height:18px;color:var(--label-2);font-variant-numeric:tabular-nums}
.tn-eh-src span.is-new{color:var(--tint)}
.tn-eh-src span.is-err{color:var(--red,#ff6961)}
.tn-eh-src.add{background:transparent;box-shadow:inset 0 0 0 1px var(--separator)}
.tn-eh-src.add .ic{color:var(--tint)}
/* See All lists (see-all.ts): grouped inset lists (§5.7), 40 pt round avatars / 29 pt icon tiles, the new count in tint */
.tn-v .tn-eh-list{margin-top:8px;border-radius:12px;background:var(--bg-2,var(--bg-grouped-2))}
.tn-v .tn-eh-list .row{min-height:56px;padding:8px 16px;gap:12px}
.tn-v .tn-eh-list>*+*::before{left:68px}
.tn-v .tn-eh-list .row b{font-size:var(--fs-body,17px);line-height:22px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tn-eh-lav{position:relative;flex:none;width:40px;height:40px;border-radius:50%;overflow:hidden;background:var(--eh-fill,rgba(120,120,128,.24));display:grid;place-items:center;font-size:17px;font-weight:700;color:var(--label-2)}
.tn-eh-lav img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .25s}
.tn-eh-lav img.is-in,.tn-eh-lic img.is-in{opacity:1}
.tn-v .row.is-new .tn-eh-lav{box-shadow:0 0 0 2px var(--bg-2,#1c1c1e),0 0 0 4px var(--tint)}
.tn-eh-lic{position:relative;flex:none;width:40px;height:40px;border-radius:10px;overflow:hidden;background:var(--fill,rgba(120,120,128,.24));display:grid;place-items:center;color:var(--label-2)}
.tn-eh-lic img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .25s}
.tn-eh-ladd .tn-eh-lic{color:var(--tint)}
.tn-v .tn-eh-ladd{margin-top:24px}
.tn-v .tn-eh-lnew{font-size:var(--fs-subhead,15px)}
.tn-v .row.is-new .tn-eh-lnew{color:var(--tint);font-weight:600}
.tn-v .tn-eh-lnew.is-err{color:var(--red,#ff6961)}
.tn-v .tn-eh-lnote{padding:8px 4px 0}
.tn-v .tn-eh-list .skel{display:block;border-radius:4px;background:var(--fill-3,rgba(120,120,128,.16))}
.tn-eh-empty{margin:40px var(--eh-g) 0;text-align:center;color:var(--label-2)}
.tn-eh-empty b{display:block;margin:10px 0 4px;font-size:20px;color:var(--label)}
.tn-eh-empty button{margin-top:16px;height:44px;padding:0 20px;border-radius:22px;background:var(--tint);color:var(--on-tint);font-weight:600}
.tn-eh-note{margin:0 var(--eh-g);font-size:13px;color:var(--label-2)}
`;

let styled = false;
function ensureStyle(): void {
  ensureGalleryStyle();
  if (styled) return;
  styled = true;
  const s = document.createElement('style');
  s.textContent = STYLE;
  document.head.append(s);
}

// ---------------------------------------------------------------------------------------------------------------
// Markup

function sectionHead(title: string, attrs = ''): string {
  return attrs
    ? `<button type="button" class="tn-eh-sh tap" ${attrs}>${esc(title)}<span class="chev" aria-hidden="true">${icon('chevron.right', 18)}</span></button>`
    : `<h3 class="tn-eh-sh">${esc(title)}</h3>`;
}

function tile(it: Item, index: number, tagged: boolean, sourceIndex: Map<string, number>): string {
  const p = it.post;
  const relay = relayOf(it.source);
  const len = p.durationSec !== undefined && p.durationSec > 0 ? p.durationSec : undefined;
  // Resolution top left, as on every gallery tile (media-ui postTile); a length or resolution the list didn't carry is
  // asked for once the tile is on screen (media-ui's tile fill-in: data-lsid / data-hsid + data-fid, setTileView).
  const q = p.hasVideo ? qualityBadge(p.height, p.soft) : null;
  const sid = esc(it.source.id);
  const fill = p.hasVideo ? `${len === undefined ? ` data-lsid="${sid}"` : ''}${q === null ? ` data-hsid="${sid}"` : ''}` : '';
  const pill = p.hasVideo
    ? `<span class="tn-eh-dur">${len !== undefined ? formatDuration(len) : icon('play.fill', 10)}</span>`
    : `<span class="tn-eh-cnt">${icon('square.on.square', 11)}${p.photoCount ? ` ${p.photoCount}` : ''}</span>`;
  const tag = tagged ? `<span class="tn-eh-tag" title="${esc(it.source.name)}">S${(sourceIndex.get(it.source.id) ?? 0) + 1}</span>` : '';
  const saved = isSavedKey(it.key) ? `<span class="tn-eh-saved" data-ehsaved aria-hidden="true">${icon('bookmark.fill', 14)}</span>` : '';
  const spoken = `${p.hasVideo ? ', video' : ', photos'}${len !== undefined ? `, ${Math.max(1, Math.round(len / 60))} minutes` : ''}${q ? `, ${q}` : ''}${p.photoCount && !p.hasVideo ? `, ${p.photoCount} photos` : ''}, ${it.source.name}${saved ? ', saved' : ''}`;
  return `<button type="button" class="tn-eh-tile" data-ehidx="${index}" data-skey="${esc(it.key)}" data-fid="${esc(p.id)}"${fill} data-hv="${p.hasVideo ? 1 : 0}" data-cos="${isCosPost(p) ? 1 : 0}" aria-label="${esc(p.title)}${spoken}">${img(p.cover, '', relay)}${q ? `<span class="tn-eh-q">${q}</span>` : ''}${pill}${tag}${saved}</button>`;
}

// ---------------------------------------------------------------------------------------------------------------
// The screen

interface HomeHandle {
  /** The tab came back into view: redraw what changed while it was away (cheap: the core caches lists). */
  shown(): void;
  /**
   * Another tab or section is in front: the Home's content (the grid's thousands of nodes, its pictures and their
   * watchers) leaves the page, kept whole in memory with its scroll place; `unpark` puts it back in the same frame.
   */
  park(): void;
  unpark(): void;
}

const handles = new WeakMap<HTMLElement, HomeHandle>();

/** Fills an ERO › Home screen (ero-section.ts builds its frame) and keeps it current. */
export function mountEroHome(el: HTMLElement, openSettings: () => void): void {
  ensureStyle();
  el.classList.add('tn-eh');
  el.innerHTML = `<header class="navbar is-large"><div class="navbar-bg"></div><div class="navbar-row"><div class="navbar-side navbar-left"></div><div class="navbar-title ellipsis" role="heading" aria-level="2" data-ehtitle>Spicy</div><div class="navbar-side navbar-right"><div class="tn-eh-cap"><button type="button" class="tap tap-dim" data-media-search data-ero-search data-testid="gallery-search" aria-label="Search all galleries">${icon('magnifyingglass', 21)}</button><button type="button" class="tap tap-dim" data-ero-more data-testid="ero-home-more" aria-label="More: Gallery Settings, Hidden, Add Source">${icon('ellipsis', 21)}</button></div></div></div></header><div class="scroll screen-scroll"><div class="scroll-content"><div class="tn-eh-head"><h1 class="tn-eh-title">Spicy</h1><p class="tn-eh-sub" data-testid="ero-home-subtitle"></p></div><div class="tn-eh-pills" role="tablist" aria-label="Show" data-testid="ero-home-pills">${HOME_TYPES.map((t) => `<button type="button" class="tap" role="tab" data-type="${t.id}" data-testid="ero-home-type-${t.id}" aria-selected="${t.id === 'all'}">${t.label}</button>`).join('')}</div><div data-eh="body"></div></div></div>`;
  const bar = el.querySelector('.navbar') as HTMLElement;
  const scroller = el.querySelector('.screen-scroll') as HTMLElement;
  const body = el.querySelector('[data-eh="body"]') as HTMLElement;
  const sub = el.querySelector('[data-testid="ero-home-subtitle"]') as HTMLElement;
  // The large title collapses: one read per frame at most, not one per scroll event.
  let barFrame = 0;
  scroller.addEventListener(
    'scroll',
    () => {
      if (barFrame) return;
      barFrame = requestAnimationFrame(() => {
        barFrame = 0;
        bar.classList.toggle('is-collapsed', scroller.scrollTop > 44);
      });
    },
    { passive: true },
  );
  el.querySelector('[data-ehtitle]')?.addEventListener('click', () => scroller.scrollTo({ top: 0, behavior: 'smooth' }));

  let type: HomeType = 'all';
  /** Bumped by every full redraw: answers for an older one are dropped. */
  let gen = 0;
  let sources: MediaSourceInfo[] = [];
  /** The sources in the merged grid (its Watch card art and "N new"): the rest are switched off with media.setHomeFeed. */
  let gridSources: MediaSourceInfo[] = [];
  const sourceIndex = new Map<string, number>();
  /** Page-1 "new" counts per source (null = it dates nothing), for the subtitle and the source cards. */
  const fresh = new Map<string, { count: number; more: boolean } | null>();
  const failed = new Map<string, unknown>();
  let items: Item[] = [];
  // Filled-in lengths and resolutions land on the tile and on its post (the feed opened from the grid carries them).
  setTileView('tn-eh-tile', {
    lsid: (t, v) => {
      const post = items[Number(t.dataset.ehidx)]?.post;
      if (post && post.id === t.dataset.fid) post.durationSec = v;
      const dur = t.querySelector('.tn-eh-dur');
      if (dur && v > 0) dur.textContent = formatDuration(v);
    },
    hsid: (t, v) => {
      const post = items[Number(t.dataset.ehidx)]?.post;
      if (post && post.id === t.dataset.fid) post.height = v;
      const q = qualityLabel(v);
      if (!q || t.querySelector('.tn-eh-q')) return;
      const html = `<span class="tn-eh-q">${q}</span>`;
      const pic = t.querySelector('img');
      if (pic) pic.insertAdjacentHTML('afterend', html);
      else t.insertAdjacentHTML('afterbegin', html);
    },
  });
  let stopGrid: (() => void) | null = null;
  let lastKey = '';
  let staleLocal = false;

  // Only the redraw number: the first draw runs before the pane is attached (ero-section builds, the host appends).
  const live = (mine: number): boolean => gen === mine;

  const drawSubtitle = (): void => {
    sub.textContent = sources.length ? subtitleText(sources.length, gridSources.map((s) => fresh.get(s.id))) : '';
  };

  // ---- skeleton / empty / failed -------------------------------------------------------------------------------
  const skeleton = (): string =>
    `<div class="tn-eh-hero skel" aria-hidden="true"></div><section class="tn-eh-sec"><div class="tn-eh-sh"><span class="skel" style="width:180px;height:22px;border-radius:6px"></span></div><div class="tn-eh-row">${'<span class="tn-eh-cw"><span class="art skel" style="display:block"></span></span>'.repeat(2)}</div></section><section class="tn-eh-sec"><div class="tn-eh-grid">${'<span class="tn-eh-tile skel"></span>'.repeat(9)}</div></section>`;

  // ---- full redraw ---------------------------------------------------------------------------------------------
  const render = (): void => {
    const mine = ++gen;
    stopGrid?.();
    stopGrid = null;
    const list = homeSourcesNow();
    if (list === null) {
      body.innerHTML = skeleton();
      sub.textContent = '';
      void refreshMediaSources();
      return;
    }
    sources = [...list];
    gridSources = homeGridSources(sources, type);
    sourceIndex.clear();
    sources.forEach((s, i) => sourceIndex.set(s.id, i));
    lastKey = sourcesKey(sources);
    if (gallerySourcesFailed() && !sources.length) {
      sub.textContent = '';
      body.innerHTML = `<div class="tn-eh-empty" data-testid="ero-home-failed" data-err>${icon('exclamationmark.triangle', 44)}<b>${navigator.onLine ? 'Couldn’t Load Gallery Sources' : 'You’re Offline'}</b>${navigator.onLine ? 'Something went wrong reading your sources.' : 'Connect to the internet and try again.'}<br><button type="button" class="tap" data-retry>Try Again</button></div>`;
      return;
    }
    if (!sources.length) {
      sub.textContent = '';
      body.innerHTML = `<div class="tn-eh-empty" data-testid="ero-home-empty">${icon('photo.on.rectangle', 44)}<b>No Gallery Sources</b>Add a photo &amp; video source file from Files.<br><button type="button" class="tap" data-media-add data-testid="gallery-add">Add a Gallery Source</button></div>`;
      return;
    }
    fresh.clear();
    failed.clear();
    items = [];
    drawSubtitle();
    const hasGenres = sources.some((s) => s.kinds?.includes('genre'));
    body.innerHTML = `${type === 'photo' ? '' : `<div class="tn-eh-hero" data-testid="ero-home-hero" data-eh="hero"><div class="art" data-eh="heroart"></div><div class="txt"><div class="eyebrow">Watch</div><h2>${type === 'cos' ? 'Cosplay videos,<br>one swipe' : 'Every video,<br>one swipe'}</h2><div class="meta" data-eh="herometa">${sources.length} source${sources.length === 1 ? '' : 's'}</div></div><div class="tn-eh-deck" data-eh="deck" aria-hidden="true"><span class="c back skel"></span><span class="c front skel"></span></div><div class="acts"><button type="button" class="play tap" data-ehplay data-testid="ero-home-play">${icon('play.fill', 17)}Play</button><button type="button" class="shuf tap" data-ehshuffle data-testid="ero-home-shuffle" aria-label="Shuffle">${icon('shuffle', 19)}</button></div></div>`}<section class="tn-eh-sec" data-eh="watching" data-testid="ero-home-watching" hidden></section><section class="tn-eh-sec" data-eh="foryou" data-testid="ero-home-foryou" hidden></section><section class="tn-eh-sec" data-eh="following" data-testid="ero-home-following" hidden></section>${hasGenres ? '<section class="tn-eh-sec" data-eh="genres" data-testid="ero-home-genres" hidden></section>' : ''}<section class="tn-eh-sec" data-eh="sources" data-testid="ero-home-sources"></section><section class="tn-eh-sec" data-eh="new" data-testid="ero-home-new"></section>`;
    drawSources();
    void drawLocal(mine);
    drawForYou(mine);
    if (hasGenres) void drawGenres(mine);
    startGrid(mine);
  };

  // ---- Continue Watching + Following (local, then per-person counts) -------------------------------------------
  const drawLocal = async (mine: number): Promise<void> => {
    staleLocal = false;
    let r: { watching: HomeWatch[]; following: HomeFollow[] };
    try {
      r = await callCore<{ watching: HomeWatch[]; following: HomeFollow[] }>('media.home', { type });
    } catch {
      return; // both blocks stay hidden: they are extras over the merged grid
    }
    if (!live(mine)) return;
    const cw = body.querySelector<HTMLElement>('[data-eh="watching"]');
    const watching = r.watching.filter((h) => sourceIndex.has(h.sourceId));
    if (cw) {
      cw.hidden = !watching.length;
      cw.innerHTML = watching.length
        ? `${sectionHead('Continue Watching', 'data-ehrecent')}<div class="tn-eh-row">${watching
            .map((h, i) => {
              const s = sources[sourceIndex.get(h.sourceId) ?? 0] as MediaSourceInfo;
              const frac = h.duration && h.position ? Math.min(1, h.position / h.duration) : 0;
              const title = h.post.title || `Clip ${h.post.id} · ${s.name}`;
              return `<button type="button" class="tn-eh-cw tap" data-ehcw="${i}" aria-label="${esc(title)}, ${esc(timeLeft(h.position, h.duration))}"><span class="art">${img(h.post.cover, '', relayOf(s))}${frac ? `<span class="bar"><i style="width:${Math.round(frac * 100)}%"></i></span>` : ''}</span><b>${esc(title)}</b><span>${esc(timeLeft(h.position, h.duration))}</span></button>`;
            })
            .join('')}</div>`
        : '';
      cwList = watching;
      fadeIn(cw);
    }
    const fo = body.querySelector<HTMLElement>('[data-eh="following"]');
    const following = r.following.filter((f) => sourceIndex.has(f.sourceId));
    foList = following;
    if (!fo) return;
    fo.hidden = !following.length;
    if (!following.length) {
      fo.innerHTML = '';
      return;
    }
    fo.innerHTML = `${sectionHead('Following', 'data-ehfoall data-testid="ero-home-following-all"')}<div class="tn-eh-row">${following
      .map((f, i) => {
        const s = sources[sourceIndex.get(f.sourceId) ?? 0] as MediaSourceInfo;
        const initial = esc((f.group.name.trim()[0] ?? '?').toUpperCase());
        return `<button type="button" class="tn-eh-fo tap" data-ehfo="${i}" aria-label="${esc(f.group.name)}"><span class="av">${initial}${img(f.cover, '', relayOf(s))}</span><b>${esc(f.group.name)}</b><span data-ehfonew></span></button>`;
      })
      .join('')}</div>`;
    fadeIn(fo);
    countFollows(mine, fo, following);
  };
  /** The "N new" line of each followed person (the core keeps their pages: a recount after a refresh is instant). */
  const countFollows = (mine: number, fo: HTMLElement, following: HomeFollow[]): void => {
    const run = limiter(FANOUT);
    following.slice(0, FOLLOW_COUNTS).forEach((f, i) => {
      void run(() => callCore<{ count: number | null; more: boolean; cover?: string }>('media.followNew', { sourceId: f.sourceId, group: f.group, type }))
        .then((c) => {
          if (!live(mine)) return;
          const card = fo.querySelector<HTMLElement>(`[data-ehfo="${i}"]`);
          if (!card) return;
          const label = c.count === null ? '' : c.count > 0 ? `${c.count}${c.more ? '+' : ''} new` : 'Up to date';
          card.classList.toggle('is-new', (c.count ?? 0) > 0);
          (card.querySelector('[data-ehfonew]') as HTMLElement).textContent = label;
          card.setAttribute('aria-label', `${f.group.name}${label ? `, ${label}` : ''}`);
          if (c.cover && !f.cover) {
            const av = card.querySelector('.av') as HTMLElement;
            if (!av.querySelector('img')) {
              const s = sources[sourceIndex.get(f.sourceId) ?? 0] as MediaSourceInfo;
              av.insertAdjacentHTML('beforeend', img(c.cover, '', relayOf(s)));
              fadeIn(av);
            }
          }
        })
        .catch(() => undefined); // the person still shows; only the count is missing
    });
  };
  let cwList: HomeWatch[] = [];

  // ---- For You (src/ui/ero-taste, its own script): picks for my likes, or the hint card under 3 likes -------------
  const drawForYou = (mine: number): void => {
    const host = body.querySelector<HTMLElement>('[data-eh="foryou"]');
    if (!host) return;
    void eroTasteScript.load().then(
      (ui) => {
        if (live(mine)) void ui.drawForYou(host, type, sources, () => live(mine));
      },
      () => undefined,
    );
  };
  let likeRedraw = 0;
  let likeSig = '';
  onLikes((key, learned) => {
    // Only a real change of the likes redraws For You: the app learning more of them (checkLiked) and the core's count
    // answer after a toggle (same post, same state; For You only cares when it crosses the 3-like line) are skipped.
    const sig = likeRedrawSig(key, learned, tasteReady(), key !== undefined && isLiked(key), likeSig, Date.now());
    if (sig === null) return;
    likeSig = sig;
    window.clearTimeout(likeRedraw);
    likeRedraw = window.setTimeout(() => el.isConnected && drawForYou(gen), 300);
  });
  let foList: HomeFollow[] = [];

  // ---- Genres --------------------------------------------------------------------------------------------------
  let genreList: GenreEntry[] = [];
  const drawGenres = async (mine: number): Promise<void> => {
    const host = body.querySelector<HTMLElement>('[data-eh="genres"]');
    if (!host) return;
    let all: GenreEntry[];
    try {
      all = (await genrePayload()).genres;
    } catch {
      return;
    }
    if (!live(mine)) return;
    const picked = pickGenres(all, type);
    genreList = picked;
    host.hidden = !picked.length;
    if (!picked.length) return;
    host.innerHTML = `${sectionHead('Genres', 'data-media-genres data-testid="gallery-genres"')}<div class="tn-eh-genres">${picked
      .map((g, i) => {
        const n = genreCount(g, type);
        return `<button type="button" class="tn-eh-gen tap tap-scale" data-ehgen="${i}" aria-label="${esc(g.name)}${n !== undefined ? `, ${n} posts` : ''}"><span data-ehgart style="position:absolute;inset:0"></span><b>${esc(g.name)}</b>${n !== undefined ? `<i>${compactCount(n)}</i>` : ''}</button>`;
      })
      .join('')}</div>`;
    // Art: the genre's first post on its first source (the core caches it per genre).
    picked.forEach((g, i) => {
      const first = g.sources.find((x) => sourceIndex.has(x.sourceId));
      if (!first) return;
      const s = sources[sourceIndex.get(first.sourceId) ?? 0] as MediaSourceInfo;
      void callCore<{ cover: string | null }>('media.groupCover', { sourceId: s.id, group: first.group })
        .then((r) => {
          if (!live(mine) || !r.cover) return;
          const art = host.querySelector<HTMLElement>(`[data-ehgen="${i}"] [data-ehgart]`);
          if (!art) return;
          art.innerHTML = img(r.cover, '', relayOf(s));
          fadeIn(art);
        })
        .catch(() => undefined);
    });
  };

  // ---- Sources ---------------------------------------------------------------------------------------------------
  const drawSources = (): void => {
    const host = body.querySelector<HTMLElement>('[data-eh="sources"]');
    if (!host) return;
    host.innerHTML = `${sectionHead('Sources', 'data-ehsrcall data-testid="ero-home-sources-all"')}<div class="tn-eh-row">${sources
      .map((s) => {
        const ic = `<span class="ic" aria-hidden="true">${icon('photo.on.rectangle', 20)}${s.icon ? `<img src="${esc(s.icon)}" alt="" referrerpolicy="no-referrer" data-fade>` : ''}</span>`;
        return `<button type="button" class="tn-eh-src tap tap-scale" data-media-src="${esc(s.id)}" data-testid="gallery-${esc(s.id)}" aria-label="${esc(s.name)}">${ic}<b>${esc(s.name)}</b><span data-ehsrcnew></span></button>`;
      })
      .join('')}<button type="button" class="tn-eh-src add tap tap-scale" data-media-add data-testid="gallery-add" aria-label="Add Source"><span class="ic" aria-hidden="true">${icon('plus', 20)}</span><b>Add Source</b><span>From Files</span></button></div>`;
    fadeIn(host);
    for (const s of sources) drawSourceCount(s.id);
  };
  const drawSourceCount = (sourceId: string): void => {
    const card = body.querySelector<HTMLElement>(`[data-media-src="${CSS.escape(sourceId)}"]`);
    const line = card?.querySelector<HTMLElement>('[data-ehsrcnew]');
    if (!card || !line) return;
    const name = sources[sourceIndex.get(sourceId) ?? 0]?.name ?? '';
    const src = sources[sourceIndex.get(sourceId) ?? -1];
    if (src && homeFeedOff(src)) {
      line.className = '';
      line.textContent = NOT_IN_HOME;
    } else if (failed.has(sourceId)) {
      line.className = 'is-err';
      line.textContent = navigator.onLine ? 'Couldn’t load' : 'Offline';
    } else {
      const f = fresh.get(sourceId);
      const label = f === undefined ? '' : newLabel(f) ?? '';
      line.className = f && f.count > 0 ? 'is-new' : '';
      line.textContent = label;
    }
    card.setAttribute('aria-label', `${name}${line.textContent ? `, ${line.textContent}` : ''}`);
  };

  // ---- Watch card ------------------------------------------------------------------------------------------------
  const drawHero = (): void => {
    const hero = body.querySelector<HTMLElement>('[data-eh="hero"]');
    if (!hero) return;
    const vids = items.filter((x) => x.post.hasVideo);
    const deck = hero.querySelector<HTMLElement>('[data-eh="deck"]');
    const answered = fresh.size + failed.size >= gridSources.length;
    if (!vids.length) {
      if (!answered) return;
      // Sources left out of the grid still play in the Watch feed: the card stays, without grid art.
      if (gridSources.length < sources.length) deck?.replaceChildren();
      // Every source answered and none has a video behind this pill: no card.
      else hero.hidden = true;
      return;
    }
    hero.hidden = false;
    const [a, b] = vids;
    const art = hero.querySelector<HTMLElement>('[data-eh="heroart"]');
    if (art && a && art.dataset.key !== a.key) {
      art.dataset.key = a.key;
      art.innerHTML = img(a.post.cover, '', relayOf(a.source));
      fadeIn(art);
    }
    // Play's first reel looked up ahead (its post page and video address), so the feed starts without the site's wait.
    if (a && sources[0] && type !== 'photo') warmFeedStart(sources[0], type === 'cos' ? 'Cosplay' : 'Watch', { sourceId: a.source.id, postId: a.post.id });
    if (deck && a && deck.dataset.key !== `${a.key}~${b?.key ?? ''}`) {
      deck.dataset.key = `${a.key}~${b?.key ?? ''}`;
      const len = a.post.durationSec !== undefined && a.post.durationSec > 0 ? `<span class="tn-eh-dur">${formatDuration(a.post.durationSec)}</span>` : '';
      deck.innerHTML = `${b ? `<span class="c back">${img(b.post.cover, '', relayOf(b.source))}</span>` : ''}<span class="c front">${img(a.post.cover, '', relayOf(a.source))}${len}</span>`;
      fadeIn(deck);
    }
    const meta = hero.querySelector<HTMLElement>('[data-eh="herometa"]');
    const dated = vids.some((x) => x.at !== undefined);
    if (meta) meta.textContent = `${sources.length} source${sources.length === 1 ? '' : 's'}${dated ? ' · newest first' : ''}`;
  };

  /** Play / Shuffle: a swipe feed over every source's videos behind the pill, newest first (or shuffled per batch). */
  const openWatchFeed = (shuffled: boolean): void => {
    const first = sources[0];
    if (!first || !tapOk()) return;
    const pill: HomeType = type === 'cos' ? 'cos' : 'video';
    const rounds = new Rounds(fetchPage, sources, pill, `ehfeed:${pill}`);
    openFeed(first, type === 'cos' ? 'Cosplay' : 'Watch', async () => {
      const batch = await rounds.next();
      const vids = batch.items.filter((x) => x.post.hasVideo).map((x): FeedPost => ({ ...x.post, src: x.source }));
      // Play (not Shuffle): with 3+ likes each batch leans toward my taste (~75 % best matches; nothing dropped).
      return { items: shuffled ? shuffle(vids) : await leanFeed(vids, (x) => (x.src ?? first).id), hasNext: batch.hasNext };
    });
  };

  // ---- New Today: the endless merged grid ------------------------------------------------------------------------
  const startGrid = (mine: number): void => {
    const host = body.querySelector<HTMLElement>('[data-eh="new"]');
    if (!host) return;
    const today = startOfDay(Date.now());
    host.innerHTML = `<h3 class="tn-eh-sh" data-ehnewtitle>Latest</h3><div class="tn-eh-grid" role="list">${'<span class="tn-eh-tile skel"></span>'.repeat(9)}</div>`;
    const grid = host.querySelector('.tn-eh-grid') as HTMLElement;
    const title = host.querySelector('[data-ehnewtitle]') as HTMLElement;
    if (!gridSources.length) {
      // Every source is switched out of the grid (or, under Photos, every source's photo sets): say so, with the way
      // back (Settings › ERO › Home Feed).
      const allOff = sources.every(homeFeedOff);
      grid.outerHTML = `<div class="tn-eh-empty" style="margin-top:8px" data-testid="ero-home-new-alloff">${icon('eye.slash', 36)}<b>${allOff ? 'All sources are hidden from the Home Feed' : 'Photo sets are hidden from the Home Feed'}</b>Their posts still show in Search, on each source’s page, in Following and Saved.<br><button type="button" class="tap" data-ehhomefeed data-testid="ero-home-feed-settings">Home Feed Settings</button></div>`;
      drawHero();
      return;
    }
    const onPage = (sourceId: string, page: number, res: HomeFeedPage | null, err?: unknown): void => {
      if (!live(mine) || page !== 1) return;
      if (err !== undefined) failed.set(sourceId, err);
      else {
        failed.delete(sourceId);
        fresh.set(sourceId, (res as HomeFeedPage).fresh ?? null);
      }
      drawSourceCount(sourceId);
      drawSubtitle();
    };
    let rounds = new Rounds(gridPage, gridSources, type, `ehgrid:${type}`, onPage);
    let dividerPlaced = false;
    let busy = false;
    let ended = false;
    let firstRound = true;
    const tagged = gridSources.length > 1;
    const draw = (list: Item[], replace: boolean): void => {
      const start = replace ? 0 : items.length;
      if (replace) items = list;
      else items = items.concat(list);
      const hasToday = items[0]?.at !== undefined && (items[0].at ?? 0) >= today;
      title.textContent = hasToday ? 'New Today' : 'Latest';
      let html = '';
      if (replace) dividerPlaced = false;
      for (let i = start; i < items.length; i++) {
        const it = items[i] as Item;
        if (hasToday && !dividerPlaced && !(it.at !== undefined && it.at >= today)) {
          dividerPlaced = true;
          html += '<div class="tn-eh-div" role="presentation">Earlier</div>';
        }
        html += tile(it, i, tagged, sourceIndex);
      }
      if (replace) grid.innerHTML = html;
      else grid.querySelector('.tn-eh-more')?.insertAdjacentHTML('beforebegin', html);
      if (!grid.querySelector('.tn-eh-more')) grid.insertAdjacentHTML('beforeend', '<span class="tn-eh-more" data-ehmore></span>');
      fadeIn(grid);
      drawHero();
    };
    const empty = (): void => {
      const all = failed.size >= gridSources.length;
      if (all) {
        const err = failed.values().next().value;
        grid.outerHTML = `<div class="tn-eh-grid" style="display:block" data-testid="ero-home-new-error">${errBox(err, gridSources.length === 1 ? gridSources[0]?.id : undefined)}</div>`;
        title.textContent = 'Latest';
        drawHero();
        return;
      }
      const what = type === 'video' ? 'videos' : type === 'photo' ? 'photo sets' : type === 'cos' ? 'cosplay posts' : 'posts';
      grid.innerHTML = `<p class="tn-eh-note" style="grid-column:1/-1;margin:0" data-testid="ero-home-new-empty">No ${what} from your sources right now.</p>`;
      drawHero();
    };
    const more = async (): Promise<void> => {
      if (busy || ended || !live(mine)) return;
      busy = true;
      try {
        // A round with nothing behind the pill (e.g. a page of photos under Videos) reads on, a few rounds at most.
        for (let tries = 0; tries < 4; tries++) {
          const r = await rounds.next(firstRound ? (partial) => void (live(mine) && draw(partial, true)) : undefined);
          if (!live(mine)) return;
          if (firstRound) {
            firstRound = false;
            draw(r.all, true);
          } else if (r.items.length) draw(r.items, false);
          ended = !r.hasNext;
          if (items.length || ended) break;
        }
        if (!items.length) empty();
      } finally {
        busy = false;
      }
      if (!ended && live(mine)) checkNear();
    };
    // The next round is read when the end marker comes within 900 px of the bottom: an IntersectionObserver tells
    // (no layout reads on scroll); after a round lands, a marker still in range reads on at once.
    let near = false;
    let watched: Element | null = null;
    const io = new IntersectionObserver(
      (es) => {
        for (const e of es) if (e.target === watched) near = e.isIntersecting;
        if (near) void more();
      },
      { root: scroller, rootMargin: '0px 0px 900px 0px' },
    );
    const checkNear = (): void => {
      const s = grid.querySelector('[data-ehmore]');
      if (s !== watched) {
        if (watched) io.unobserve(watched);
        watched = s;
        near = false;
        if (s) io.observe(s);
        return;
      }
      if (near) void more();
    };
    stopGrid = () => {
      io.disconnect();
      rounds.stop();
    };
    void more();
    // A launch shows the last kept pages at once; when the site's fresh ones differ (net.refreshed), the grid is redrawn
    // in place only while he is still at the top and nothing is loading (no jump, no lost place); deeper in, the
    // counts update and the grid he is reading stays until the next redraw (pill, pull to refresh, sources changed).
    regrid = async () => {
      if (!live(mine) || busy) return;
      const next = new Rounds(gridPage, gridSources, type, `ehgrid:${type}`, onPage);
      const r = await next.next();
      if (!live(mine) || busy || firstRound) return next.stop();
      const same = r.all.every((x, i) => x.key === items[i]?.key);
      if (same || (parkedAt >= 0 ? parkedAt : scroller.scrollTop) > 40) return next.stop();
      rounds.stop();
      rounds = next;
      ended = !r.hasNext;
      draw(r.all, true);
      checkNear();
    };
    gridFeed = (fromIndex: number) => {
      const vids = items.filter((x) => x.post.hasVideo && !(x.post.photoCount && x.post.photoCount > 0));
      const at = vids.findIndex((x) => items.indexOf(x) === fromIndex);
      const first = sources[0];
      if (!first) return;
      const posts = vids.map((x): FeedPost => ({ ...x.post, src: x.source }));
      openFeed(first, title.textContent ?? 'Latest', async () => {
        // The grid reads on as the feed is swiped (one engine: the tiles and the feed never ask twice).
        const before = items.length;
        await more();
        const added = items.slice(before).filter((x) => x.post.hasVideo && !(x.post.photoCount && x.post.photoCount > 0));
        return { items: added.map((x): FeedPost => ({ ...x.post, src: x.source })), hasNext: !ended };
      }, { posts, index: Math.max(0, at), nextPage: 2, hasNext: !ended });
    };
  };
  let gridFeed: ((fromIndex: number) => void) | null = null;
  let regrid: (() => Promise<void>) | null = null;
  // The core answered Home from its kept copy and the site's fresh page differs: quietly bring the screen up to date.
  let refreshTimer = 0;
  onNetRefreshed((e) => {
    if (e.section !== 'media' || e.call !== 'home' || !sourceIndex.has(e.sourceId)) return;
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => {
      if (!el.isConnected) return;
      const mine = gen;
      void regrid?.();
      const fo = body.querySelector<HTMLElement>('[data-eh="following"]');
      if (fo && foList.length) countFollows(mine, fo, foList);
    }, 250);
  });

  // ---- taps -------------------------------------------------------------------------------------------------------
  const pills = el.querySelector('[data-testid="ero-home-pills"]') as HTMLElement;
  pills.addEventListener('click', (ev) => {
    const b = (ev.target as Element).closest<HTMLElement>('[data-type]');
    const t = b?.dataset.type as HomeType | undefined;
    if (!b || !t || t === type) return;
    type = t;
    for (const x of pills.querySelectorAll<HTMLElement>('[data-type]')) x.setAttribute('aria-selected', String(x.dataset.type === t));
    haptic();
    render();
  });

  el.querySelector('[data-ero-search]')?.addEventListener('click', () => {
    if (tapOk()) openGallerySearch();
  });
  el.querySelector('[data-ero-more]')?.addEventListener('click', () => {
    void actionSheet({ actions: [{ title: 'Gallery Settings' }, { title: 'Hidden' }, { title: 'Add Source' }], cancel: 'Cancel' }).then((i) => {
      if (i === 0) openSettings();
      else if (i === 1) openHidden();
      else if (i === 2) void addSource();
    });
  });

  body.addEventListener('click', (ev) => {
    const t = ev.target as Element;
    if (suppressClick) {
      ev.preventDefault();
      return;
    }
    if (t.closest('[data-retry]')) {
      if (gallerySourcesFailed()) void refreshMediaSources();
      render();
      return;
    }
    if (t.closest('[data-media-add]')) return void addSource();
    if (t.closest('[data-ehhomefeed]')) {
      if (tapOk()) void eroListsScript.load().then((ui) => ui.openHomeFeed(), () => undefined);
      return;
    }
    // See All (§4 section headers): every followed person / every source, with the same "new" counts.
    if (t.closest('[data-ehfoall]')) {
      if (tapOk()) void eroListsScript.load().then((ui) => ui.openFollowingList(type), () => undefined);
      return;
    }
    if (t.closest('[data-ehsrcall]')) {
      if (tapOk())
        void eroListsScript.load().then((ui) => ui.openSourcesList((id) => {
          const s = gallerySources()?.find((x) => x.id === id);
          if (s && homeFeedOff(s)) return { label: NOT_IN_HOME, isNew: false, failed: false };
          if (failed.has(id)) return { label: navigator.onLine ? 'Couldn’t load' : 'Offline', isNew: false, failed: true };
          const f = fresh.get(id);
          return { label: f === undefined ? '' : (newLabel(f) ?? ''), isNew: !!f && f.count > 0, failed: false };
        }), () => undefined);
      return;
    }
    const src = t.closest<HTMLElement>('[data-media-src]');
    if (src) {
      const s = sources.find((x) => x.id === src.dataset.mediaSrc);
      if (s && tapOk()) openSource(s);
      return;
    }
    if (t.closest('[data-ehplay]')) return openWatchFeed(false);
    if (t.closest('[data-ehshuffle]')) return openWatchFeed(true);
    if (t.closest('[data-ehrecent]')) return selectEroTab('recent');
    if (t.closest('[data-media-genres]')) {
      if (tapOk()) openGenres();
      return;
    }
    const genBtn = t.closest<HTMLElement>('[data-ehgen]');
    if (genBtn) {
      const g = genreList[Number(genBtn.dataset.ehgen)];
      if (g && tapOk()) openGenre(g, PILL_FILTER[type]);
      return;
    }
    const cw = t.closest<HTMLElement>('[data-ehcw]');
    if (cw) {
      const h = cwList[Number(cw.dataset.ehcw)];
      const s = h && sources.find((x) => x.id === h.sourceId);
      if (h && s && tapOk()) openPost(s, { ...h.post, hasVideo: true }, { autoplay: true, ...(h.position ? { startAt: h.position } : {}) });
      return;
    }
    const fo = t.closest<HTMLElement>('[data-ehfo]');
    if (fo) {
      const f = foList[Number(fo.dataset.ehfo)];
      const s = f && sources.find((x) => x.id === f.sourceId);
      if (f && s && tapOk()) openGroup(s, { ...f.group, ...(f.cover ? { cover: f.cover } : {}) });
      return;
    }
    const tl = t.closest<HTMLElement>('[data-ehidx]');
    if (tl) {
      const i = Number(tl.dataset.ehidx);
      const it = items[i];
      if (!it || !tapOk()) return;
      const both = it.post.hasVideo && (it.post.photoCount ?? 0) > 0;
      if (it.post.hasVideo && !both && gridFeed) gridFeed(i);
      else openPost(it.source, it.post); // a photo+video post plays its video at once too (one tap)
    }
  });

  // Hold a grid tile for its preview (as in every gallery grid); let go over it to open.
  let holdTimer = 0;
  let held: HTMLElement | null = null;
  let peek: ReturnType<typeof openPeek> | null = null;
  let startX = 0;
  let startY = 0;
  let suppressClick = false;
  const cancelHold = (): void => {
    clearTimeout(holdTimer);
    holdTimer = 0;
    pressWarmCancel();
    held?.classList.remove('is-held');
    held = null;
  };
  body.addEventListener('pointerdown', (ev) => {
    const tl = (ev.target as Element).closest<HTMLElement>('[data-ehidx]');
    if (!tl || ev.button !== 0 || !ev.isPrimary || peek) return;
    cancelHold();
    held = tl;
    startX = ev.clientX;
    startY = ev.clientY;
    // A finger that stays put a moment is a tap or a hold: the post's page and video start on their way.
    const pressed = items[Number(tl.dataset.ehidx)];
    if (pressed) pressWarm(pressed.source.id, pressed.post.id, pressed.post.hasVideo);
    holdTimer = window.setTimeout(() => {
      holdTimer = 0;
      const it = items[Number(tl.dataset.ehidx)];
      if (!it) return;
      haptic();
      tl.classList.add('is-held');
      peek = openPeek(it.source, it.post);
    }, PEEK_MS);
  });
  body.addEventListener('pointermove', (ev) => {
    if (holdTimer && (Math.abs(ev.clientX - startX) > PEEK_SLOP_PX || Math.abs(ev.clientY - startY) > PEEK_SLOP_PX)) cancelHold();
  });
  body.addEventListener('touchmove', (ev) => {
    if (peek) ev.preventDefault();
  }, { passive: false });
  const release = (open: boolean): void => {
    const p = peek;
    const tl = held;
    cancelHold();
    if (!p) return;
    peek = null;
    p.close();
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 400);
    const it = items[Number(tl?.dataset.ehidx)];
    const at = p.position();
    if (open && it && tapOk()) openPost(it.source, it.post, { autoplay: true, ...(at !== undefined ? { startAt: at } : {}) });
  };
  body.addEventListener('pointerup', (ev) => release(peek?.contains(ev.clientX, ev.clientY) ?? false));
  body.addEventListener('pointercancel', () => release(false));
  body.addEventListener('contextmenu', (ev) => {
    if ((ev.target as Element).closest('[data-ehidx]')) ev.preventDefault();
  });

  // ---- keeping current --------------------------------------------------------------------------------------------
  window.addEventListener(MEDIA_SOURCES_CHANGED, () => {
    if (!el.isConnected) return;
    const list = homeSourcesNow();
    if (list && sourcesKey(list) === lastKey && body.childElementCount) return;
    render();
  });
  // Hide rules changed: every block is filtered again.
  window.addEventListener(MEDIA_PREFS_CHANGED, () => {
    if (el.isConnected) render();
  });
  // Watching / follows changed elsewhere: Continue Watching and Following redraw when the Home shows again.
  window.addEventListener(MEDIA_STATE_CHANGED, () => {
    staleLocal = true;
  });
  // A source or followed person was opened: its posts aren't new any more.
  window.addEventListener(MEDIA_SEEN, (ev) => {
    const d = (ev as CustomEvent<{ sourceId: string; group?: MediaGroupRef }>).detail;
    if (!d) return;
    if (!d.group) {
      const f = fresh.get(d.sourceId);
      if (f) fresh.set(d.sourceId, { count: 0, more: false });
      drawSourceCount(d.sourceId);
      drawSubtitle();
      return;
    }
    const i = foList.findIndex((f) => f.sourceId === d.sourceId && f.group.kind === d.group?.kind && f.group.id === d.group.id);
    const card = body.querySelector<HTMLElement>(`[data-ehfo="${i}"]`);
    if (i < 0 || !card) return;
    card.classList.remove('is-new');
    const line = card.querySelector<HTMLElement>('[data-ehfonew]');
    if (line?.textContent) line.textContent = 'Up to date';
  });
  // Saved changed: the bookmark on grid tiles follows.
  watchSaved(() => {
    for (const tl of body.querySelectorAll<HTMLElement>('[data-skey]')) {
      const on = isSavedKey(tl.dataset.skey ?? '');
      const mark = tl.querySelector('[data-ehsaved]');
      if (on && !mark) tl.insertAdjacentHTML('beforeend', `<span class="tn-eh-saved" data-ehsaved aria-hidden="true">${icon('bookmark.fill', 14)}</span>`);
      else if (!on) mark?.remove();
    }
  });

  // Parked: the content's place holder and the scroll place it had (-1: on the page).
  const parkMark = document.createComment('ero-home parked');
  let parkedAt = -1;
  const unpark = (): void => {
    if (parkedAt < 0) return;
    parkMark.replaceWith(body);
    const at = parkedAt;
    parkedAt = -1;
    // Its place back (a section switch then puts it at the top by design: app.tsx sectionHome).
    scroller.scrollTop = at;
  };
  handles.set(el, {
    park() {
      if (parkedAt >= 0 || !body.isConnected) return;
      parkedAt = scroller.scrollTop;
      body.replaceWith(parkMark);
    },
    unpark,
    shown() {
      unpark();
      const list = homeSourcesNow();
      // A Home Feed switch (or any source change) made while the Home was away redraws it.
      if (!body.childElementCount || !sources.length || (list && sourcesKey(list) !== lastKey)) return render();
      if (staleLocal) {
        void drawLocal(gen);
        drawForYou(gen);
      }
    },
  });
  render();
}

/** The Home tab came back into view (ero-host.tsx). */
export function eroHomeShown(el: HTMLElement | null | undefined): void {
  if (el) handles.get(el)?.shown();
}

/** The Home leaves the screen (`on` false: another tab or section in front) or is about to show (a swipe toward it). */
export function eroHomeParked(el: HTMLElement | null | undefined, on: boolean): void {
  const h = el ? handles.get(el) : undefined;
  if (on) h?.park();
  else h?.unpark();
}
