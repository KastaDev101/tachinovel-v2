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
import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import type { GroupKind, MediaFilterSupport, MediaFilters, MediaGroupRef, MediaPage, MediaPhoto, MediaPost, MediaPostDetail, MediaSort, MediaStream, PostFilter } from '../../core/media/contract.ts';
import { openFilterSheet } from './filter-sheet.tsx';
import { activeCount, fitTo, type FilterSections, formatDuration, lengthLabel, loadFilters, QUALITIES, qualityBadge, qualityLabel, saveFilters, sectionsFor, summary } from './media-filters.ts';
import { longPressInfo, nativeSrc, playSrc, type QualityFacts, type QualityWatch, reportMeasured, watchQuality } from './play-quality.ts';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { callCore } from '../capacitor-client.ts';
import { TachiNative } from '../native/prelude.ts';
import { adoptNativeFit, fitFromPinch, setVideoFit, shouldFill, VIDEO_FIT_CHANGED, type VideoFit, videoFit } from '../native/video-fit.ts';
import { confirmStep, esc, icon, panel, type Panel, toast } from '../native/panel.ts';
import { goneItems, SOURCE_REMOVED } from '../shell/source-removed.ts';
import { withPackedIcons } from '../shell/packed-icons.ts';
import { wireBackToTop } from './back-to-top.ts';
import { clearVideoDiagnostics, type Rescue, rescueVideo, videoDiagnostics, type VideoRoute } from './video-rescue.ts';
import { peekStart, resumeAt, shortDate } from './media-time.ts';
import { bestMatches, bestMatchesNorm, didYouMean, norm, rankByMatch } from './search-rank.ts';
import type { Sharpener } from './sharpen.ts';
import { eroPlayerScript } from '../ero-player/lazy.ts';
import type { EroPlayerUi } from '../ero-player/entry.ts';
import { bufferedAhead, guardStarvation, type StarveGuard } from './starve-guard.ts';
import { startDownloadsCleanup } from './download-measure.ts';
import { completeIds, downloadQueue, downloadQueued, enqueueDownload, onDownloadFinished, onDownloadMeasured, retryAllFailed, retryFailedDownload, watchDownload } from './download-queue.ts';
import { clearDownloadProblems, dismissFailed, downloadProblems, failedDownloads, findProblem, PROBLEMS_CHANGED, problemDetailOf, problemsText, recordDownloadProblem } from './download-problems.ts';
import { closeProblemToast, copyToClipboard, failedSectionHtml, problemListHtml, problemText, problemToast } from './download-problems-ui.ts';
import { decorateTile, type DownloadFileInfo, drawCard, ensureDownloadsStyle, headHtml, wireHead, wireLongPress } from './downloads-ui.ts';
import { fps60BlockHtml, fps60Status, queueFps60, upgradable, watchFps60 } from './fps60-ui.ts';
import type { Fps60Status } from '../../core/media/fps60.ts';
import { smoothMotionOn } from '../native/smooth-motion.ts';
import { watchEroImmersive } from './ero-immersive.ts';
import { prefetchLevel } from '../net-policy.ts';
import { tileBackground, tileBox, tileImageUrl, tileImagesOn } from '../tile-image.ts';
import { type CardGenre, genreCard, genreCardSkels, GENRE_CARD_WAIT_CSS } from '../genre-cards/ero-card.ts';
import { genreArt as loadGenreArt, genreCardsScript } from '../genre-cards/lazy.tsx';
import { eroTasteScript } from '../ero-taste/lazy.ts';
import { checkLiked, drawHeart, isLiked, leanFeed, likeKey, loadLikeCount, noteLiked, onLikes, tasteReady, toggleLike } from './likes.ts';
import { bestAspect, learnAspect } from './aspect.ts';
import { healHidden } from '../heal/state.ts';
import { installLoadAhead, whenNear } from './load-ahead.ts';
import { pressWarm, pressWarmCancel } from '../tile-prefetch.ts';

export { clock, peekStart, resumeAt, shortDate } from './media-time.ts';

export interface MediaSourceInfo {
  id: string;
  name: string;
  site: string;
  version: string;
  icon?: string;
  /** A packed picture exists (fetched once from media.icons, shell/packed-icons.ts). */
  bundledIcon?: true;
  groupLabels: Record<GroupKind, string>;
  /** Group kinds it lists, in tab order. */
  kinds: GroupKind[];
  /** Its images need these headers: they load through the core (media.image), not straight from the site. */
  imageHeaders?: Record<string, string>;
  /** Filters it applies on the site. */
  filters?: MediaFilterSupport;
  /** It needs the user's own account; signedIn = a session is present. */
  signIn?: { url: string; cookie: string };
  signedIn?: boolean;
  /** The latest tab's name when it isn't Latest (e.g. Following). */
  latestLabel?: string;
  /** More post tabs (media.feed), e.g. the user's bookmarks. */
  feeds?: { id: string; name: string }[];
  /** Posts can also be bookmarked on the user's own site account (media.accountBookmark). */
  accountSave?: boolean;
  /** The kinds of its posts in ERO › Home's merged grid when not every post (Settings › ERO › Home Feed). */
  homeFeed?: { videos: boolean; photos: boolean };
}

/** The source id when its images must go through the core, else undefined (plain <img>). */
function relayOf(source: MediaSourceInfo): string | undefined {
  return source.imageHeaders && Object.keys(source.imageHeaders).length ? source.id : undefined;
}

interface GenreEntry {
  key: string;
  name: string;
  aka?: string[];
  sources: { sourceId: string; group: MediaGroupRef; count?: number }[];
  /** A category (umbrella tag over many genres): a line about it and the genres it holds. */
  description?: string;
  members?: GenreEntry[];
  /** A category's genres by key (compact answer): resolved into `members` once per list. */
  memberKeys?: string[];
}

interface GroupCard extends MediaGroupRef {
  count?: number;
  cover?: string;
}

interface HistoryEntry {
  sourceId: string;
  post: Pick<MediaPost, 'id' | 'title' | 'cover' | 'hasVideo' | 'durationSec' | 'height' | 'photoCount'>;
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
type PostDetail = MediaPostDetail & { position?: number; duration?: number; following: string[]; saved?: boolean; liked?: boolean };

interface SavedEntry {
  sourceId: string;
  post: MediaPost;
  at: number;
}

interface DownloadEntry {
  sourceId: string;
  post: MediaPost;
  at: number;
  id: string;
  /** width/height/fps: the video as saved (read from the file). */
  files: DownloadFileInfo[];
}

/** Screens showing Downloads redraw when one finishes or is removed. */
const downloadWatchers = new Set<() => void>();

/** Streams only the native player can play: ones needing request headers, or HEVC re-tagged on the fly. */
/**
 * The address the page's own <video> plays a stream from, or null when only the native player can (HLS or a
 * re-tag that needs headers). An MP4 whose host wants headers (a Referer) streams through the app's tnvid://
 * relay (GalleryVideoProxy.swift), so it plays in place like any other video, no extra tap.
 */
function pageUrl(s: MediaStream): string | null {
  if (s.retag === true) {
    // HEVC tagged 'hev1': the native relay renames the tag on the way through, so it plays in the page like any
    // other reel (no separate full-screen player).
    if (s.type !== 'mp4' || !/^https:/i.test(s.url) || !Capacitor.isNativePlatform()) return null;
    return `tnvid://v?u=${encodeURIComponent(s.url)}&h=${encodeURIComponent(btoa(JSON.stringify(s.headers ?? {})))}&r=1`;
  }
  const h = s.headers ?? {};
  if (Object.keys(h).length === 0) return s.url;
  if (s.type !== 'mp4' || !/^https:/i.test(s.url) || !Capacitor.isNativePlatform()) return null;
  return `tnvid://v?u=${encodeURIComponent(s.url)}&h=${encodeURIComponent(btoa(JSON.stringify(h)))}`;
}

// The in-feed sharpener only runs on frames the page may read without a detour: saved downloads (tnfile://, CORS).
// Streaming videos through the native relay to make them readable cost 5-30 s per start and seek on the phone,
// so a streamed reel always plays straight from its site (the native full-screen player sharpens those instead).
const sharpeners = new WeakMap<HTMLVideoElement, Sharpener>();

/**
 * A downloaded video (tnfile://, GalleryLocalFiles.swift) is loaded in CORS mode so the sharpener may read its frames:
 * the page's origin is capacitor://localhost, so tnfile:// is another origin and its frames would taint the canvas.
 * The handler answers every response (206 ranges too) with Access-Control-Allow-Origin: *. Set before `src`. Only
 * tnfile: the tnvid:// relay and the sites themselves send no CORS headers, so asking them would fail the load.
 */
function corsForLocal(v: HTMLVideoElement, url: string): void {
  if (url.startsWith('tnfile:')) v.crossOrigin = 'anonymous';
}

/** The download id of a post (folder name of its files). */
function downloadIdOf(sourceId: string, postId: string): string {
  return `${sourceId}_${postId}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100);
}

/**
 * Adds a post to the ONE download queue (download-queue.ts: one post at a time, in the order tapped, kept across
 * restarts) and returns its result once it is downloaded and recorded: videos (whole files, and streams in pieces
 * saved natively as one MP4), photos and cover, inside the app only. A stream the app refuses (protected/DRM, live,
 * unreadable) is left out and counted in `skipped` (`reason`: the first one's message). Throws when nothing but the
 * cover could be saved, or when the post is removed from the line. Used by the post page and tiles; Saved › Download
 * All adds its posts straight to the queue.
 */
async function downloadPost(source: MediaSourceInfo, post: MediaPost, d: MediaPostDetail, dlId: string, onFraction: (f: number) => void): Promise<{ skipped: number; reason?: string; note?: string }> {
  const r = enqueueDownload({ source, post, id: dlId, detail: d });
  saveForDownload(source.id, post);
  if (r.status === 'queued') toast('Already in line');
  else if (r.inLine > 1) toast(`Added to downloads · ${r.inLine} in line`);
  const stop = watchDownload(dlId, onFraction);
  try {
    return await r.done;
  } finally {
    stop();
  }
}
/**
 * A download is also in Saved (owner, 2026-12-20): the tap saves the post at once (bookmarks fill in everywhere). The
 * core adds it again when the download lands (media.downloadAdd), which covers downloads the queue resumed after a
 * restart. Only when the saved list is known, so an already-saved post never jumps to the top of Saved.
 */
function saveForDownload(sourceId: string, post: MediaPost): void {
  const key = `${sourceId}|${post.id}`;
  if (!savedKnown || savedTiles.has(key)) return;
  savedTiles.add(key);
  drawTileSaves(key);
  void callCore<SaveResult>('media.save', { sourceId, post, on: true })
    .then((r) => {
      noteSaveCount(r);
      savedChanged({ key, on: true }, refreshTileSaves);
    })
    .catch(() => {
      savedTiles.delete(key);
      drawTileSaves(key);
    });
}
// Every screen showing Downloads redraws when a post lands (also posts the queue resumed after a restart); the
// bookmarks and Saved too, since the core put the post in Saved.
onDownloadFinished(() => {
  for (const w of downloadWatchers) w();
  refreshTileSaves();
  for (const w of savedWatchers) w();
});
// …and again once its videos were measured (the quality pill), which now runs beside the queue.
onDownloadMeasured(() => {
  for (const w of downloadWatchers) w();
});

/** The toast after a download: how many videos were left out, and why (the first one's reason). */
function downloadedToast(r: { skipped: number; reason?: string; note?: string }): string {
  if (!r.skipped) return r.note ? `Downloaded · ${r.note}` : 'Downloaded';
  return `Downloaded · ${r.skipped} video${r.skipped === 1 ? '' : 's'} skipped${r.reason ? ` (${r.reason.replace(/\.$/, '')})` : ''}`;
}

/**
 * A download that failed: the reason, kept in ERO › Download Problems (the queue records its own failures; one
 * that happened before the queue, e.g. the post page not loading, is recorded here), in a toast that stays 10 s and
 * opens the details when tapped. Cancels say nothing.
 */
function downloadFailed(err: unknown, id: string, source: MediaSourceInfo, post: MediaPost): void {
  const text = errText(err);
  if (/cancel/i.test(text) || errCode(err) === 'CANCELLED') return;
  if (/not implemented|unimplemented/i.test(text)) return toast('Update the app to download.', true);
  let rec = downloadProblems().find((x) => x.id === id);
  if (!rec || Date.now() - rec.at > 15_000) {
    rec = recordDownloadProblem({
      id,
      sourceId: source.id,
      postId: post.id,
      title: post.title,
      code: errCode(err) || 'FAILED',
      message: text,
      detail: { 'page.step': 'post page', ...problemDetailOf(err) },
      tries: 1,
      outcome: 'gave-up',
      post,
    });
  }
  const key = rec.key;
  problemToast(text, () => openDownloadProblems(key));
}

/** The toast after a download; when videos were left out it stays 10 s and a tap shows why. */
function downloadedNotice(done: { skipped: number; reason?: string; note?: string }, id: string): void {
  const rec = done.skipped ? downloadProblems().find((x) => x.id === id && x.outcome === 'partial') : undefined;
  if (!rec) return toast(downloadedToast(done));
  problemToast(downloadedToast(done), () => openDownloadProblems(rec.key));
}

/** A post with both videos and photos (the Both list): opens its page instead of playing. */
function isBoth(p: Pick<MediaPost, 'hasVideo' | 'photoCount'>): boolean {
  return p.hasVideo && (p.photoCount ?? 0) > 0;
}

/** Which of Videos / Photos / Both a post is under. */
function kindOf(p: Pick<MediaPost, 'hasVideo' | 'photoCount'>): PostFilter {
  return isBoth(p) ? 'both' : p.hasVideo ? 'video' : 'photo';
}

function needsNative(s: MediaStream): boolean {
  return pageUrl(s) === null;
}

/** The app's downloads folder (asked once; its absolute path can change between app updates, so never stored). */
let downloadsRoot: Promise<string> | null = null;
function downloadsDir(): Promise<string> {
  if (downloadsRoot) return downloadsRoot;
  const next = TachiNative.downloadsDir()
    .then((r: { dir: string }) => r.dir.replace(/\/+$/, ''))
    .catch((err: unknown) => {
      downloadsRoot = null;
      throw err;
    });
  downloadsRoot = next;
  return next;
}

/** A downloaded file as the page can load it (Capacitor's local file URL). */
async function localFile(id: string, name: string): Promise<{ path: string; src: string }> {
  return localSrc(await downloadsDir(), id, name);
}
/** localFile with the folder already known (a list of 1,000 downloads asks for the folder once, not 1,000 times). */
function localSrc(dir: string, id: string, name: string): { path: string; src: string } {
  const path = `${dir}/${id}/${name}`;
  // Videos on the phone: tnfile:// reads them from disk in ranges (GalleryLocalFiles.swift), so they start at once;
  // Capacitor's file URL read a whole open range into memory (large videos stalled or failed). Photos stay on it.
  if (Capacitor.isNativePlatform() && /\.(mp4|m4v|mov)$/i.test(name)) {
    return { path, src: `tnfile://d/${encodeURIComponent(id)}/${encodeURIComponent(name)}` };
  }
  return { path, src: Capacitor.convertFileSrc(`file://${path}`) };
}

function bytesLabel(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}

/** One post saved or unsaved (`key` = "sourceId|postId"); no change given = the whole list may differ (a sync). */
interface SavedChange {
  key: string;
  on: boolean;
}
/** Screens showing the Saved list update when a post is saved or unsaved anywhere. */
const savedWatchers = new Set<(ch?: SavedChange) => void>();
/** Saved posts in total, as last counted (ERO home's row adjusts it for single changes, no refetch). */
let savedCount = -1;

/** ERO home's Saved row: "N saved posts" (kept current as posts are saved and unsaved). */
let savedRowHost: HTMLElement | null = null;
function drawSavedCount(block: HTMLElement): void {
  const el = block.querySelector('[data-saved-count]');
  if (el && savedCount >= 0) el.textContent = savedCount ? `${savedCount} saved post${savedCount === 1 ? '' : 's'}` : 'Your bookmarks from every source';
}
function countSaved(block: HTMLElement, ch?: SavedChange): void {
  if (!savedRowHost)
    savedWatchers.add((c) => {
      if (savedRowHost) countSaved(savedRowHost, c);
    });
  savedRowHost = block;
  if (ch && savedCount >= 0) {
    drawSavedCount(block);
    return;
  }
  // Keys + count only (no post data): a few KB instead of every saved post.
  void callCore<{ keys: string[]; count: number }>('media.savedKeys')
    .then((r) => {
      savedCount = r.count;
      savedTiles.clear();
      for (const k of r.keys) savedTiles.add(k);
      savedKnown = true;
      drawSavedCount(block);
    })
    .catch(() => undefined);
}
/** media.save's answer: Saved's size after the change (no list re-read). */
interface SaveResult {
  saved: boolean;
  count?: number;
  key?: string;
}
function noteSaveCount(r: SaveResult | undefined): void {
  if (typeof r?.count === 'number') savedCount = r.count;
}

export const MEDIA_SOURCES_CHANGED = 'tn-media-sources-changed';
/** Hold this long on a post for its preview. */
export const PEEK_MS = 420;
/** A finger that moves this far before the hold completes is scrolling. */
export const PEEK_SLOP_PX = 10;
/** Save the video position at most this often while it plays. */
const PROGRESS_EVERY_MS = 5000;
/** A post's photo grid adds this many at a time as you scroll. */
const PHOTO_PAGE = 60;
/** Saved and Downloads draw this many tiles at a time as you scroll. */
const LOCAL_PAGE = 60;

const CSS = `
/* Button classes are written twice (.x.x) so they outrank panel.ts's .tn-v button reset (0,1,1). */
.tn-m-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:12px}
.tn-m-grid.g3{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.tn-m-gspace{grid-column:1/-1;height:0;pointer-events:none}
.tn-m-tile.tn-m-tile{position:relative;display:block;width:100%;border-radius:14px;overflow:hidden;background:var(--fill-3);aspect-ratio:3/4;
  -webkit-touch-callout:none;touch-action:manipulation;transition:transform .15s var(--ease-ios)}
.tn-m-tile.tn-m-tile:active,.tn-m-tile.tn-m-tile.is-held{transform:scale(.96)}
.tn-m-tile.tn-m-tile img,.tn-m-av img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .25s;-webkit-user-drag:none;pointer-events:none}
.tn-m-tile.tn-m-tile img.is-in,.tn-m-av img.is-in,.tn-m-ph.tn-m-ph img.is-in{opacity:1}
.tn-m-cap{position:absolute;left:0;right:0;bottom:0;padding:28px 10px 0;border-bottom:9px solid transparent;background:linear-gradient(transparent,rgba(0,0,0,.78));background-origin:border-box;color:#fff;
  font-size:var(--fs-footnote);line-height:1.25;text-align:left;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.tn-m-badge{position:absolute;top:8px;left:8px;display:flex;align-items:center;gap:4px;padding:3px 8px;border-radius:10px;
  background:rgba(0,0,0,.6);color:#fff;font-size:12px;font-weight:600}
.tn-m-resume{position:absolute;left:0;bottom:0;height:3px;background:var(--tint)}
/* Tile state marks (Direction A): nothing at rest; a saved post shows a gold bookmark in a dark glass circle (top
 * right; tap = remove from Saved), a downloaded or downloading one a download mark beside it. Saving, the site
 * bookmark and downloading are on the post page, the feed and the player; the caption keeps the tile's full width. */
.tn-m-tsave,.tn-m-tdl{position:absolute;top:6px;right:6px;z-index:2;display:none;width:26px;height:26px;border-radius:13px;align-items:center;justify-content:center;
  background:rgba(20,20,24,.55);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);color:#fff}
.tn-m-tsave.on{display:flex;color:#ffd166}
.tn-m-tsave .icon{--icon-size:14px!important}
.tn-m-tsave:active,.tn-m-tdl:active{transform:scale(.85)}
.tn-m-tsave.tn-m-xsave{display:none!important}
.tn-m-tdl.on,.tn-m-tdl.run{display:flex}
.tn-m-tile:has(.tn-m-tsave.on) .tn-m-tdl{right:36px}
.tn-m-tdl .icon{--icon-size:15px!important}
.tn-m-tdl.on{color:#fff}
.tn-m-tdl.run i{position:absolute;width:20px;height:20px;border-radius:50%;background:conic-gradient(var(--tint) var(--p,0%),rgba(255,255,255,.3) 0);-webkit-mask:radial-gradient(circle,transparent 7px,#000 7.5px);mask:radial-gradient(circle,transparent 7px,#000 7.5px)}
.tn-m-chipsep{flex:none;width:1px;align-self:stretch;margin:6px 2px;background:var(--separator,rgba(128,128,128,.4))}
.tn-m-dlall{display:flex;align-items:center;gap:10px;margin-top:10px}
.tn-v .tn-m-dlall .btn{flex:none;width:auto;margin:0;min-height:36px;padding:0 16px;display:flex;align-items:center;gap:6px}
.tn-m-dlall span{flex:1;min-width:0;font-size:var(--fs-footnote,13px);color:var(--label-2)}
.tn-m-gcard.tn-m-gcard{display:flex;flex-direction:column;align-items:stretch;gap:6px;width:100%;text-align:center;-webkit-touch-callout:none}
.tn-m-av{position:relative;display:block;width:100%;aspect-ratio:1;border-radius:18px;overflow:hidden;background:var(--fill-3)}
.tn-m-av{transition:transform .15s var(--ease-ios)}
.tn-m-gcard.tn-m-gcard:active .tn-m-av{transform:scale(.96)}
.tn-m-gname{font-size:var(--fs-footnote);line-height:1.2;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.tn-m-gcount{font-size:12px;color:var(--label-2);margin-top:-4px}
.tn-m-gcard[data-k="person"] .tn-m-av{border-radius:50%}
.tn-m-grid:has(>.tn-m-gcard){row-gap:20px}
.tn-m-chips{display:flex;gap:8px;overflow-x:auto;padding:12px 0 2px;margin:0 -16px;padding-left:16px;padding-right:16px;scroll-padding-inline:16px;scrollbar-width:none}
.tn-m-chips::-webkit-scrollbar{display:none}
.tn-m-chipwrap .tn-m-chips{margin-right:0;padding-right:8px;scroll-padding-inline:16px 8px;-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 14px),transparent)}
.tn-m-chip.tn-m-chip{flex:none;min-height:34px;padding:0 14px;border-radius:17px;background:var(--bg-grouped-2);color:var(--label);font-size:var(--fs-subhead,15px);white-space:nowrap}
.tn-m-chip.tn-m-chip{transition:opacity .15s,transform .15s var(--ease-ios)}
.tn-m-chip.tn-m-chip:active{opacity:.6;transform:scale(.96)}
.tn-m-chip.tn-m-chip.on{background:var(--tint);color:var(--on-tint);font-weight:600}
.tn-m-shelf{display:flex;gap:10px;overflow-x:auto;margin:0 -16px;padding:4px 16px 2px;scroll-padding-inline:16px;scrollbar-width:none;scroll-snap-type:x proximity}
.tn-v [data-shelves]>.sec{padding-left:0;padding-right:0}
.tn-m-shelf::-webkit-scrollbar{display:none}
.tn-m-shelf>*{flex:none;scroll-snap-align:start}
.tn-m-shelf>.tn-m-tile.tn-m-tile{width:31%}
.tn-m-shelf>[data-err],.tn-m-shelf>.note{width:100%;white-space:normal}
.tn-m-shelf .tn-m-gcard.tn-m-gcard{width:22%}
.tn-m-search{display:flex;gap:8px;align-items:center;margin-top:10px}
.tn-m-search .tn-m-sfield{flex:1;min-width:0}
.tn-m-meta{position:absolute;top:8px;right:8px;display:flex;align-items:center;gap:4px;padding:3px 7px;border-radius:9px;background:rgba(0,0,0,.62);color:#fff;
  font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;pointer-events:none}
.tn-m-shelf .tn-m-tile:has(.tn-m-badge) .tn-m-meta b,.tn-m-shelf .tn-m-tile:has(.tn-m-badge) .tn-m-meta b+span::before{display:none}.tn-m-meta b{font-weight:700;color:rgba(255,255,255,.78)}
.tn-m-meta b+span::before{content:'';display:inline-block;width:3px;height:3px;border-radius:50%;background:rgba(255,255,255,.6);margin:0 5px 2px 0;vertical-align:middle}
.tn-m-fbtn.tn-m-fbtn{position:relative;flex:none;display:flex;align-items:center;justify-content:center;width:40px;height:36px;border-radius:10px;background:var(--fill-3);color:var(--tint)}
.tn-m-fbtn.tn-m-fbtn:active{opacity:.6}
.tn-m-fbtn.tn-m-fbtn.on{background:var(--tint);color:var(--on-tint)}
.tn-m-fbtn.tn-m-fbtn i:not(.icon){position:absolute;top:-5px;right:-5px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--red,#ff3b30);color:#fff;font:700 11px/18px -apple-system,system-ui;font-style:normal;text-align:center}
.tn-m-fsum{display:flex;align-items:center;gap:8px;margin:10px 0 0;font-size:var(--fs-footnote,13px);color:var(--label-2)}
.tn-m-fsum span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tn-m-fbody{padding:4px 16px calc(16px + env(safe-area-inset-bottom))}
.tn-m-fsec{margin-top:14px}
.tn-m-fh{margin:0 0 2px;font-size:var(--fs-footnote,13px);font-weight:600;text-transform:uppercase;letter-spacing:.02em;color:var(--label-2)}
.tn-m-fchips{flex-wrap:wrap;overflow:visible;margin:0;padding:6px 0 0}
.tn-m-fnote{margin:18px 0 0;font-size:var(--fs-footnote,13px);color:var(--label-2)}
.tn-v.tn-m-feedv{background:#000}
.tn-v.tn-m-feedv>.hd{display:none}
.tn-v.tn-m-feedv>.body{padding:0!important;overflow:hidden;position:relative;height:100%}
.tn-m-feed{position:absolute;inset:0;overflow-y:scroll;scroll-snap-type:y mandatory;overscroll-behavior:contain;background:#000;scrollbar-width:none}
.tn-m-feed::-webkit-scrollbar{display:none}
.tn-m-slide{position:absolute;left:0;right:0;height:100%;scroll-snap-align:start;scroll-snap-stop:always;overflow:hidden;background:#000;color:#fff;container-type:size}
/* Only the slides near the one on screen are in the page; this keeps the scroll length of every loaded video. */
.tn-m-fsize{position:absolute;left:0;top:0;width:1px;pointer-events:none;visibility:hidden}
.tn-m-feed>.tn-m-sempty[data-err],.tn-m-feed>.tn-m-ftail{bottom:auto;height:100%;scroll-snap-align:start}
.tn-m-ftail{color:rgba(255,255,255,.7);font-size:var(--fs-footnote)}
/* The poster and the video sit in the same box (the video's shape once known, --ar), so nothing jumps at the start. */
.tn-m-slide>img,.tn-m-slide>video{position:absolute;inset:0;margin:auto;width:100%;height:100%;object-fit:contain;background:#000}
.tn-m-slide.has-ar>img,.tn-m-slide.has-ar>video{width:min(100cqw,calc(100cqh * var(--ar)));height:min(100cqh,calc(100cqw / var(--ar)));object-fit:contain}
/* Over a reel, toasts sit under its top bar, never over the caption and the Like / Save buttons. */
body:has(.tn-m-feedv.is-open) .toast-host{top:calc(var(--safe-top) + 56px);bottom:auto}
/* The poster fills the frame the video will have (a cover of another shape never shows its own shape first). */
.tn-m-slide.has-ar>img{object-fit:cover}
/* Fill (the default; a pinch or the ERO setting picks Fit): the whole screen edge to edge, cropped. */
.tn-m-slide.fill-img>img,.tn-m-slide.fill-vid>video{width:100%;height:100%;object-fit:cover}
.tn-m-slide>img{transition:opacity .2s}
.tn-m-slide>img.is-hidden{opacity:0}
.tn-m-sstate{position:absolute;inset:0;margin:auto;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;pointer-events:none}
.tn-m-slide.has-ar>.tn-m-sstate{width:max(min(100cqw,260px),min(100cqw,calc(100cqh * var(--ar))));height:max(min(100cqh,220px),min(100cqh,calc(100cqw / var(--ar))))}
/* A start under 0.3 s shows only the poster (reads as instant, no spinner flash); the spinner fades in after that. */
.tn-m-sstate>.spin{width:34px;height:34px;border-radius:50%;border:3px solid rgba(255,255,255,.3);border-top-color:#fff;box-shadow:0 0 0 6px rgba(0,0,0,.25);opacity:0;animation:tn-m-spin .8s linear infinite,tn-m-show .2s ease .3s forwards}
@keyframes tn-m-show{to{opacity:1}}
.tn-m-sstate>*{pointer-events:auto}
.tn-m-why{font-size:12px;opacity:.7;max-width:260px;text-align:center}
.tn-m-sstate[hidden]{display:none}
.tn-m-slide.is-paused::after{content:'';position:absolute;left:50%;top:50%;width:64px;height:64px;margin:-32px;border-radius:32px;background:rgba(0,0,0,.45) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='white'%3E%3Cpath d='M8 5v14l11-7z'/%3E%3C/svg%3E") center/30px no-repeat;pointer-events:none}
.tn-m-scap{position:absolute;left:0;right:calc(72px + env(safe-area-inset-right));bottom:0;padding:60px 16px calc(66px + env(safe-area-inset-bottom)) max(16px,calc(8px + env(safe-area-inset-left)));background:linear-gradient(transparent,rgba(0,0,0,.75));pointer-events:none}
.tn-m-scap>*{pointer-events:auto}
.tn-m-scap p{margin:6px 0 4px;font-size:15px;line-height:1.3;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.tn-m-sgroup.tn-m-sgroup{font-weight:700;font-size:15px;color:#fff}
.tn-m-smeta{font-size:12px;opacity:.8;font-variant-numeric:tabular-nums}
.tn-m-sside{position:absolute;right:calc(10px + env(safe-area-inset-right));bottom:calc(28px + env(safe-area-inset-bottom));display:flex;flex-direction:column;gap:18px}
.tn-m-sside button{display:flex;flex-direction:column;align-items:center;gap:4px;color:#fff;font-size:11px;font-weight:600;text-shadow:0 1px 3px rgba(0,0,0,.6)}
.tn-m-sside button:active{opacity:.6}
.tn-m-sprog{position:absolute;left:0;right:0;bottom:var(--tl,0px);height:2px;background:rgba(255,255,255,.2);transition:height .15s,opacity .2s}
.tn-m-sprog i{display:block;height:100%;width:0;background:#fff}
/* Timeline: a thin line 24 pt above the home-indicator inset in a 56 pt touch band (never in the inset). */
.tn-m-scrub{--tl:20px;position:absolute;left:env(safe-area-inset-left);right:env(safe-area-inset-right);bottom:calc(env(safe-area-inset-bottom) + 4px);height:56px;z-index:2;touch-action:none}
.tn-m-scrubt{position:absolute;left:0;right:0;bottom:calc(var(--tl) + 14px);text-align:center;font-size:15px;font-weight:600;font-variant-numeric:tabular-nums;color:#fff;text-shadow:0 1px 6px rgba(0,0,0,.7);opacity:0;pointer-events:none;transition:opacity .15s}
.tn-m-slide.is-scrubbing .tn-m-sprog{height:6px;opacity:1}
.tn-m-slide.is-scrubbing .tn-m-scrubt{opacity:1}
.tn-m-stime{position:absolute;left:12px;bottom:calc(var(--tl) + 8px);padding:2px 7px;border-radius:8px;background:rgba(0,0,0,.45);font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;color:#fff;pointer-events:none;transition:opacity .2s}
.tn-m-stime:empty,.tn-m-slide.is-scrubbing .tn-m-stime,.tn-m-feedv.is-bare .tn-m-stime{opacity:0}
.tn-m-slide.is-scrubbing .tn-m-scap{opacity:0}
/* Frame preview while dragging a timeline (a muted copy of the video, seeked to the drag point). */
.tn-m-fprev{position:absolute;bottom:calc(100% + 12px);width:min(68vw,480px,calc(58vh * 9 / 16));aspect-ratio:9/16;border-radius:10px;overflow:hidden;background:#111;border:2px solid #fff;box-shadow:0 8px 30px rgba(0,0,0,.5);pointer-events:none;z-index:4}
.tn-m-fprev.is-wide{width:min(92vw,640px,calc(52vh * 16 / 9))}
.tn-m-fprev[hidden]{display:none}
.tn-m-fprev video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.tn-m-fprev span{position:absolute;left:0;right:0;bottom:0;padding:14px 0 5px;text-align:center;font-size:16px;font-weight:600;font-variant-numeric:tabular-nums;color:#fff;background:linear-gradient(transparent,rgba(0,0,0,.7))}
/* Tap away from the middle: every control hides (truly full screen); tap again to bring them back. */
.tn-m-fbar,.tn-m-scap,.tn-m-sside,.tn-m-frail{transition:opacity .2s}
/* Bookmarks in the feed: bottom right, like reels (account bookmark above the app's own). */
.tn-m-frail{position:absolute;right:calc(8px + env(safe-area-inset-right));bottom:calc(68px + env(safe-area-inset-bottom));z-index:3;display:flex;flex-direction:column;gap:14px}
.tn-m-frail.tn-m-frail button{width:48px;height:48px;border-radius:24px;display:flex;align-items:center;justify-content:center;color:#fff;background:rgba(0,0,0,.32);box-shadow:inset 0 0 0 .5px rgba(255,255,255,.22);filter:drop-shadow(0 1px 3px rgba(0,0,0,.5))}
.tn-m-frail.tn-m-frail button[hidden]{display:none}
.tn-m-frail.tn-m-frail button[aria-pressed="true"]{color:var(--tint)}
.tn-m-frail.tn-m-frail button:active{transform:scale(.88)}

.tn-m-feedv:has(.tn-m-slide.is-scrubbing) .tn-m-frail{opacity:0;pointer-events:none}
.tn-m-feedv.is-bare .tn-m-frail,.tn-m-feedv.is-bare .tn-m-fbar,.tn-m-feedv.is-bare .tn-m-scap,.tn-m-feedv.is-bare .tn-m-sside,.tn-m-feedv.is-bare .tn-m-slide:not(.is-scrubbing) .tn-m-sprog{opacity:0;pointer-events:none}
.tn-m-feedv.is-bare .tn-m-scap>*{pointer-events:none}
.tn-m-bsep{display:inline-block;width:1px;height:10px;margin:0 4px;background:rgba(255,255,255,.5)}
/* Full screen fills edge to edge (under the island and the home bar) unless Fit is picked; controls stay inside the safe area. */
.tn-m-player.is-full.fill-vid video,.tn-m-player.is-full.fill-img img{object-fit:cover}
.tn-m-fbar{position:absolute;left:0;right:0;top:0;z-index:2;display:flex;align-items:center;gap:10px;padding:calc(8px + env(safe-area-inset-top)) calc(12px + env(safe-area-inset-right)) 10px calc(12px + env(safe-area-inset-left));background:linear-gradient(rgba(0,0,0,.55),transparent);color:#fff;pointer-events:none}
.tn-m-fbar>*{pointer-events:auto}
.tn-m-fbar span{flex:1;min-width:0;text-align:center;font-weight:600;font-size:15px}
.tn-m-fbar button{width:38px;height:38px;border-radius:19px;display:flex;align-items:center;justify-content:center;color:#fff;background:rgba(0,0,0,.35)}
.tn-m-sempty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:24px;color:#fff}
.tn-m-wbtn.tn-m-wbtn{flex:none;display:flex;align-items:center;justify-content:center;gap:6px;height:34px;padding:0 14px;border-radius:17px;background:var(--tint);color:var(--on-tint);font-weight:600;font-size:15px}
.tn-m-wbtn.tn-m-wbtn:active{opacity:.6}
.tn-m-more{display:flex;justify-content:center;padding:18px 0 4px;color:var(--label-2);font-size:var(--fs-footnote);min-height:24px}
.tn-m-mwait{width:100%;display:flex;flex-direction:column;align-items:center;gap:12px;margin-top:-8px}
.tn-m-skrow{width:100%;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.tn-m-skrow.g3{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.tn-m-pulse{animation:tn-m-pulse .6s ease-out}
@keyframes tn-m-pulse{0%,35%{outline:3px solid var(--accent,#a8b4ff);outline-offset:-3px}100%{outline:3px solid transparent;outline-offset:-3px}}
.tn-m-endl{color:var(--label-2);text-align:center}
.tn-v .hd .tn-m-top{position:absolute;bottom:0;display:flex;align-items:center;justify-content:center;width:44px;height:var(--nav-h);min-height:44px;
  color:var(--tint);opacity:0;pointer-events:none;transition:opacity .2s;z-index:1}
.tn-v .hd .tn-m-top.is-on{opacity:1;pointer-events:auto}
.tn-v .hd .tn-m-top:active{opacity:.5}
.tn-ero-top{opacity:0;pointer-events:none;transition:opacity .2s}.tn-ero-top.is-on{opacity:1;pointer-events:auto}
.tn-m-empty{padding:64px 28px 48px;text-align:center;color:var(--label-2);font-size:var(--fs-subhead,15px);line-height:1.35;text-wrap:balance}
.tn-m-empty .tn-m-eic{display:flex;justify-content:center;margin-bottom:14px;color:var(--label-3)}
.tn-m-empty b{display:block;color:var(--label);font-size:22px;font-weight:700;margin-bottom:8px}
.tn-m-player{position:relative;margin:4px -16px 0;background:#000;aspect-ratio:var(--par,16/9);overflow:hidden;container-type:size}
.tn-m-player.is-full{position:fixed;inset:0;margin:0;aspect-ratio:auto;z-index:130}
.tn-m-pctl{position:absolute;left:0;right:0;bottom:0;display:flex;align-items:flex-end;gap:8px;padding:18px 8px calc(4px + var(--pad-b,0px));background:linear-gradient(transparent,rgba(0,0,0,.6));color:#fff;transition:opacity .2s}
.tn-m-player.is-full .tn-m-pctl{--pad-b:env(safe-area-inset-bottom);padding-left:max(8px,env(safe-area-inset-left));padding-right:max(8px,env(safe-area-inset-right))}
.tn-m-player.is-bare .tn-m-pctl{opacity:0;pointer-events:none}
.tn-m-pctl .tn-m-fprev{bottom:calc(100% + 6px)}
.tn-m-pctl.tn-m-pctl button{width:36px;height:36px;margin-bottom:2px;flex:none;border-radius:18px;display:flex;align-items:center;justify-content:center;color:#fff;background:rgba(0,0,0,.35)}
/* 44 pt touch targets around the 36 pt circles; Like and Save sit in the page's bar until full screen (no twins). */
.tn-m-pctl button,.tn-m-fbar button{position:relative}.tn-m-pctl button::after,.tn-m-fbar button::after{content:'';position:absolute;inset:-4px}
.tn-m-player:not(.is-full) .tn-m-pctl :is([data-plike],[data-psave],[data-xsave]){display:none}
.tn-m-pseek{flex:1;min-width:0;height:56px;box-sizing:border-box;padding-bottom:6px;display:flex;align-items:flex-end;touch-action:none}
.tn-m-pseek input{flex:1;min-width:0;margin:0;accent-color:#fff;height:28px;pointer-events:none}
.tn-m-pctl .t{font-size:12px;line-height:16px;margin-bottom:12px;font-variant-numeric:tabular-nums;white-space:nowrap}
.tn-m-seek{position:absolute;top:50%;transform:translateY(-50%);padding:8px 14px;border-radius:20px;background:rgba(0,0,0,.55);color:#fff;font-weight:600;font-size:15px;pointer-events:none;z-index:3;animation:tn-m-fade .65s ease-out forwards}
.tn-m-seek.l{left:12%}
.tn-m-seek.r{right:12%}
@keyframes tn-m-fade{0%{opacity:0}15%{opacity:1}70%{opacity:1}100%{opacity:0}}
.tn-m-player video,.tn-m-player img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000}
/* The poster fills the frame the video will have (--ear), so the first frame lands exactly on it; then it fades. */
.tn-m-player>img{margin:auto;width:min(100cqw,calc(100cqh * var(--ear,1.7778)));height:min(100cqh,calc(100cqw / var(--ear,1.7778)));object-fit:cover;transition:opacity .2s}
.tn-m-player>img.is-gone{opacity:0}
.tn-m-player.is-full.fill-img>img{width:100%;height:100%}
.tn-m-player .msg{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;color:#fff;font-size:var(--fs-footnote);text-align:center;padding:16px;pointer-events:none}
.tn-m-player .msg :is(button,a){pointer-events:auto}
.tn-m-player .spin{width:28px;height:28px;border-radius:50%;border:3px solid rgba(255,255,255,.25);border-top-color:#fff;animation:tn-m-spin .8s linear infinite}
@keyframes tn-m-spin{to{transform:rotate(360deg)}}
.tn-m-title{margin:14px 0 0;font-size:var(--fs-title3,20px);font-weight:600;line-height:1.25;-webkit-user-select:text;user-select:text}
.tn-m-pmeta{margin-top:4px;color:var(--label-2);font-size:var(--fs-footnote)}
.tn-m-vids{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.tn-m-ph.tn-m-ph{position:relative;display:block;width:100%;aspect-ratio:2/3;border-radius:8px;overflow:hidden;background:var(--fill-3);-webkit-touch-callout:none}
.tn-m-ph.tn-m-ph{transition:opacity .15s}
.tn-m-ph.tn-m-ph:active{opacity:.7}
.tn-m-ph.tn-m-ph img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .25s;pointer-events:none}
.tn-m-peek{position:fixed;inset:0;z-index:130;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;
  background:rgba(0,0,0,.45);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);opacity:0;transition:opacity .18s;pointer-events:none}
.tn-m-peek.is-open{opacity:1}
.tn-m-peek .card{position:relative;width:min(86vw,520px);max-height:68vh;aspect-ratio:var(--ar,3/4);border-radius:18px;overflow:hidden;background:#000;
  box-shadow:0 20px 60px rgba(0,0,0,.5);transform:scale(.92);transition:transform .22s var(--ease-ios)}
.tn-m-peek.is-open .card{transform:none}
.tn-m-peek video,.tn-m-peek img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.tn-m-peek .t{max-width:min(86vw,520px);color:#fff;font-size:var(--fs-subhead,15px);font-weight:600;text-align:center;text-shadow:0 1px 6px rgba(0,0,0,.5)}
.tn-m-peek .hint{color:rgba(255,255,255,.75);font-size:12px}
.tn-m-srcicon{position:relative;display:inline-flex;width:42px;height:42px;border-radius:22%;overflow:hidden;background:var(--fill-3);align-items:center;justify-content:center;color:var(--tint);flex:none}
/* A source picture that loaded: white plate under see-through logos + a hairline edge (app-icon look). */
.tn-m-srcicon:has(>img.is-in){background:#fff}
.tn-m-srcicon:has(>img.is-in)::after{content:'';position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 .5px var(--separator,rgba(128,128,128,.35));pointer-events:none}
.tn-m-srcicon img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .25s}
.tn-m-srcicon img.is-in{opacity:1}
.tn-v .tn-m-hrow{display:flex;align-items:center;gap:12px;width:100%;padding:6px 0;text-align:left}
.tn-m-hrow:active{opacity:.6}
.tn-m-hcov{position:relative;flex:none;width:52px;height:70px;border-radius:8px;overflow:hidden;background:var(--fill-3)}
.tn-m-hcov img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .25s}
.tn-m-hcov img.is-in{opacity:1}
.tn-m-hcov i{position:absolute;left:0;bottom:0;height:3px;background:var(--tint)}
.tn-m-htext{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.tn-m-htitle{font-size:var(--fs-body,17px);line-height:1.25;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.tn-m-hsub{font-size:var(--fs-footnote,13px);color:var(--label-2)}
.tn-m-hdel{flex:none;display:flex;width:40px;height:40px;align-items:center;justify-content:center;color:var(--label-2)}
.tn-m-errbox .acts{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:20px}
.tn-v .tn-m-errbox .acts .btn{flex:none;width:auto;margin:0;min-width:150px;padding:0 24px}
`;

let styled = false;
function ensureStyle(): void {
  if (styled) return;
  styled = true;
  const s = document.createElement('style');
  s.textContent = CSS + GENRE_CARD_WAIT_CSS;
  document.head.append(s);
  // Genre cards' look and pictures (ui-genre-cards.js): ready before the first genre screen draws.
  genreCardsScript.prefetch();
  // Full-screen player, photo viewer and Watch feed hide the status bar (ero-immersive.ts).
  watchEroImmersive();
  // Tile bookmarks: handled before the tile's own tap/hold (capture phase), so a tap saves and never opens.
  document.addEventListener('pointerdown', (ev) => {
    if ((ev.target as Element | null)?.closest?.('[data-tsave], [data-xsave], [data-tdl]')) ev.stopPropagation();
  }, true);
  // The account bookmark (next to Save wherever Save is): bookmarks the post on the user's own site account.
  document.addEventListener('click', (ev) => {
    const b = (ev.target as Element | null)?.closest?.<HTMLElement>('[data-xsave]');
    if (!b || !b.dataset.xsave) return;
    ev.stopPropagation();
    ev.preventDefault();
    toggleAccount(b.dataset.xsave);
  }, true);
  document.addEventListener('click', (ev) => {
    const b = (ev.target as Element | null)?.closest?.<HTMLElement>('[data-tsave]');
    if (!b) return;
    ev.stopPropagation();
    ev.preventDefault();
    toggleTileSave(b);
  }, true);
  document.addEventListener('click', (ev) => {
    const b = (ev.target as Element | null)?.closest?.<HTMLElement>('[data-tdl]');
    if (!b) return;
    ev.stopPropagation();
    ev.preventDefault();
    tileDownload(b.dataset.tdl ?? '');
  }, true);
  savedWatchers.add(refreshTileSaves);
  refreshTileSaves(undefined);
  downloadWatchers.add(refreshTileDownloads);
  refreshTileDownloads();
}

// Tile downloads (bottom left of a tile): downloaded posts, runs in progress (fraction), and the sources tiles show.
const downloadedTiles = new Set<string>();
const tileRuns = new Map<string, number>();
const tileSources = new Map<string, MediaSourceInfo>();
function tileDlLook(key: string): { run: number | undefined; done: boolean; inner: string; label: string } {
  const cut = key.indexOf('|');
  const id = downloadIdOf(key.slice(0, cut), key.slice(cut + 1));
  const run = tileRuns.get(id);
  const done = downloadedTiles.has(id);
  const inner = run !== undefined ? `<i></i>${icon('stop.fill', 9)}` : icon(done ? 'arrow.down.circle.fill' : 'arrow.down.circle', 18);
  return { run, done, inner, label: run !== undefined ? 'Stop download' : done ? 'Downloaded' : 'Download' };
}
/** The tile download control as markup (postTile builds tiles as one string). */
function tileDlHtml(key: string): string {
  const l = tileDlLook(key);
  return `<span class="tn-m-tdl${l.done ? ' on' : ''}${l.run !== undefined ? ' run' : ''}" role="button" tabindex="0" data-tdl="${esc(key)}" aria-label="${l.label}" style="--p:${Math.round((l.run ?? 0) * 100)}%">${l.inner}</span>`;
}
function drawTileDl(el: HTMLElement): void {
  const l = tileDlLook(el.dataset.tdl ?? '');
  el.classList.toggle('on', l.done);
  el.classList.toggle('run', l.run !== undefined);
  el.style.setProperty('--p', `${Math.round((l.run ?? 0) * 100)}%`);
  if (el.dataset.look !== l.inner) {
    el.dataset.look = l.inner;
    el.innerHTML = l.inner;
  }
  el.setAttribute('aria-label', l.label);
}
function drawTileDls(key?: string): void {
  const sel = key ? `[data-tdl="${window.CSS.escape(key)}"]` : '[data-tdl]';
  for (const el of document.querySelectorAll<HTMLElement>(sel)) drawTileDl(el);
}
function refreshTileDownloads(): void {
  void callCore<DownloadEntry[]>('media.downloads')
    .then((list) => {
      downloadedTiles.clear();
      for (const x of list) downloadedTiles.add(x.id);
      drawTileDls();
    })
    .catch(() => undefined);
}
function tileDownload(key: string): void {
  const cut = key.indexOf('|');
  const source = tileSources.get(key.slice(0, cut));
  const post = findTilePost(key);
  if (cut < 1 || !source || !post) return;
  const id = downloadIdOf(source.id, post.id);
  haptic();
  if (tileRuns.has(id)) {
    void TachiNative.cancelDownload({ id }).catch(() => undefined);
    return;
  }
  if (downloadedTiles.has(id)) {
    toast('Already downloaded · in Spicy › Downloads');
    return;
  }
  tileRuns.set(id, 0);
  drawTileDls(key);
  void (async () => {
    try {
      const d = await callCore<MediaPostDetail>('media.post', { sourceId: source.id, postId: post.id, peek: true });
      const done = await downloadPost(source, post, d, id, (f) => {
        if (!tileRuns.has(id)) return;
        tileRuns.set(id, f);
        drawTileDls(key);
      });
      downloadedTiles.add(id);
      downloadedNotice(done, id);
      tileRuns.delete(id);
      for (const w of downloadWatchers) w();
    } catch (err) {
      downloadFailed(err, id, source, post);
    } finally {
      tileRuns.delete(id);
      drawTileDls(key);
    }
  })();
}

// Account bookmarks: state per post (from lists and post pages until tapped here; a tap wins), and source names.
const accountState = new Map<string, boolean>();
const accountTapped = new Set<string>();
const sourceNames = new Map<string, string>();
function noteAccount(source: MediaSourceInfo, p: Pick<MediaPost, 'id' | 'accountSaved'>): string {
  const key = `${source.id}|${p.id}`;
  sourceNames.set(source.id, source.name);
  if (typeof p.accountSaved === 'boolean' && !accountTapped.has(key)) accountState.set(key, p.accountSaved);
  return key;
}
/**
 * The site-account bookmark's glyph: a bookmark with an X drawn inside (Kasta 2026-12-11: the old person badge read
 * as "follow"). Saved = the plain bookmark, kept on this phone; this one = the post bookmarked on the user's own site
 * account. Outline when off, filled (the X cut dark) when on.
 */
function accountGlyph(on: boolean, size: number): string {
  // The X logo (simple-icons, CC0) inside the bookmark, so it never reads as "remove".
  const mark = `<path transform="translate(8.1 6.4) scale(.325)" fill="${on ? '#1c1c1e' : 'currentColor'}" d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"/>`;
  return `<svg class="tn-m-xglyph" width="${size + 3}" height="${size + 3}" viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 3h11a1.5 1.5 0 0 1 1.5 1.5V21l-7-4.4L5 21V4.5A1.5 1.5 0 0 1 6.5 3z" fill="${on ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>${mark}</svg>`;
}
/** The account-bookmark control's look; `el` keeps its size in data-xsize. */
function drawAccount(el: HTMLElement): void {
  const key = el.dataset.xsave ?? '';
  const on = accountState.get(key) === true;
  const name = sourceNames.get(key.slice(0, key.indexOf('|'))) ?? 'the site';
  el.innerHTML = accountGlyph(on, Number(el.dataset.xsize) || 17);
  el.classList.toggle('on', on);
  el.setAttribute('aria-label', on ? `Remove ${name} bookmark` : `Bookmark on ${name}`);
  el.setAttribute('aria-pressed', String(on));
}
function accountHtml(key: string, size: number, cls: string): string {
  const on = accountState.get(key) === true;
  const name = sourceNames.get(key.slice(0, key.indexOf('|'))) ?? 'the site';
  return `<span class="${cls}${on ? ' on' : ''}" role="button" tabindex="0" data-xsave="${esc(key)}" data-xsize="${size}" aria-label="${esc(on ? `Remove ${name} bookmark` : `Bookmark on ${name}`)}" aria-pressed="${on}">${accountGlyph(on, size)}</span>`;
}
function drawAccounts(key?: string): void {
  const sel = key ? `[data-xsave="${window.CSS.escape(key)}"]` : '[data-xsave]';
  for (const el of document.querySelectorAll<HTMLElement>(sel)) drawAccount(el);
}
function toggleAccount(key: string): void {
  const cut = key.indexOf('|');
  if (cut < 1) return;
  const sourceId = key.slice(0, cut);
  const name = sourceNames.get(sourceId) ?? 'the site';
  const on = accountState.get(key) !== true;
  accountState.set(key, on);
  accountTapped.add(key);
  drawAccounts(key);
  haptic();
  void callCore('media.accountBookmark', { sourceId, postId: key.slice(cut + 1), on })
    .then(() => toast(on ? `Bookmarked on ${name}` : `Removed from ${name} bookmarks`))
    .catch((err: unknown) => {
      accountState.set(key, !on);
      drawAccounts(key);
      toast(errText(err), true);
    });
}

// Saved state for the tile bookmarks (every list), and the posts tiles show (to save one without opening it).
const savedTiles = new Set<string>();
/** Whether the saved list has been read once (savedTiles is then the app's own copy, kept current by every save). */
let savedKnown = false;
const tilePosts = new Map<string, MediaPost>();
const TILE_POSTS_MAX = 3000;
/**
 * Screens that know their posts (a grid's map, Saved's list): asked when a tile's post fell out of tilePosts
 * (a long list past TILE_POSTS_MAX), so its corner bookmark and download still work. `alive` false = drop it.
 */
const postLookups = new Set<{ alive: () => boolean; get: (key: string) => MediaPost | undefined }>();
function findTilePost(key: string): MediaPost | undefined {
  const hit = tilePosts.get(key);
  if (hit) return hit;
  for (const l of postLookups) {
    if (!l.alive()) {
      postLookups.delete(l);
      continue;
    }
    const p = l.get(key);
    if (p) return p;
  }
  return undefined;
}
function drawTileSave(el: HTMLElement): void {
  const on = savedTiles.has(el.dataset.tsave ?? '');
  if (el.classList.contains('on') === on && el.firstElementChild) return; // unchanged: no rewrite
  el.innerHTML = icon(on ? 'bookmark.fill' : 'bookmark', 17);
  el.classList.toggle('on', on);
  el.setAttribute('aria-label', on ? 'Remove from Saved' : 'Save');
  el.setAttribute('aria-pressed', String(on));
}
function drawTileSaves(key: string): void {
  for (const el of document.querySelectorAll<HTMLElement>(`[data-tsave="${window.CSS.escape(key)}"]`)) drawTileSave(el);
}
/** Tile bookmarks: one change = that key's tiles only; none given = read the saved list again (boot, a sync). */
function refreshTileSaves(ch?: SavedChange): void {
  if (ch) {
    if (ch.on) savedTiles.add(ch.key);
    else savedTiles.delete(ch.key);
    drawTileSaves(ch.key);
    return;
  }
  void callCore<{ keys: string[]; count: number }>('media.savedKeys')
    .then((r) => {
      savedTiles.clear();
      for (const k of r.keys) savedTiles.add(k);
      savedKnown = true;
      savedCount = r.count;
      for (const el of document.querySelectorAll<HTMLElement>('[data-tsave]')) drawTileSave(el);
    })
    .catch(() => undefined);
}
/** A post was saved or unsaved (feed, post page, tile): every screen hears about that one change. */
function savedChanged(ch: SavedChange, skip?: (ch?: SavedChange) => void): void {
  for (const w of savedWatchers) if (w !== skip) w(ch);
}
function toggleTileSave(b: HTMLElement): void {
  const key = b.dataset.tsave ?? '';
  const cut = key.indexOf('|');
  const post = findTilePost(key);
  if (cut < 1 || !post) return;
  const on = !savedTiles.has(key);
  if (on) savedTiles.add(key);
  else savedTiles.delete(key);
  drawTileSaves(key);
  haptic();
  void callCore<SaveResult>('media.save', { sourceId: key.slice(0, cut), post, on })
    .then((r) => {
      noteSaveCount(r);
      toast(on ? 'Saved' : 'Removed from Saved');
      savedChanged({ key, on }, refreshTileSaves);
    })
    .catch((err: unknown) => {
      if (on) savedTiles.delete(key);
      else savedTiles.add(key);
      drawTileSaves(key);
      toast(errText(err), true);
    });
}

// Images of sources that need headers: fetched by the core when they near the screen, shown as blob URLs.
const relayCache = new Map<string, string>();
const RELAY_CACHE_MAX = 250;
const RELAY_PARALLEL = 4;
let relayActive = 0;
const relayWaiting: (() => void)[] = [];

async function relayUrl(sourceId: string, url: string, alive: () => boolean = () => true): Promise<string> {
  const hit = relayCache.get(url);
  if (hit) {
    relayCache.delete(url);
    relayCache.set(url, hit);
    return hit;
  }
  if (relayActive >= RELAY_PARALLEL) await new Promise<void>((resolve) => relayWaiting.push(resolve));
  if (!alive()) {
    relayWaiting.shift()?.(); // pass the turn on: this picture left the screen while it waited
    throw new Error('gone');
  }
  relayActive++;
  try {
    const r = await callCore<{ type: string; base64: string }>('media.image', { sourceId, url });
    const obj = URL.createObjectURL(await base64Blob(r.base64, r.type));
    relayCache.set(url, obj);
    trimRelayCache();
    return obj;
  } finally {
    relayActive--;
    relayWaiting.shift()?.();
  }
}

/**
 * Base64 to a Blob: Uint8Array.fromBase64 (Safari 18.2+, native, no JS loop). Older engines decode in 64 KB
 * slices with a yield between them, so a 300 KB cover never holds a frame (the page may not fetch a data: URL:
 * CSP connect-src 'none').
 */
async function base64Blob(b64: string, type: string): Promise<Blob> {
  const from = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
  if (typeof from === 'function') {
    try {
      return new Blob([from(b64) as BlobPart], { type });
    } catch {
      // malformed for the strict decoder: the sliced decoder below is lenient
    }
  }
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const parts: BlobPart[] = [];
  const SLICE = 65_536; // a multiple of 4 base64 chars
  for (let i = 0; i < clean.length; i += SLICE) {
    const bin = atob(clean.slice(i, i + SLICE));
    const bytes = new Uint8Array(bin.length);
    for (let j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
    parts.push(bytes);
    if (i + SLICE < clean.length) await new Promise<void>((res) => setTimeout(res, 0));
  }
  return new Blob(parts, { type });
}

/**
 * Frees the oldest pictures past the cap, but never one an image on a screen still shows: WebKit drops decoded
 * pictures that are off screen and reloads them from their address, and a freed address would leave a dark tile.
 */
function trimRelayCache(): void {
  if (relayCache.size <= RELAY_CACHE_MAX) return;
  const shown = new Set<string>();
  for (const im of document.querySelectorAll<HTMLImageElement>('img[src^="blob:"]')) shown.add(im.getAttribute('src') ?? '');
  for (const [u, obj] of relayCache) {
    if (relayCache.size <= RELAY_CACHE_MAX) break;
    if (shown.has(obj)) continue;
    relayCache.delete(u);
    URL.revokeObjectURL(obj);
  }
}

/** Points `el` at `url`: straight from the site, or through the core for sources that need headers. */
export function setImage(el: HTMLImageElement, url: string, sourceId: string | undefined): void {
  if (!sourceId) {
    el.src = url;
    return;
  }
  void relayUrl(sourceId, url, () => el.isConnected)
    .then((u) => {
      if (el.isConnected) el.src = u;
    })
    .catch(() => {
      if (el.isConnected) el.remove();
    });
}

// ---------------------------------------------------------------------------------------------------------------
// Video lengths a list didn't show: tiles on screen ask the core (post pages, remembered), a few at a time per source.
const noLengths = new Set<string>(); // sources whose post pages never had a length (asked twice): stop asking
const lengthMiss = new Map<string, number>();
// Resolutions a list didn't show (owner 2026-12-11: every video tile says 1080p / 4K…): filled the same way.
const noHeights = new Set<string>();
let lengthIO: IntersectionObserver | null = null;
/** The tile's top-right pill (made when the tile has none yet). */
function metaOf(tile: HTMLElement): HTMLElement {
  let meta = tile.querySelector<HTMLElement>('.tn-m-meta');
  if (!meta) {
    meta = document.createElement('span');
    meta.className = 'tn-m-meta';
    tile.querySelector('img')?.after(meta);
  }
  // The pill now says "video": drop the bare play pill (kept when it carries a photo count).
  const pill = tile.querySelector('.tn-m-badge');
  if (pill && !/\d/.test(pill.textContent ?? '')) pill.remove();
  return meta;
}
function showLength(tile: HTMLElement, sec: number): void {
  const meta = metaOf(tile);
  if (!meta.textContent?.includes(':')) {
    const t = document.createElement('span');
    t.textContent = formatDuration(sec);
    meta.append(t);
  }
}
function showHeight(tile: HTMLElement, h: number, sourceId: string): void {
  const q = qualityLabel(h);
  if (!q || tile.querySelector('.tn-m-meta b')) return;
  const b = document.createElement('b');
  b.textContent = q;
  metaOf(tile).prepend(b);
  // The drawn post too: Save / Download / the feed opened from this tile carry it.
  const post = tilePosts.get(`${sourceId}|${tile.dataset.post ?? tile.dataset.x ?? ''}`);
  if (post) post.height = h;
}
/** What tiles ask the core for once on screen: data-lsid → media.lengths, data-hsid → media.heights. */
const FILLS = {
  lsid: { method: 'media.lengths', stop: noLengths, show: (t: HTMLElement, v: number) => showLength(t, v) },
  hsid: { method: 'media.heights', stop: noHeights, show: showHeight },
} as const;
type FillKey = keyof typeof FILLS;
/**
 * Tiles of other screens (ERO Home's grid, by their first class) show a filled-in value their own way; they carry the
 * same data-lsid / data-hsid and the post id in data-fid.
 */
const tileViews = new Map<string, Record<FillKey, (t: HTMLElement, v: number) => void>>();
export const setTileView = (cls: string, view: Record<FillKey, (t: HTMLElement, v: number) => void>): void => void tileViews.set(cls, view);
const fillQueue = new Map<string, Set<string>>();
const fillBusy = new Set<string>();
function pumpFill(k: FillKey, sourceId: string): void {
  const f = FILLS[k];
  const qk = `${k}|${sourceId}`;
  const q = fillQueue.get(qk);
  if (!q?.size || fillBusy.has(qk) || f.stop.has(sourceId)) return;
  const ids = [...q].slice(0, 12);
  for (const id of ids) q.delete(id);
  fillBusy.add(qk);
  void callCore<Record<string, number>>(f.method, { sourceId, ids })
    .then((got) => {
      if (k === 'lsid') {
        lengthMiss.set(sourceId, Object.keys(got).length ? 0 : (lengthMiss.get(sourceId) ?? 0) + 1);
        if ((lengthMiss.get(sourceId) ?? 0) >= 2) noLengths.add(sourceId);
      }
      const s = window.CSS.escape(sourceId);
      for (const id of ids) {
        const i = window.CSS.escape(id);
        // Saved's tiles keep the post id in data-x (data-post would open it as a list tile).
        for (const t of document.querySelectorAll<HTMLElement>(`[data-${k}="${s}"]:is([data-post="${i}"],[data-x="${i}"],[data-fid="${i}"])`)) {
          t.removeAttribute(`data-${k}`);
          const v = got[id];
          const own = tileViews.get(t.classList[0] ?? '');
          if (v === undefined) continue;
          if (own) own[k](t, v);
          else f.show(t, v, sourceId);
        }
      }
    })
    .catch(() => f.stop.add(sourceId))
    .finally(() => {
      fillBusy.delete(qk);
      setTimeout(() => pumpFill(k, sourceId), 50);
    });
}
function watchLengths(root: ParentNode): void {
  lengthIO ??= new IntersectionObserver(
    (entries) => {
      const touched = new Set<string>();
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const el = e.target as HTMLElement;
        lengthIO?.unobserve(el);
        const id = el.dataset.post ?? el.dataset.x ?? el.dataset.fid;
        for (const k of ['lsid', 'hsid'] as const) {
          const sid = el.dataset[k];
          if (!sid || !id) continue;
          const qk = `${k}|${sid}`;
          let q = fillQueue.get(qk);
          if (!q) fillQueue.set(qk, (q = new Set()));
          q.add(id);
          touched.add(qk);
        }
      }
      for (const qk of touched) pumpFill(qk.slice(0, 4) as FillKey, qk.slice(5));
    },
    { rootMargin: '200px' },
  );
  for (const el of root.querySelectorAll<HTMLElement>('[data-lsid],[data-hsid]')) lengthIO.observe(el);
}
function watchTile(el: HTMLElement): void {
  if (!lengthIO) watchLengths(document.createElement('div'));
  lengthIO?.observe(el);
}
// Every tile that appears anywhere (grids, shelves, pages loaded later) is watched: only the nodes added (a page of
// tiles inserted into a grid is watched tile by tile, never by re-scanning the whole grid).
new MutationObserver((records) => {
  for (const r of records) {
    for (const n of r.addedNodes) {
      if (!(n instanceof HTMLElement)) continue;
      if (n.dataset.lsid || n.dataset.hsid) watchTile(n);
      else if (n.firstElementChild) watchLengths(n);
    }
  }
}).observe(document.documentElement, { childList: true, subtree: true });

// Pictures through the core's relay start as they near the view of their scrolling panel (load-ahead.ts: a margin
// on the window is clipped away inside a panel); every other ERO picture loads ahead the same way.
installLoadAhead();
function watchRelayed(root: HTMLElement): void {
  for (const el of root.querySelectorAll<HTMLImageElement>('img[data-relay]'))
    whenNear(el, () => {
      const url = el.dataset.relay;
      const sid = el.dataset.sid;
      if (!url || !sid) return;
      el.removeAttribute('data-relay');
      setImage(el, url, sid);
    });
}

/** Gallery screens open: while any is, the app switcher shows a blur instead (PrivacyShield.swift). */
let openScreens = 0;
/** Set while an ERO tab builds its embedded view (embedGalleryView): the next mediaPanel fills that pane. */
let embedHost: HTMLElement | null = null;

/**
 * Builds a gallery screen (openSaved, openDownloads, openHistory) as a tab of the ERO section: it fills `host`, has no
 * Back button, isn't part of the reopen-after-recovery stack and doesn't hold the privacy cover (the section does).
 * What it opens (a post, the feed) still slides in over everything as usual.
 */
export function embedGalleryView(host: HTMLElement, open: () => Panel): Panel {
  embedHost = host;
  try {
    return open();
  } finally {
    embedHost = null;
  }
}

function mediaPanel(title: string, testId: string, screen?: SavedGallery): Panel {
  if (embedHost) {
    const p = panel(title, testId, { host: embedHost });
    embedHost = null;
    barTopButton(p);
    return p;
  }
  const p = panel(title, testId);
  if (openScreens++ === 0) void TachiNative.setPrivacyCover({ on: true }).catch(() => undefined);
  if (screen) galleryStack.push(screen);
  saveGalleryStack();
  p.onClose(() => {
    if (--openScreens === 0) void TachiNative.setPrivacyCover({ on: false }).catch(() => undefined);
    if (screen) galleryStack.splice(galleryStack.lastIndexOf(screen), 1);
    saveGalleryStack();
  });
  edgeSwipeBack(p);
  barTopButton(p);
  return p;
}

/**
 * The back-to-top button between the bar's title and its right-side buttons (the "…" menu), plus a tap on the title.
 * Its slot is always kept (the title's insets leave room for it whether it shows or not), so nothing shifts when it
 * fades in; the insets follow the right side's width (one or two buttons) and stay symmetric so the title stays
 * centred and truncates with an ellipsis.
 */
function barTopButton(p: Panel): void {
  const hd = p.root.querySelector<HTMLElement>('.hd');
  const h1 = hd?.querySelector<HTMLElement>('h1');
  if (!hd || !h1) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tn-m-top';
  btn.dataset.act = 'top';
  btn.setAttribute('aria-label', 'Back to top');
  btn.innerHTML = icon('arrow.up.circle', 22);
  hd.append(btn);
  h1.style.pointerEvents = 'auto';
  const place = (): void => {
    const box = hd.getBoundingClientRect();
    const right = Math.max(0, box.right - p.right.getBoundingClientRect().left);
    btn.style.right = `${right}px`;
    // Title insets: clear of the button (44 pt + 4 pt gap), never less than the bar's own 96 pt; same on both sides.
    const inset = Math.max(96, Math.ceil(right + 44 + 4));
    h1.style.left = `${inset}px`;
    h1.style.right = `${inset}px`;
  };
  place();
  const mo = new MutationObserver(place);
  mo.observe(p.right, { childList: true, subtree: true, attributes: true });
  const ro = new ResizeObserver(place);
  ro.observe(hd);
  ro.observe(p.right);
  const unwire = wireBackToTop(p.body, btn, h1);
  p.onClose(() => {
    mo.disconnect();
    ro.disconnect();
    unwire();
  });
}

/** Swipe from the left edge to go back, tracking the finger like the rest of the app (v1 navigator). */
const EDGE_PX = 24;
function edgeSwipeBack(p: Panel): void {
  const root = p.root;
  let x0 = 0;
  let y0 = 0;
  let t0 = 0;
  let dx = 0;
  let state: 'idle' | 'maybe' | 'drag' = 'idle';
  root.addEventListener(
    'touchstart',
    (ev) => {
      const t = ev.touches[0];
      if (ev.touches.length !== 1 || !t || t.clientX > EDGE_PX) return;
      x0 = t.clientX;
      y0 = t.clientY;
      t0 = Date.now();
      dx = 0;
      state = 'maybe';
    },
    { passive: true },
  );
  root.addEventListener(
    'touchmove',
    (ev) => {
      const t = ev.touches[0];
      if (state === 'idle' || !t) return;
      dx = Math.max(0, t.clientX - x0);
      if (state === 'maybe') {
        if (Math.abs(t.clientY - y0) > 12 && Math.abs(t.clientY - y0) > dx) {
          state = 'idle'; // a vertical scroll
          return;
        }
        if (dx < 8) return;
        state = 'drag';
        root.style.transition = 'none';
      }
      ev.preventDefault();
      root.style.transform = `translateX(${dx}px)`;
    },
    { passive: false },
  );
  const end = (cancelled: boolean): void => {
    if (state !== 'drag') {
      state = 'idle';
      return;
    }
    state = 'idle';
    const fast = dx / Math.max(1, Date.now() - t0) > 0.5;
    root.style.transition = '';
    root.style.transform = '';
    if (!cancelled && (dx > root.clientWidth / 3 || (fast && dx > 40))) p.close();
  };
  root.addEventListener('touchend', () => end(false));
  root.addEventListener('touchcancel', () => end(true));
}

// Gallery screens are remembered (device only) so a web view restart by iOS puts you back (recovery.ts).
type SavedGallery =
  | { t: 'source'; sourceId: string }
  | { t: 'group'; sourceId: string; group: GroupCard }
  | { t: 'post'; sourceId: string; post: MediaPost }
  | { t: 'genres' }
  | { t: 'genre'; genre: GenreEntry }
  | { t: 'search'; query: string };
const GALLERY_KEY = 'tachinovel.v2.galleries';
const galleryStack: SavedGallery[] = [];
let restoring = false;
function saveGalleryStack(): void {
  if (restoring) return;
  try {
    if (galleryStack.length) localStorage.setItem(GALLERY_KEY, JSON.stringify({ at: Date.now(), stack: galleryStack }));
    else localStorage.removeItem(GALLERY_KEY);
  } catch {
    // storage unavailable: recovery lands on Browse
  }
}
async function restoreGalleries(): Promise<void> {
  type Saved = { at: number; stack: SavedGallery[] } | null;
  let saved: Saved;
  try {
    saved = JSON.parse(localStorage.getItem(GALLERY_KEY) ?? 'null') as Saved;
  } catch {
    saved = null;
  }
  if (!saved || !Array.isArray(saved.stack) || Date.now() - saved.at > 30 * 60 * 1000) return;
  await refreshMediaSources();
  const find = (id: string): MediaSourceInfo | undefined => sources?.find((x) => x.id === id);
  restoring = true;
  try {
    for (const e of saved.stack) {
      if (e.t === 'genres') openGenres();
      else if (e.t === 'genre') openGenre(e.genre);
      else if (e.t === 'search') openGallerySearch(e.query);
      else {
        const src = find(e.sourceId);
        if (!src) break;
        if (e.t === 'source') openSource(src);
        else if (e.t === 'group') openGroup(src, e.group);
        else openPost(src, e.post, { autoplay: false });
      }
    }
  } finally {
    restoring = false;
    saveGalleryStack();
  }
}

function fadeIn(root: HTMLElement): void {
  watchRelayed(root);
  for (const img of root.querySelectorAll<HTMLImageElement>('img[data-fade]')) {
    img.removeAttribute('data-fade');
    if (img.complete && img.naturalWidth > 0) img.classList.add('is-in');
    else {
      img.addEventListener('load', () => img.classList.add('is-in'), { once: true });
      // data-fallback: a second address to try (a download's saved cover → the post's cover online).
      const onError = (): void => {
        const viaCore = img.dataset.coreFallback;
        if (viaCore && img.dataset.sid) {
          // A tile-sized relay load failed: the core's relay with the source's headers (tileImg).
          img.removeAttribute('data-core-fallback');
          setImage(img, viaCore, img.dataset.sid);
          return;
        }
        const alt = img.dataset.fallback;
        if (alt && img.src !== alt) {
          img.removeAttribute('data-fallback');
          img.addEventListener('error', onError, { once: true });
          img.src = alt;
        } else img.remove();
      };
      img.addEventListener('error', onError, { once: true });
    }
  }
}

/**
 * A grid tile's cover (3:4). On the phone: at tile size through the native relay with the source's headers
 * (src/ui/tile-image.ts: no base64 through the core, first frame of a GIF, kept on disk); if that fails, the
 * plain address (data-fallback) or, for a source whose pictures need headers, the core's relay (data-core-fallback).
 * Elsewhere: img().
 */
function tileImg(url: string | undefined, source: MediaSourceInfo | undefined, relay: string | undefined): string {
  const tile = tileImagesOn() ? tileImageUrl(url, tileBox(2, 4 / 3), source?.imageHeaders, true, tileBackground('tn-m-tile')) : null;
  if (!tile || !url) return img(url, '', relay);
  const back = relay ? ` data-core-fallback="${esc(url)}" data-sid="${esc(relay)}"` : ` data-fallback="${esc(url)}" referrerpolicy="no-referrer"`;
  return `<img src="${esc(tile)}"${back} alt="" loading="lazy" decoding="async" data-fade>`;
}

/** Genre cards (genre-card.ts) under `root` get their pictures as they near the screen. */
export function genreArt(root: ParentNode): void {
  loadGenreArt(root, (host, cover, sid) => {
    host.innerHTML = img(cover, '', relayOf(sources?.find((x) => x.id === sid) ?? ({ id: sid } as MediaSourceInfo)));
    fadeIn(host);
  });
}
export { genreCard, type CardGenre };

function img(url: string | undefined, alt = '', relay?: string): string {
  if (!url) return '';
  // Only site images go through the relay; a downloaded (local) picture loads directly.
  if (relay && /^https:/i.test(url)) return `<img data-relay="${esc(url)}" data-sid="${esc(relay)}" alt="${esc(alt)}" decoding="async" data-fade>`;
  return `<img src="${esc(url)}" alt="${esc(alt)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-fade>`;
}

const EMPTY_ICONS: Record<string, string> = {
  'No Matches': 'line.3.horizontal.decrease.circle',
  'No Results': 'magnifyingglass',
  'Search Everything': 'magnifyingglass',
  'No Genres': 'square.grid.2x2',
  'Nothing Hidden': 'eye.slash',
  'No History': 'clock',
  'No Downloads': 'arrow.down.circle',
  'No Videos': 'play.rectangle',
  'Nothing Saved': 'bookmark',
};
function emptyHtml(title: string, message: string): string {
  return `<div class="tn-m-empty"><span class="tn-m-eic" aria-hidden="true">${icon(EMPTY_ICONS[title] ?? 'photo.on.rectangle', 46)}</span><b>${esc(title)}</b>${esc(message)}</div>`;
}

/** A bot check (Cloudflare and the like) stopped the request: Kasta passes it once in the check screen. */
function isSiteCheck(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'CLOUDFLARE';
}

/** "Verify Site" for a bot-check error (handled by installGalleries' listener, then the box's retry runs). */
function verifyHtml(err: unknown, sourceId: string | undefined): string {
  if (sourceId && needsAccount(err)) return `<button type="button" class="btn" style="width:auto;margin:0" data-signin="${esc(sourceId)}">Sign In</button>`;
  return sourceId && isSiteCheck(err) ? `<button type="button" class="btn" style="width:auto;margin:0" data-verify="${esc(sourceId)}">Verify Site</button>` : '';
}

/** Which video facts a source's posts have shown so far (the filter sheet offers length/quality for them). */
const seenMeta = new Map<string, { length: boolean; height: boolean }>();
function noteMeta(sourceId: string, items: MediaPost[]): void {
  const s = seenMeta.get(sourceId) ?? { length: false, height: false };
  for (const x of items) {
    if (x.durationSec !== undefined) s.length = true;
    if (x.height !== undefined) s.height = true;
  }
  seenMeta.set(sourceId, s);
}
function seenOf(sourceId: string): { length: boolean; height: boolean; taste: boolean } {
  return { ...(seenMeta.get(sourceId) ?? { length: false, height: false }), taste: tasteReady() };
}

/** The Filters button: tint fill and a count when filters are on. */
function filterButton(f: MediaFilters): string {
  const n = activeCount(f);
  return `<button type="button" class="tn-m-fbtn${n ? ' on' : ''}" data-filters aria-label="Filters${n ? `, ${n} on` : ''}">${icon('line.3.horizontal.decrease', 18)}${n ? `<i>${n}</i>` : ''}</button>`;
}

/** "HD · 20–40 min · Newest  Clear" under the search bar while filters are on. */
function filterSummary(f: MediaFilters): string {
  const s = summary(f);
  return s ? `<p class="tn-m-fsum" data-fsum><span>${esc(s)}</span><button type="button" class="link" data-fclear>Clear</button></p>` : '<p class="tn-m-fsum" data-fsum hidden></p>';
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A source that needs the user's own account and has no session (the core's reason needs-account). */
function needsAccount(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { reason?: unknown }).reason === 'needs-account';
}

function errCode(err: unknown): string {
  return typeof err === 'object' && err !== null && typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : '';
}

/** The house wording (feedback.tsx ErrorState): offline / can't connect / verification / generic. */
function errTitle(err: unknown): string {
  if (!navigator.onLine) return 'You’re Offline';
  if (needsAccount(err)) return 'Sign In Needed';
  if (isSiteCheck(err)) return 'Verification Needed';
  if (errCode(err) === 'NETWORK' || errCode(err) === 'TIMEOUT') return 'Can’t Connect';
  return 'Something Went Wrong';
}

/**
 * An error card with Try Again (data-retry) and, for a bot check, Verify Site. Boxes still on screen retry by
 * themselves when the connection comes back (installGalleries' "online" listener).
 */
function errBox(err: unknown, sourceId: string | undefined, compact = false): string {
  const msg = !navigator.onLine ? 'Connect to the internet and try again.' : errText(err);
  if (compact) {
    return `<div data-err class="tn-m-errbox" style="display:flex;align-items:center;gap:8px;margin:0"><p class="note" style="padding-left:0;flex:1"><b>${esc(errTitle(err))}.</b> ${esc(msg)}</p>${verifyHtml(err, sourceId)}<button type="button" class="link" data-retry>Try Again</button></div>`;
  }
  // The same centred layout as the empty states (icon, title, one line, then the action), like the novel screens.
  return `<div data-err class="tn-m-errbox tn-m-empty"><span class="tn-m-eic" aria-hidden="true">${icon(navigator.onLine ? 'exclamationmark.triangle' : 'wifi.slash', 46)}</span><b>${esc(navigator.onLine ? errTitle(err) : "You're Offline")}</b>${esc(msg)}<div class="acts">${verifyHtml(err, sourceId)}<button type="button" class="btn alt" data-retry>Try Again</button></div></div>`;
}

/** One screen per tap: a fast double tap must not stack two copies of a screen (or two playing videos). */
let openLockUntil = 0;
function tapOk(): boolean {
  const now = Date.now();
  if (now < openLockUntil) return false;
  // About one push animation: a double tap (< 300 ms) is caught, a real next tap on the new screen is not.
  openLockUntil = now + 350;
  return true;
}

/** Follows or watch progress changed: open source screens refresh their shelves and resume bars. */
export const MEDIA_STATE_CHANGED = 'tn-media-state-changed';

/** ERO setting: lists and searches with no sort picked show the most popular first (core does the ordering). */
let listOrder: 'popular' | 'match' = 'popular';
function defaultOrderLabel(): string {
  return listOrder === 'popular' ? 'Most Popular' : 'Site Order';
}
export function setListOrder(v: 'popular' | 'match'): void {
  listOrder = v;
}
void callCore<{ searchOrder: 'popular' | 'match' }>('media.prefs')
  .then((pr) => (listOrder = pr.searchOrder))
  .catch(() => undefined);
function stateChanged(): void {
  window.dispatchEvent(new Event(MEDIA_STATE_CHANGED));
}
/** Watch positions are batched in the core: write them now, then the shelves refresh (once, when watching stops). */
function flushProgress(): void {
  void callCore('media.flush')
    .catch(() => undefined)
    .then(() => stateChanged());
}

/** Something was hidden or shown again: open lists reload so they match at once. */
const MEDIA_HIDDEN_CHANGED = 'tn-media-hidden-changed';
/** ERO settings changed here (the hidden list): the Settings card reads its prefs again (not on every state change). */
export const MEDIA_PREFS_CHANGED = 'tn-media-prefs-changed';
function hiddenChanged(): void {
  window.dispatchEvent(new Event(MEDIA_HIDDEN_CHANGED));
  window.dispatchEvent(new Event(MEDIA_PREFS_CHANGED));
}
const CSS_ESC = (v: string): string => window.CSS.escape(v);

function haptic(): void {
  void Haptics.impact({ style: ImpactStyle.Light }).catch(() => undefined);
}

// ---------------------------------------------------------------------------------------------------------------
// Browse › Galleries block

let sources: MediaSourceInfo[] | null = null;
let sourcesFailed = false;
let loadingSources: Promise<void> | null = null;

/** Copies new account bookmarks (e.g. X) into Saved in the background; Saved lists and tile bookmarks redraw. */
function syncAccountSaves(force: boolean): void {
  void callCore<{ added: number }>('media.syncAccountSaves', { force })
    .then((r) => {
      if (!r.added) return;
      for (const w of savedWatchers) w(undefined);
      toast(`${r.added} bookmark${r.added === 1 ? '' : 's'} added to Saved`);
    })
    .catch(() => undefined);
}

export function refreshMediaSources(): Promise<void> {
  loadingSources ??= callCore<MediaSourceInfo[]>('media.sources')
    .then((list) => withPackedIcons(Array.isArray(list) ? list : [], 'media.icons', callCore))
    .then((list) => {
      sources = list;
      sourcesFailed = false;
      if (sources.some((x) => x.accountSave)) syncAccountSaves(false);
    })
    .catch(() => {
      // Keep what was listed; with nothing yet, Browse shows a retry row, not an empty "Add" list.
      sourcesFailed = sources === null;
      sources = sources ?? [];
    })
    .then(() => {
      window.dispatchEvent(new Event(MEDIA_SOURCES_CHANGED));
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
/** The ERO tab's home: shortcuts and the gallery sources, drawn into `list` (cheap when nothing changed). */
export function renderGalleries(list: HTMLElement): void {
  let block = list.querySelector<HTMLElement>(':scope > [data-testid="galleries"]');
  ensureStyle();
  if (!block) {
    block = document.createElement('div');
    block.dataset.testid = 'galleries';
    list.prepend(block);
  }
  if (sources === null) {
    // Reserve the block's space while the list loads (no jump when it arrives).
    if (block.dataset.key !== 'loading') {
      block.dataset.key = 'loading';
      block.innerHTML = `<h3 class="list-header">Sources</h3><div class="src-row"><span class="src-main tap-row" aria-hidden="true"><span class="tn-m-srcicon skel"></span><span class="src-text"><span class="skel" style="display:block;width:50%;height:14px;border-radius:4px"></span></span></span></div>`;
    }
    void refreshMediaSources();
    return;
  }
  // A source self-healing found broken (src/ui/heal) is left out until it answers again (Settings › Fixed for You).
  const broken = healHidden.peek().ero;
  const key = sourcesFailed ? 'failed' : JSON.stringify([sources.map((s) => [s.id, s.name, s.icon, s.kinds]), broken]);
  if (block.dataset.key === key) return;
  block.dataset.key = key;
  if (sourcesFailed) {
    block.innerHTML = `<h3 class="list-header">Sources</h3><div class="src-row"><button type="button" class="src-main tap tap-row" data-media-reload><span class="tn-m-srcicon" aria-hidden="true">${icon('arrow.clockwise', 20)}</span><span class="src-text"><span class="src-name ellipsis">Couldn’t Load Gallery Sources</span><span class="src-sub ellipsis">Tap to try again</span></span></button></div>`;
  }
  const rows = sources
    .filter((s) => !broken.includes(s.id))
    .map(
      (s) =>
        `<div class="src-row"><button type="button" class="src-main tap tap-row" data-media-src="${esc(s.id)}" data-testid="gallery-${esc(s.id)}">${sourceIcon(s)}<span class="src-text"><span class="src-name ellipsis">${esc(s.name)}</span><span class="src-sub ellipsis">Photos &amp; videos</span></span></button></div>`,
    )
    .join('');
  // Shortcuts as Browse's discover tiles (same look as the novel side).
  const tile = (attr: string, testId: string, ic: string, title: string, sub: string): string =>
    `<button type="button" class="discover-tile tap tap-scale" ${attr} data-testid="${testId}"><span class="discover-icon">${icon(ic, 19)}</span><span class="discover-text"><span class="discover-title">${title}</span><span class="discover-sub">${sub}</span></span></button>`;
  const tiles = [
    ...(sources.length > 1 ? [tile('data-media-search', 'gallery-search', 'magnifyingglass', 'Search All', 'Every source')] : []),
    ...(sources.length ? [tile('data-media-watch', 'gallery-watch', 'play.rectangle.fill', 'Watch', 'All videos')] : []),
    ...(sources.length ? [tile('data-media-cos', 'gallery-cos', 'sparkles.tv.fill', 'Cosplay', 'Cos videos, every site')] : []),
    ...(sources.some((s) => s.kinds?.includes('genre')) ? [tile('data-media-genres', 'gallery-genres', 'square.grid.2x2.fill', 'Genres', 'Browse by genre')] : []),
  ];
  const shortcuts = tiles.length ? `<div class="discover-grid is-${tiles.length}">${tiles.join('')}</div>` : '';
  const add = `<div class="src-row"><button type="button" class="src-main tap tap-row" data-media-add data-testid="gallery-add"><span class="tn-m-srcicon" aria-hidden="true">${icon('plus', 20)}</span><span class="src-text"><span class="src-name ellipsis">${sources.length ? 'Add Gallery Source' : 'Add a Gallery Source'}</span><span class="src-sub ellipsis">A photo &amp; video source file from Files</span></span></button></div>`;
  const libRow = (attr: string, testId: string, ic: string, name: string, sub: string, subAttr = ''): string =>
    `<div class="src-row"><button type="button" class="src-main tap tap-row" ${attr} data-testid="${testId}"><span class="tn-m-srcicon" aria-hidden="true">${icon(ic, 20)}</span><span class="src-text"><span class="src-name ellipsis">${name}</span><span class="src-sub ellipsis" ${subAttr}>${sub}</span></span></button></div>`;
  const savedRow = sources.length
    ? `<h3 class="list-header">Library</h3>${libRow('data-media-saved', 'gallery-saved', 'bookmark.fill', 'Saved', 'Your bookmarks from every source', 'data-saved-count')}${libRow('data-media-history', 'gallery-history', 'clock.fill', 'History', 'Everything you opened, every source')}${libRow('data-media-downloads', 'gallery-downloads', 'arrow.down.circle.fill', 'Downloads', 'Kept in this app only, offline')}`
    : '';
  if (!sourcesFailed) block.innerHTML = `${shortcuts}${savedRow}<h3 class="list-header">Sources</h3>${rows}${add}`;
  if (savedRow) countSaved(block);
  fadeIn(block);
  if (!block.dataset.wired) {
    block.dataset.wired = '1';
    block.addEventListener('click', (ev) => {
      const t = ev.target as Element;
      if (t.closest('[data-media-reload]')) {
        sources = null;
        sourcesFailed = false;
        void refreshMediaSources();
        return;
      }
      const src = t.closest<HTMLElement>('[data-media-src]');
      if (src) {
        const s = sources?.find((x) => x.id === src.dataset.mediaSrc);
        if (s && tapOk()) openSource(s);
        return;
      }
      if (t.closest('[data-media-genres]')) {
        if (tapOk()) openGenres();
        return;
      }
      if (t.closest('[data-media-history]')) {
        if (tapOk()) openHistory();
        return;
      }
      if (t.closest('[data-media-downloads]')) {
        if (tapOk()) openDownloads();
        return;
      }
      if (t.closest('[data-media-saved]')) {
        if (tapOk()) openSaved();
        return;
      }
      if (t.closest('[data-media-watch]')) {
        if (tapOk()) openWatchAll(sources ?? []);
        return;
      }
      if (t.closest('[data-media-cos]')) {
        if (tapOk()) openCosFeed(sources ?? []);
        return;
      }
      if (t.closest('[data-media-search]')) {
        if (tapOk()) openGallerySearch();
        return;
      }
      if (t.closest('[data-media-add]')) void addSource();
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Grids, paging and hold-to-preview

/** Where a tapped video's swipe feed continues: the list's own loader and its next page. */
interface FeedContext {
  title: string;
  load: FeedLoader;
  nextPage: number;
  hasNext: boolean;
  /** The Videos / Photos / Both chip the list shows: under Videos every post with a video plays in the feed. */
  chip?: PostFilter;
  /** The grid's pager: pages the feed loads join the grid, and on close the grid lands on the last reel. */
  pager?: PagerHandle<MediaPost> | null;
}
/** What a feed opened from a list reports back to it: every page it loads, and the reel it was closed on. */
interface FeedReturn {
  onPage?: (page: number, res: MediaPage<MediaPost>) => void;
  onLand?: (x: FeedPost) => void;
}

/**
 * Whether a tapped post plays in the swipe feed (else its page opens). Under the Videos chip every post with a video
 * does, photos or not (owner's rule); elsewhere a post with videos AND photos opens its page (pick what to view).
 */
function playsInFeed(p: Pick<MediaPost, 'hasVideo' | 'photoCount'>, chip: PostFilter | undefined): boolean {
  return p.hasVideo && (chip === 'video' || !isBoth(p));
}

interface PostGridCtx {
  source: MediaSourceInfo;
  posts: Map<string, MediaPost>;
  /** A tapped video opens the full-screen swipe feed of its list (null for a tile that isn't in one: shelves). */
  feed?: (tile: HTMLElement) => FeedContext | null;
  /** Resume fractions by post id (Continue Watching bars). */
  resume?: Map<string, number>;
}

/** A length a site states as 0 (or less) means it doesn't know it: never shown as "0:00". */
function lengthOf(p: Pick<MediaPost, 'durationSec'>): number | undefined {
  return p.durationSec !== undefined && p.durationSec > 0 ? p.durationSec : undefined;
}

function postTile(p: MediaPost, resume?: number, source?: MediaSourceInfo): string {
  const relay = source ? relayOf(source) : undefined;
  let save = '';
  if (source) {
    const key = `${source.id}|${p.id}`;
    tilePosts.delete(key); // re-set = newest (the cap drops the oldest drawn tiles first)
    tilePosts.set(key, p);
    tileSources.set(source.id, source);
    if (tilePosts.size > TILE_POSTS_MAX) tilePosts.delete(tilePosts.keys().next().value as string);
    const on = savedTiles.has(key);
    save = `<span class="tn-m-tsave${on ? ' on' : ''}" role="button" tabindex="0" data-tsave="${esc(key)}" aria-label="${on ? 'Remove from Saved' : 'Save'}" aria-pressed="${on}">${icon(on ? 'bookmark.fill' : 'bookmark', 17)}</span>`;
    if (source.accountSave) save = accountHtml(noteAccount(source, p), 17, 'tn-m-tsave tn-m-xsave') + save;
    save += tileDlHtml(key);
  }
  const len = lengthOf(p);
  // A video the list shows no length for: the tile asks the core for it once it comes on screen (lengthWatch).
  const needLen = source && p.hasVideo && len === undefined && !noLengths.has(source.id) ? ` data-lsid="${esc(source.id)}"` : '';
  const needHeight = source && p.hasVideo && p.height === undefined && !noHeights.has(source.id) ? ` data-hsid="${esc(source.id)}"` : '';
  const q = qualityBadge(p.height, p.soft);
  // Videos: the length (and quality) pill says "video" already; the play pill shows only when neither is known.
  const meta = q || len !== undefined ? `<span class="tn-m-meta">${q ? `<b>${q}</b>` : ''}${len !== undefined ? `<span>${formatDuration(len)}</span>` : ''}</span>` : '';
  // Photos (or a post with videos and photos): the photo pill with the count; a count beside a play icon read as "5 videos".
  const badge = isBoth(p)
    ? `<span class="tn-m-badge">${icon('play.fill', 10)}<span class="tn-m-bsep"></span>${icon('photo.on.rectangle', 12)} ${p.photoCount}</span>`
    : p.photoCount || !p.hasVideo
    ? `<span class="tn-m-badge">${icon('photo.on.rectangle', 12)}${p.photoCount ? ` ${p.photoCount}` : ''}</span>`
    : meta
      ? ''
      : `<span class="tn-m-badge">${icon('play.fill', 11)}</span>`;
  const spoken = `${len !== undefined ? `, ${Math.max(1, Math.round(len / 60))} minutes` : ''}${q ? `, ${q}` : ''}`;
  return `<button type="button" class="tn-m-tile" data-post="${esc(p.id)}"${needLen}${needHeight} aria-label="${esc(p.title)}${p.hasVideo ? ', video' : ''}${spoken}">${tileImg(p.cover, source, relay)}${badge}${meta}<span class="tn-m-cap">${esc(p.title)}</span>${save}${resume ? `<span class="tn-m-resume" style="width:${Math.round(Math.min(1, resume) * 100)}%"></span>` : ''}</button>`;
}

function groupCard(g: GroupCard, relay?: string): string {
  return `<button type="button" class="tn-m-gcard" data-k="${esc(g.kind)}" data-group="${esc(g.kind)}|${esc(g.id)}" aria-label="${esc(g.name)}"><span class="tn-m-av">${img(g.cover, '', relay)}</span><span class="tn-m-gname">${esc(g.name)}</span>${g.count !== undefined ? `<span class="tn-m-gcount">${g.count} ${g.count === 1 ? 'post' : 'posts'}</span>` : ''}</button>`;
}

/** Tiles added to a grid per insert (a 3,000-post page is drawn a chunk at a time as you scroll). */
const PAGE_CHUNK = 120;
/** Past this many tiles in a grid, rows far above the screen are taken out (a spacer keeps their height). */
const GRID_MAX = 600;
/** Pages that add nothing (filters emptied them, or the site repeats itself) are scanned by themselves up to here. */
const SCAN_PAGES = 8;
const SCAN_MS = 10_000;
/** A list never asks past this page (a site whose "next page" never ends). */
const MAX_PAGES = 500;

interface PagerOpts<T> {
  /** An item's identity: items a list already showed are skipped (a site repeating pages), so no duplicate tiles. */
  keyOf?: (x: T) => string;
  /** Runs after tiles are added (e.g. Downloads decorates them). */
  after?: (grid: HTMLElement) => void;
  /** Page 1's request starts at once but its tiles wait for this (shelves drawn first, so the grid never jumps). */
  gate?: Promise<unknown>;
  /** A list already in memory (Saved, Downloads): no look-ahead request. */
  local?: boolean;
  /** The core's name for this list: its post-page lookups are cancelled when the pager stops. */
  lane?: string;
  /**
   * A page's `pending` items (their check, e.g. photos for Both or a length filter, ran out of time): this finds the
   * ones that pass; they are added after the page (or, on a page that showed nothing, waited for).
   */
  pending?: (items: T[]) => Promise<T[]>;
  /** The loader's progress line under the skeleton/grid ("Sorting across 12 pages…"): the pager wires `set`. */
  progress?: { set?: (text: string) => void };
  /** Called when the pager stops (a deep list stops polling). */
  onStop?: () => void;
  /** The line under a list that reached its end ("That's everything on this site for this filter"). */
  endLine?: () => string | null;
  /** Ask for the next page as soon as page 1 is drawn (a deep list: the core reads ahead of what is asked). */
  eager?: boolean;
}
/** media.list (core): one filtered and/or sorted list over many site pages, read by offset in one stable order. */
interface DeepPage {
  items: MediaPost[];
  total: number;
  /** This window is ready (or the reading stopped). */
  done: boolean;
  /** Every page of the site was read. */
  exhaustive: boolean;
  /** An app sort is idle past its background cap (asking further offsets reads on; an older core needs media.more). */
  more: boolean;
  scanned: { pages: number; posts: number };
  /** 'app': the core sorts the gathered posts; 'site': the site's order. */
  order: 'site' | 'app';
  failed: string[];
  /** Pages are being read right now (absent on an older core). */
  reading?: boolean;
  /** Requests in flight, and until when the site's requests wait after a 429/503 (ms since epoch). */
  rate?: { inFlight: number; backoffUntil?: number };
  /** Reading stopped: the list's end, the site repeating itself, an error, or paused by media.cancel. */
  ended?: { reason: 'end' | 'repeat' | 'cancel' | 'error' };
}
interface DeepArgs {
  list: 'latest' | 'search' | 'group' | 'feed';
  sourceId: string;
  query?: string;
  feedId?: string;
  group?: MediaGroupRef;
  filter?: PostFilter;
  filters: MediaFilters;
  lane: string;
}
/** Tiles per offset page of a deep list. */
const DEEP_PAGE = 48;
/** A list shows its first matches once this many are in (it keeps reading as you scroll). */
const DEEP_FIRST = 24;
/** How long one media.list call may wait for the core's reading (the progress line updates in between). */
const DEEP_WAIT_MS = 400;
/** Set once the core answers that it has no media.list (an older core): lists page the old way. */
let deepMissing = false;
/** Whether a list needs the core's deep list: an app-side filter (type chip, length, quality, date) or a sort. */
function wantsDeep(kind: PostFilter, f: MediaFilters): boolean {
  return kind !== 'all' || activeCount(f) > 0;
}
/** A deep list for one screen: the pager's loader and options (the feed opened from it reads the same offsets). */
interface Deep {
  load: FeedLoader;
  opts: PagerOpts<MediaPost>;
  /** Follows the quiet "Finding more…" line (the feed's end card); returns the unsubscribe. */
  watch: (fn: (text: string) => void) => () => void;
}
/** Seconds the core waits before asking a rate-limiting site again (0: no rate limit now). */
function rateWaitOf(r: DeepPage): number {
  const until = r.rate?.backoffUntil;
  const ms = typeof until === 'number' ? until - Date.now() : 0;
  return ms > 0 ? Math.max(1, Math.ceil(ms / 1000)) : 0;
}
/** How the list ended: 'end' (read to the end), 'fail', or null (still going). */
function endOf(r: DeepPage): 'end' | 'fail' | null {
  const why = r.ended?.reason;
  if (why === 'end' || why === 'repeat') return 'end';
  if (why === 'error') return 'fail';
  // 'cancel' (paused when the screen was left): the next ask resumes it.
  if (why || r.reading) return null;
  // An older core (no `reading`/`ended`): the whole list was read.
  if (r.reading === undefined && r.exhaustive && r.done) return r.failed.length && !r.total ? 'fail' : 'end';
  return null;
}
/** What the list is finding, for the quiet line: "20–40 min videos", "videos", "posts". */
function deepNoun(args: DeepArgs): string {
  const kind = args.filters.type ?? args.filter ?? 'all';
  const what = kind === 'video' ? 'videos' : kind === 'photo' ? 'photo posts' : kind === 'both' ? 'posts with videos and photos' : 'posts';
  const len = lengthLabel(args.filters);
  const q = args.filters.minHeight !== undefined ? QUALITIES.find(([, h]) => h === args.filters.minHeight)?.[0] : undefined;
  return [q, len, what].filter(Boolean).join(' ');
}
const sleep = (ms: number): Promise<void> => new Promise((res) => setTimeout(res, ms));
/** A deep list's quiet-line follower, by its loader (the feed opened from the list shows the line on its end card). */
const deepWatch = new WeakMap<FeedLoader, Deep['watch']>();
/**
 * A pager loader over media.list. Scrolling never needs a tap: the next offset is asked for well ahead, and while
 * the core reads, the end of the list shows skeleton tiles and a quiet line ("Finding more 20–40 min videos… 140
 * checked", or the rate-limit wait). A filter shows its first matches as soon as a screenful is in. An older core
 * that stops at a reading budget is asked to read on by itself (media.more). The list ends with a plain line once
 * the site is read to its end; only a hard failure gets a Retry. Falls back to `fallback` on a core without media.list.
 * `patience`: how many times page 1 may ask an older core to read on before it shows what it has (Search All rows).
 */
function deepList(args: DeepArgs, fallback: FeedLoader, alive: () => boolean = () => true, patience = Infinity): Deep {
  let stopped = false;
  let ended = false;
  const gone = (): boolean => stopped || !alive();
  const progress: { set?: (text: string) => void } = {};
  const watchers = new Set<(text: string) => void>();
  const say = (t: string): void => {
    progress.set?.(t);
    for (const w of watchers) w(t);
  };
  const noun = deepNoun(args);
  /** Offset of each page (pages may be shorter than DEEP_PAGE while a filter is still reading). */
  const offsets = new Map<number, number>([[1, 0]]);
  const load: FeedLoader = async (page) => {
    if (deepMissing) return fallback(page);
    const offset = offsets.get(page) ?? (page - 1) * DEEP_PAGE;
    let nudges = 0;
    for (;;) {
      const t0 = Date.now();
      let r: DeepPage;
      try {
        r = await callCore<DeepPage>('media.list', { ...args, offset, limit: DEEP_PAGE, waitMs: DEEP_WAIT_MS });
      } catch (err) {
        if (errCode(err) === 'UNKNOWN_METHOD') {
          deepMissing = true;
          return fallback(page);
        }
        throw err;
      }
      if (gone()) return { items: [], hasNext: false };
      const n = r.items.length;
      const end = endOf(r);
      if (end === 'fail' && !n) throw new Error(r.failed.length ? 'The site stopped answering' : 'Couldn’t load more');
      // A failed list still shows what it found; the ask after that throws (Retry).
      const last = end === 'end' && offset + n >= r.total;
      if (n >= DEEP_FIRST || (n > 0 && (r.done || end !== null))) {
        say('');
        offsets.set(page + 1, offset + n);
        if (last) ended = true;
        return { items: r.items, hasNext: !last };
      }
      if (last) {
        say('');
        ended = true;
        return { items: [], hasNext: false };
      }
      // An older core stopped at its budget: it is asked to read on (no tap), within `patience` on page 1.
      if (r.done && r.more && !r.reading) {
        if (page === 1 && nudges >= patience) return { items: r.items, hasNext: false };
        nudges++;
        await callCore('media.more', { lane: args.lane, limit: 1, waitMs: 0 }).catch(() => undefined);
      }
      const wait = rateWaitOf(r);
      const seen = r.scanned.posts.toLocaleString();
      say(wait ? `Site is rate limiting, continuing in ${wait}s` : r.order === 'app' && !offset ? `Sorting ${noun}… ${seen} checked` : `Finding more ${noun}… ${seen} checked`);
      // The core answered at once (nothing to wait on): don't spin.
      const took = Date.now() - t0;
      if (took < 200) await sleep(wait ? Math.min(1000, wait * 1000) : 250 - took);
      if (gone()) return { items: [], hasNext: false };
    }
  };
  const filtered = activeCount({ ...args.filters, sort: undefined }) > 0 || (args.filter ?? 'all') !== 'all';
  const watch: Deep['watch'] = (fn) => {
    watchers.add(fn);
    return () => watchers.delete(fn);
  };
  deepWatch.set(load, watch);
  return {
    load,
    watch,
    opts: {
      lane: args.lane,
      progress,
      eager: true,
      onStop: () => (stopped = true),
      endLine: () => (ended ? (filtered ? 'That’s everything on this site for this filter' : 'That’s everything on this site') : null),
    },
  };
}

function pendingOpt(sourceId: string, kind: PostFilter, f: MediaFilters): { pending?: (items: MediaPost[]) => Promise<MediaPost[]> } {
  const r = pendingPosts(sourceId, kind, f);
  return r ? { pending: r } : {};
}
/** Splits `list` into calls of at most `n` (the core answers 12 lookups a call). */
async function inBatches<T, R>(list: T[], n: number, run: (part: T[]) => Promise<R[]>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < list.length; i += n) out.push(...(await run(list.slice(i, i + n))));
  return out;
}
/**
 * Fills in a post list page's `pending` posts: "Both" asks their photo counts, a length filter their lengths;
 * those that pass are returned (with the length learned).
 */
function pendingPosts(sourceId: string, kind: PostFilter, f: MediaFilters): ((items: MediaPost[]) => Promise<MediaPost[]>) | undefined {
  const minS = f.minMinutes !== undefined ? f.minMinutes * 60 : undefined;
  // Same bound as the core: "5–20 min" keeps 20:59.
  const maxS = f.maxMinutes !== undefined ? f.maxMinutes * 60 + 59 : undefined;
  const byLength = minS !== undefined || maxS !== undefined;
  if (kind !== 'both' && !byLength) return undefined;
  return async (items) => {
    let keep = items;
    if (kind === 'both') {
      keep = await inBatches(keep, 12, async (part) => {
        const counts = await callCore<Record<string, number>>('media.photoCounts', { sourceId, ids: part.map((x) => x.id) }).catch((): Record<string, number> => ({}));
        return part.filter((x) => (counts[x.id] ?? 0) > 0).map((x) => ({ ...x, photoCount: counts[x.id] }));
      });
    }
    if (byLength) {
      keep = await inBatches(keep, 12, async (part) => {
        const lens = await callCore<Record<string, number>>('media.lengths', { sourceId, ids: part.map((x) => x.id) }).catch((): Record<string, number> => ({}));
        return part
          .filter((x) => {
            const d = lens[x.id];
            return d !== undefined && (minS === undefined || d >= minS) && (maxS === undefined || d <= maxS);
          })
          .map((x) => ({ ...x, durationSec: lens[x.id] }));
      });
    }
    return keep;
  };
}

/** A running pager: stop it, read where it is, and share its list with a feed opened from it. */
interface PagerHandle<T> {
  stop: () => void;
  state: () => { page: number; done: boolean };
  /** A page the feed loaded (same loader, same list): the grid uses it instead of asking again. */
  adopt: (page: number, res: MediaPage<T>) => void;
  /**
   * The feed closed on this tile: drawn rows (and rows the feed already loaded, or put back from above) up to it,
   * then it is centred with a short ring. False if it isn't in the list.
   */
  land: (match: (el: HTMLElement) => boolean) => Promise<boolean>;
}

/** Scrolls a tile into the middle of its screen (a carousel row sideways first) and rings it for a moment. */
function revealTile(el: HTMLElement, scroller: HTMLElement): void {
  for (let h = el.parentElement; h && h !== scroller; h = h.parentElement) {
    if (h.scrollWidth > h.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(h).overflowX)) {
      const r = el.getBoundingClientRect();
      const hr = h.getBoundingClientRect();
      h.scrollLeft += r.left - hr.left - (h.clientWidth - r.width) / 2;
      break;
    }
  }
  const r = el.getBoundingClientRect();
  const sr = scroller.getBoundingClientRect();
  scroller.scrollTop += r.top - sr.top - (scroller.clientHeight - r.height) / 2;
  el.classList.remove('tn-m-pulse');
  void el.offsetWidth;
  el.classList.add('tn-m-pulse');
  window.setTimeout(() => el.classList.remove('tn-m-pulse'), 700);
}

/** Infinite paging into `grid`: loads page 1 now and the next page when the sentinel nears the screen. */
function pager<T>(
  scroller: HTMLElement,
  host: HTMLElement,
  load: (page: number) => Promise<MediaPage<T>>,
  render: (items: T[]) => string,
  empty: () => string,
  gridClass = 'tn-m-grid',
  sourceId?: string,
  opts: PagerOpts<T> = {},
): PagerHandle<T> {
  let page = 1;
  let busy = false;
  let done = false;
  let stopped = false;
  let first = true;
  let failed = false;
  let gen = 0;
  /** Pages in a row that added nothing, and since when (a long run of them ends the list quietly). */
  let scanPages = 0;
  let scanStart = 0;
  /** Items of a big page not drawn yet (drawn PAGE_CHUNK at a time). */
  let queue: T[] = [];
  /** The next page, asked for as soon as the current one is drawn (no wait at the bottom of a fast scroll). */
  let ahead: { page: number; res: Promise<MediaPage<T>> } | null = null;
  const seen = new Set<string>();
  /** Pages the feed opened from this grid loaded first (by page number), used instead of asking again. */
  const adopted = new Map<number, MediaPage<T>>();
  const unseen = (list: T[]): T[] => {
    const keyOf = opts.keyOf;
    return keyOf
      ? list.filter((x) => {
          const k = keyOf(x);
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        })
      : list;
  };
  let grid: HTMLElement;
  let more: HTMLElement;
  // Rows taken out far above the screen: a spacer of their height, and the rows themselves (put back on the way up).
  let spacer: HTMLElement | null = null;
  let spacerH = 0;
  let cols = 0;
  const dropped: Element[][] = [];
  const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && void next(), { root: scroller, rootMargin: '0px 0px 2600px 0px' });
  const topIO = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && restoreTop(), { root: scroller, rootMargin: '1500px 0px 0px 0px' });
  const start = (): void => {
    gen++;
    page = 1;
    done = false;
    failed = false;
    first = true;
    scanPages = 0;
    queue = [];
    ahead = null;
    seen.clear();
    adopted.clear();
    spacer = null;
    spacerH = 0;
    cols = 0;
    dropped.length = 0;
    host.innerHTML = `<div class="${gridClass}" aria-busy="true">${Array.from({ length: 6 }, () => '<span class="tn-m-tile skel"></span>').join('')}</div><div class="tn-m-more"></div>`;
    grid = host.firstElementChild as HTMLElement;
    more = host.lastElementChild as HTMLElement;
    io.disconnect();
    topIO.disconnect();
    io.observe(more);
    if (opts.progress)
      opts.progress.set = (t: string): void => {
        if (stopped || failed) return;
        // Past the first page the end of the list shows skeleton tiles above the line (seen only when scrolled there).
        if (!t || first) more.textContent = t;
        else more.innerHTML = `<div class="tn-m-mwait"><div class="tn-m-skrow${gridClass.includes('g3') ? ' g3' : ''}">${'<span class="tn-m-tile skel"></span>'.repeat(gridClass.includes('g3') ? 3 : 2)}</div><span data-mline>${esc(t)}</span></div>`;
      };
    void next();
  };
  const fetchPage = (n: number): Promise<MediaPage<T>> => {
    const ad = adopted.get(n);
    for (const k of [...adopted.keys()]) if (k <= n) adopted.delete(k);
    if (ad) {
      if (ahead?.page === n) ahead = null;
      return Promise.resolve(ad);
    }
    const a = ahead;
    ahead = null;
    return a && a.page === n ? a.res : load(n);
  };
  const lookAhead = (): void => {
    if (opts.local || done || stopped || ahead || page > MAX_PAGES) return;
    const res = load(page);
    res.catch(() => undefined); // reported when it's used
    ahead = { page, res };
  };
  /** Takes rows far above the screen out once the grid is big (a 3,000-tile list stays a few hundred tiles). */
  const trim = (): void => {
    const count = grid.childElementCount - (spacer ? 1 : 0);
    if (count <= GRID_MAX) return;
    if (!cols) cols = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length);
    const limit = scroller.getBoundingClientRect().top - scroller.clientHeight * 2;
    const tiles = [...grid.children].filter((el) => el !== spacer);
    let n = 0;
    while (n < count - GRID_MAX / 2 && (tiles[n] as HTMLElement).getBoundingClientRect().bottom < limit) n++;
    n -= n % cols;
    if (n < cols * 10) return;
    const kept = tiles[n] as HTMLElement;
    const before = kept.getBoundingClientRect().top;
    if (!spacer) {
      spacer = document.createElement('div');
      spacer.className = 'tn-m-gspace';
      spacer.setAttribute('aria-hidden', 'true');
      grid.prepend(spacer);
    }
    const chunk = tiles.slice(0, n);
    for (const el of chunk) el.remove();
    dropped.push(chunk);
    spacerH += before - kept.getBoundingClientRect().top;
    spacer.style.height = `${Math.max(0, spacerH)}px`;
    topIO.unobserve(spacer);
    topIO.observe(spacer);
  };
  /** Scrolled back up to the spacer: the last rows taken out come back, with nothing on screen moving. */
  const restoreTop = (): void => {
    const sp = spacer;
    const chunk = dropped.pop();
    if (!sp || !chunk) return;
    const kept = sp.nextElementSibling as HTMLElement | null;
    const before = kept?.getBoundingClientRect().top ?? 0;
    sp.after(...chunk);
    if (kept) spacerH -= kept.getBoundingClientRect().top - before;
    if (!dropped.length) {
      // Everything is back: the spacer (and its row gap) goes, and the scroll offset makes up the difference.
      const ref = chunk[0] as HTMLElement | undefined;
      const b = ref?.getBoundingClientRect().top ?? 0;
      sp.remove();
      spacer = null;
      spacerH = 0;
      topIO.disconnect();
      if (ref) scroller.scrollTop += ref.getBoundingClientRect().top - b;
      return;
    }
    sp.style.height = `${Math.max(0, spacerH)}px`;
    topIO.unobserve(sp);
    topIO.observe(sp);
  };
  const append = (items: T[]): void => {
    if (first) {
      grid.innerHTML = '';
      grid.removeAttribute('aria-busy');
      first = false;
    }
    grid.insertAdjacentHTML('beforeend', render(items));
    fadeIn(grid);
    opts.after?.(grid);
    trim();
  };
  /** The list reached its end: a plain line under it (deep lists), else nothing. */
  const showEnd = (): void => {
    const line = opts.endLine?.();
    more.innerHTML = line ? `<span class="tn-m-endl" data-endline>${esc(line)}</span>` : '';
  };
  /** Short pages: the observer only reports a change, so a sentinel still inside its margin is observed afresh. */
  const recheck = (): void => {
    if (stopped || failed || (done && !queue.length)) return;
    io.unobserve(more);
    io.observe(more);
  };
  const next = async (): Promise<void> => {
    if (busy || stopped || failed) return;
    if (queue.length) {
      append(queue.splice(0, PAGE_CHUNK));
      if (!queue.length && !done) lookAhead();
      if (!queue.length && done) showEnd();
      recheck();
      return;
    }
    if (done) return;
    if (page > MAX_PAGES) {
      done = true;
      more.textContent = '';
      return;
    }
    busy = true;
    const mine = gen;
    let again = false;
    if (scanPages) more.textContent = 'Searching more pages…';
    else if (!first) more.textContent = 'Loading…';
    try {
      const res = await (first && opts.gate ? Promise.all([fetchPage(page), opts.gate.catch(() => undefined)]).then(([r]) => r) : fetchPage(page));
      if (stopped || mine !== gen) return;
      page++;
      let fresh = unseen(res.items);
      const pend = opts.pending && (res as { pending?: T[] }).pending;
      if (pend?.length && opts.pending) {
        const resolve = opts.pending;
        if (!fresh.length) {
          // Nothing shown from this page yet: its pending posts are the page.
          more.textContent = 'Checking posts…';
          fresh = unseen(await resolve(pend).catch(() => []));
          if (stopped || mine !== gen) return;
        } else {
          // The page shows now; the pending posts that pass follow it.
          void resolve(pend)
            .then((ok) => {
              if (stopped || mine !== gen) return;
              const add = unseen(ok);
              if (add.length) append(add);
            })
            .catch(() => undefined);
        }
      }
      if (fresh.length === 0) {
        if (res.hasNext && page <= MAX_PAGES) {
          // Nothing new on this page (a filter the site can't apply, or a repeat): look on by itself for a while,
          // skeleton tiles staying up, then wait for a tap.
          if (!scanPages) scanStart = Date.now();
          scanPages++;
          if (scanPages < SCAN_PAGES && Date.now() - scanStart < SCAN_MS) {
            more.textContent = 'Searching more pages…';
            again = true;
            return;
          }
          // A site repeating its pages (or nothing new for a long run): the list ends quietly, no button.
          done = true;
          if (first) host.innerHTML = empty();
          else more.innerHTML = `<span class="tn-m-endl" data-endline>No new posts in the last ${scanPages} pages</span>`;
          return;
        }
        if (first) host.innerHTML = empty();
        else showEnd();
        done = true;
        return;
      }
      scanPages = 0;
      done = !res.hasNext;
      queue = fresh.slice(PAGE_CHUNK);
      append(fresh.slice(0, PAGE_CHUNK));
      if (done && !queue.length) showEnd();
      else more.textContent = '';
      // From the second page on the user is scrolling (a deep list: from the first): the page after is asked for now.
      if ((page > 2 || opts.eager) && !queue.length) lookAhead();
    } catch (err) {
      if (stopped || mine !== gen) return;
      if (first) {
        host.innerHTML = errBox(err, sourceId);
        host.querySelector('[data-retry]')?.addEventListener('click', start);
        done = true;
        return;
      }
      // Wait for a tap: no automatic retries against a failing site.
      failed = true;
      more.innerHTML = `<span data-err style="display:flex;align-items:center;gap:8px">${navigator.onLine ? '' : '<span>You’re offline.</span>'}${verifyHtml(err, sourceId)}<button type="button" class="link" data-retry>Couldn’t load more. Try Again</button></span>`;
      more.querySelector('[data-retry]')?.addEventListener('click', () => {
        failed = false;
        void next();
      });
    } finally {
      busy = false;
      if (again) window.setTimeout(() => void next(), 0);
    }
    recheck();
  };
  start();
  const stop = (): void => {
    stopped = true;
    ahead = null;
    io.disconnect();
    topIO.disconnect();
    if (opts.lane) void callCore('media.cancel', { lane: opts.lane }).catch(() => undefined);
    opts.onStop?.();
  };
  const adopt = (n: number, res: MediaPage<T>): void => {
    // A page with posts still to check (Both, a length filter) is left to the grid's own pass.
    if (stopped || failed || n < page || (res as { pending?: T[] }).pending?.length) return;
    adopted.set(n, res);
  };
  /** The next page, from what the feed loaded, into the draw queue (in order; false if the feed didn't load it). */
  const takeAdopted = (): boolean => {
    const res = adopted.get(page);
    if (!res || busy) return false;
    adopted.delete(page);
    if (ahead?.page === page) ahead = null;
    page++;
    queue.push(...unseen(res.items));
    done = !res.hasNext;
    return true;
  };
  const land = async (match: (el: HTMLElement) => boolean): Promise<boolean> => {
    const tileOf = (): HTMLElement | null => {
      if (!grid) return null;
      for (const el of grid.children) if (el !== spacer && match(el as HTMLElement)) return el as HTMLElement;
      return null;
    };
    let el = tileOf();
    // Taken out far above: those rows come back first (nothing on screen moves while they do).
    if (!el && dropped.some((ch) => ch.some((e) => match(e as HTMLElement)))) {
      while (!el && dropped.length) {
        restoreTop();
        el = tileOf();
      }
    }
    const t0 = Date.now();
    while (!el && !stopped && !failed && Date.now() - t0 < 5000) {
      if (queue.length) append(queue.splice(0, PAGE_CHUNK));
      else if (takeAdopted()) continue;
      else if (busy) await sleep(40);
      else if (done) break;
      else await next();
      el = tileOf();
    }
    if (!busy && !failed) {
      if (done && !queue.length) showEnd();
      else if (!queue.length) lookAhead();
    }
    recheck();
    if (!el) return false;
    revealTile(el, scroller);
    return true;
  };
  return { stop, state: () => ({ page: queue.length ? page - 1 : page, done: done && !queue.length }), adopt, land };
}

/** Lazy group pictures: a card with no cover asks the core for its newest post's cover once it nears the screen. */
function lazyGroupCovers(scroller: HTMLElement, root: HTMLElement, source: MediaSourceInfo, groups: Map<string, GroupCard>): () => void {
  // At most 2 lookups at a time; a card scrolled past before its turn is skipped (a fast fling through 5,000 people
  // must not queue hundreds of site requests).
  const near = new Set<HTMLElement>();
  const waiting: HTMLElement[] = [];
  let active = 0;
  let gone = false;
  const pump = (): void => {
    while (active < 2 && waiting.length && !gone) {
      const el = waiting.shift() as HTMLElement;
      if (!near.has(el) || !el.isConnected) continue;
      const g = groups.get(el.dataset.group ?? '');
      if (!g || g.cover) continue;
      io.unobserve(el);
      near.delete(el);
      active++;
      void callCore<{ cover: string | null }>('media.groupCover', { sourceId: source.id, group: { kind: g.kind, id: g.id, name: g.name } })
        .then((r) => {
          if (!r.cover) return;
          g.cover = r.cover;
          const av = el.querySelector('.tn-m-av');
          if (av && !av.querySelector('img')) {
            av.innerHTML = img(r.cover, '', relayOf(source));
            fadeIn(av as HTMLElement);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          active--;
          pump();
        });
    }
  };
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const el = e.target as HTMLElement;
        if (!e.isIntersecting) {
          near.delete(el);
          continue;
        }
        if (!near.has(el)) {
          near.add(el);
          waiting.push(el);
        }
      }
      pump();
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
    gone = true;
    io.disconnect();
    mo.disconnect();
  };
}

/** Taps open posts/groups; a hold on a post shows its preview, and letting go opens it. */

function wireGrid(root: HTMLElement, ctx: PostGridCtx, groups: Map<string, GroupCard>): void {
  const prefix = `${ctx.source.id}|`;
  postLookups.add({ alive: () => root.isConnected, get: (key) => (key.startsWith(prefix) ? ctx.posts.get(key.slice(prefix.length)) : undefined) });
  let timer = 0;
  let startX = 0;
  let startY = 0;
  let held: HTMLElement | null = null;
  let peek: Peek | null = null;
  let suppressClick = false;

  const cancel = (): void => {
    clearTimeout(timer);
    timer = 0;
    pressWarmCancel();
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
    // A finger that stays put a moment is a tap or a hold: the post's page and video start on their way.
    const pressed = ctx.posts.get(tile.dataset.post ?? '');
    if (pressed) pressWarm(ctx.source.id, pressed.id, pressed.hasVideo);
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
    if (open && post && tapOk()) openPost(ctx.source, post, { autoplay: true, startAt: p.position() });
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
      if (!post || !tapOk()) return;
      // A post with videos AND photos opens its page (pick what to view), unless the list is on the Videos chip.
      const fc = post.hasVideo ? (ctx.feed?.(tile) ?? null) : null;
      if (fc && playsInFeed(post, fc.chip)) {
        // The list's videos, in order, from the tapped one on; the feed keeps loading the list's next pages.
        const scope = tile.closest<HTMLElement>('.tn-m-grid, .tn-m-shelf') ?? root;
        const vids = [...scope.querySelectorAll<HTMLElement>('[data-post]')].flatMap((el) => {
          const x = ctx.posts.get(el.dataset.post ?? '');
          return x && playsInFeed(x, fc.chip) ? [x] : [];
        });
        // Closing the feed lands the list on the last reel: the grid's pager draws on to it (pages the feed loaded
        // join the grid, never asked for again); a row without one gains the feed's extra posts at its end.
        const pg = fc.pager;
        const extra: MediaPost[] = [];
        const scroller = root.closest<HTMLElement>('.body') ?? root;
        const ret: FeedReturn = pg
          ? { onPage: pg.adopt, onLand: (x) => void pg.land((el) => el.dataset.post === x.id) }
          : {
              onPage: (_n, res) => void extra.push(...res.items),
              onLand: (x) => {
                const tileOf = (): HTMLElement | undefined => [...scope.querySelectorAll<HTMLElement>('[data-post]')].filter((el) => el.dataset.post === x.id)[0];
                let el = tileOf();
                if (!el && extra.length) {
                  const tiles = [...scope.querySelectorAll<HTMLElement>('[data-post]')];
                  const have = new Set(tiles.map((e) => e.dataset.post));
                  const add = extra.filter((y) => !have.has(y.id) && (have.add(y.id), true));
                  tiles[tiles.length - 1]?.insertAdjacentHTML('afterend', add.map((y) => (ctx.posts.set(y.id, y), postTile(y, ctx.resume?.get(y.id), ctx.source))).join(''));
                  el = tileOf();
                }
                if (el) revealTile(el, scroller);
              },
            };
        openFeed(ctx.source, fc.title, fc.load, { posts: vids, index: Math.max(0, vids.findIndex((x) => x.id === post.id)), nextPage: fc.nextPage, hasNext: fc.hasNext, ...ret });
        return;
      }
      // A photo+video post opens its page and plays its video at once (one tap to watch; photos below).
      openPost(ctx.source, post);
      return;
    }
    const g = t.closest<HTMLElement>('[data-group]');
    if (g) {
      const card = groups.get(g.dataset.group ?? '');
      if (card && tapOk()) openGroup(ctx.source, card);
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
  root.innerHTML = `<div class="card">${post.cover ? (relayOf(source) ? img(post.cover, '', relayOf(source)) : `<img src="${esc(post.cover)}" alt="" referrerpolicy="no-referrer">`) : ''}</div><div class="t">${esc(post.title)}</div><div class="hint">Let go to open · slide off to cancel</div>`;
  document.body.append(root);
  fadeIn(root);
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
        // A kept address will do (a muted look; it is good until a minute before its expiry), also the one a press or a
        // dwell started looking up (tile-prefetch.ts): joined, not looked up twice.
        const s = await callCore<MediaStream>('media.video', { sourceId: source.id, ref: v.ref, kept: true });
        if (closed || (needsNative(s))) return; // needs the native player: cover stays
        video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.loop = true;
        video.preload = 'auto';
        video.setAttribute('playsinline', '');
        video.addEventListener('loadedmetadata', () => {
          if (!video) return;
          card.style.setProperty('--ar', `${video.videoWidth || 16}/${video.videoHeight || 9}`);
          // Where you stopped watching, else a quarter in.
          const saved = resumeAt(d.position, d.duration);
          video.currentTime = saved > 0 && saved < video.duration ? saved : peekStart(video.duration);
          void video.play().catch(() => undefined);
        });
        video.src = pageUrl(s) ?? s.url;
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
          if (p) setImage(el, p.url, relayOf(source));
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

type SourceTab = 'latest' | GroupKind | `feed:${string}`;

export function openSource(source: MediaSourceInfo, opts?: { query?: string }): Panel {
  ensureStyle();
  const p = mediaPanel(source.name, 'media-source', { t: 'source', sourceId: source.id });
  if (source.accountSave) syncAccountSaves(true);
  // Opened (not a search into it): its posts up to now stop counting as new on ERO Home.
  if (!opts?.query) markSeen(source.id);
  const posts = new Map<string, MediaPost>();
  const groups = new Map<string, GroupCard>();
  const resume = new Map<string, number>();
  const ctx: PostGridCtx = { source, posts, resume };
  let tab: SourceTab = 'latest';
  let filter: PostFilter = 'all';
  let query = opts?.query?.trim().slice(0, 200) ?? '';
  let filters: MediaFilters = loadFilters(source.id);
  /** Searches may also pick videos/photos in the sheet; Latest has the All/Videos/Photos chips for that. */
  const sections = (): FilterSections => ({ ...sectionsFor(source.filters, seenOf(source.id), !!query), type: !!query });
  let stopPager: (() => void) | null = null;
  let pagerState: (() => { page: number; done: boolean }) | null = null;
  let pagerNow: PagerHandle<MediaPost> | null = null;
  const isPosts = (): boolean => tab === 'latest' || tab.startsWith('feed:');
  /** The plain list (no search, type chip or filter): only then the shelves sit above it. */
  const plainList = (): boolean => !query && filter === 'all' && activeCount(fitTo(filters, sections())) === 0;
  const feedId = (): string | null => (tab.startsWith('feed:') ? tab.slice(5) : null);
  const tabTitle = (): string => (tab === 'latest' ? (source.latestLabel ?? source.name) : (source.feeds?.find((x) => `feed:${x.id}` === tab)?.name ?? source.name));
  /** The posts list on screen (Latest/search or a feed), page by page: the grid and a tapped video's feed share it. */
  /** The core's name for the list on screen (a newer page in it, or leaving it, stops the older one's lookups). */
  const listLane = (): string => `${source.id}:${tab}:${filter}`;
  /** The core's deep list for the list on screen when a filter or sort is on (one stable order, offset pages). */
  /** The deep list on screen (its feed reads the same offsets). */
  let liveDeep: Deep | null = null;
  const listDeep = (): Deep | null => {
    const f = fitTo(filters, sections());
    if (deepMissing || !wantsDeep(filter, f)) return null;
    const fid = feedId();
    const filtersOut = query ? { ...f, ...(filter !== 'all' ? { type: filter } : {}) } : { ...f, type: undefined };
    return deepList(
      { list: fid ? 'feed' : query ? 'search' : 'latest', sourceId: source.id, ...(fid ? { feedId: fid } : {}), ...(query ? { query } : {}), filter, filters: filtersOut, lane: listLane() },
      plainLoad(),
    );
  };
  const listLoad = (): FeedLoader => liveDeep?.load ?? plainLoad();
  const plainLoad = (): FeedLoader => {
    const f = fitTo(filters, sections());
    const q = query;
    const fid = feedId();
    const kind = filter;
    const lane = listLane();
    if (fid) return (page) => callCore<MediaPage<MediaPost>>('media.feed', { sourceId: source.id, feedId: fid, page, filter: kind, filters: { ...f, type: undefined }, lane });
    return (page) =>
      q
        ? // A search keeps the picked Videos / Photos / Both chip.
          callCore<MediaPage<MediaPost>>('media.search', { sourceId: source.id, query: q, page, filters: { ...f, ...(kind !== 'all' ? { type: kind } : {}) }, lane })
        : callCore<MediaPage<MediaPost>>('media.latest', { sourceId: source.id, page, filter: kind, filters: { ...f, type: undefined }, lane });
  };
  ctx.feed = (tile) => {
    if (!tile.closest('[data-list]') || !isPosts()) return null;
    const st = pagerState?.() ?? { page: 1, done: false };
    return { title: query ? `“${query}”` : tabTitle(), load: listLoad(), nextPage: st.page, hasNext: !st.done, chip: filter, pager: pagerNow };
  };
  const stopCovers = lazyGroupCovers(p.body, p.body, source, groups);
  // Shelves (Continue Watching / Following / Recently Viewed) refresh when a screen above changed them.
  const onState = (): void => {
    const host = p.body.querySelector<HTMLElement>('[data-shelves]');
    if (host && tab === 'latest' && plainList()) void renderShelves(host);
  };
  window.addEventListener(MEDIA_STATE_CHANGED, onState);
  const onHidden = (): void => {
    if (p.body.isConnected) renderList(false);
  };
  window.addEventListener(MEDIA_HIDDEN_CHANGED, onHidden);
  p.onClose(() => {
    window.removeEventListener(MEDIA_HIDDEN_CHANGED, onHidden);
    stopPager?.();
    stopCovers();
    window.removeEventListener(MEDIA_STATE_CHANGED, onState);
  });

  p.right.innerHTML = `<button type="button" data-act="menu" aria-label="More">${icon('ellipsis.circle', 22)}</button>`;
  p.right.querySelector('[data-act="menu"]')?.addEventListener('click', () => {
    const account = source.signIn ? [{ title: source.signedIn ? `Sign Out of ${source.name}` : `Sign In to ${source.name}` }] : [];
    void actionSheet({ title: source.name, actions: [...account, { title: 'Clear Recently Viewed' }, { title: 'Remove Source', destructive: true }], cancel: 'Cancel' }).then(async (picked) => {
      if (picked === null || picked === undefined || picked < 0) return;
      if (account.length && picked === 0) {
        if (source.signedIn) {
          if (!(await confirmStep(`Sign Out of ${source.name}?`, 'The app forgets this site’s session. You can sign in again any time.', 'Sign Out'))) return;
          try {
            await callCore('media.signOut', { sourceId: source.id });
            await refreshMediaSources();
            source.signedIn = false;
            toast(`Signed out of ${source.name}`);
            render();
          } catch (err) {
            toast(errText(err), true);
          }
          return;
        }
        await signIn(source.id);
        source.signedIn = (sources ?? []).find((x) => x.id === source.id)?.signedIn === true;
        if (source.signedIn) render();
        return;
      }
      const choice = picked - account.length;
      if (choice === 0) {
        if (!(await confirmStep('Clear Recently Viewed?', `Continue Watching and Recently Viewed for ${source.name} are emptied. Follows stay.`, 'Clear'))) return;
        try {
          await callCore('media.history.clear', { sourceId: source.id });
          stateChanged();
          toast('Recently viewed cleared');
        } catch (err) {
          toast(errText(err), true);
        }
        return;
      }
      if (choice !== 1) return;
      if (!(await confirmStep(`Remove ${source.name}?`, 'Its follows and recently viewed list go too. You can add the file again later.', 'Remove'))) return;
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

  const tabs: [SourceTab, string][] = [
    ['latest', source.latestLabel ?? (listOrder === 'popular' ? 'Popular' : 'Latest')],
    ...(source.feeds ?? []).map((x): [SourceTab, string] => [`feed:${x.id}`, x.name]),
    ...(source.kinds ?? ['person', 'series']).map((k): [SourceTab, string] => [k, source.groupLabels[k] ?? k]),
  ];

  /** The whole screen (tab change). Typing in search re-renders only the list (renderList). */
  const render = (): void => {
    stopPager?.();
    stopPager = null;
    const tabBar = `<div class="seg-bar"><div class="segmented" role="tablist" aria-label="Show" style="--n:${tabs.length};--i:${tabs.findIndex(([t]) => t === tab)}"><div class="segmented-thumb"></div>${tabs
      .map(([t, label]) => `<button type="button" role="tab" class="segmented-item${t === tab ? ' is-selected' : ''}" aria-selected="${t === tab}" data-tab="${t}">${esc(label)}</button>`)
      .join('')}</div></div>`;
    const watchBtn = `<button type="button" class="tn-m-wbtn" data-watch aria-label="Watch videos, swipe feed">${icon('play.fill', 14)}Watch</button>`;
    const search = feedId()
      ? `<div class="tn-m-search" style="justify-content:flex-end">${filterButton(filters)}${watchBtn}</div>${filterSummary(filters)}`
      : `<div class="tn-m-search"><div class="search tn-m-sfield" role="search"><div class="search-box">${icon('magnifyingglass', 16, 'search-icon')}<input type="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="Search" placeholder="${tab === 'latest' ? `Search ${esc(source.name)}` : `Search ${esc(source.groupLabels[tab as GroupKind])}`}" value="${esc(query)}" data-search></div></div>${tab === 'latest' ? `${filterButton(filters)}${watchBtn}` : ''}</div>${tab === 'latest' ? filterSummary(filters) : ''}`;
    const chips =
      isPosts()
        ? `<div class="tn-m-chips" role="tablist" data-chips>${(
            [
              ['all', 'All'],
              ['video', 'Videos'],
              ['photo', 'Photos'],
              ['both', 'Both'],
            ] as const
          )
            .map(([f, label]) => `<button type="button" class="tn-m-chip${f === filter ? ' on' : ''}" data-filter="${f}" role="tab" aria-selected="${f === filter}">${label}</button>`)
            .join('')}</div>`
        : '';
    const shelfNow = tab === 'latest' && !query ? shelvesHtml : '';
    p.body.innerHTML = `${tabBar}${search}${chips}<div data-shelves>${shelfNow}</div><div data-list></div>`;
    const shelfHost = p.body.querySelector<HTMLElement>('[data-shelves]');
    if (shelfHost) shelvesShown.set(shelfHost, shelfNow);
    if (shelfNow && shelfHost) fadeIn(shelfHost);
    renderList(true);
  };

  /** Shelves first (local, a few ms) so the grid doesn't jump down when they arrive. */
  const renderList = (fresh: boolean): void => {
    stopPager?.();
    stopPager = null;
    const list = p.body.querySelector('[data-list]') as HTMLElement;
    const shelves = p.body.querySelector('[data-shelves]') as HTMLElement;
    if (feedId()) {
      shelves.innerHTML = '';
      startLatest(list);
    } else if (tab === 'latest') {
      if (!plainList()) {
        shelves.innerHTML = '';
        shelvesShown.set(shelves, '');
      }
      // Page 1 is asked for now; its tiles wait for the shelves (local, a few ms) so the grid never jumps down.
      const first = plainList() && (fresh || !shelvesShown.get(shelves)) ? renderShelves(shelves) : undefined;
      startLatest(list, first);
    } else {
      startGroups(list);
    }
  };

  const startLatest = (list: HTMLElement, gate?: Promise<unknown>): void => {
    stopPager?.();
    const deep = listDeep();
    liveDeep = deep;
    const load = deep?.load ?? plainLoad();
    const pg = pager(
        p.body,
        list,
        load,
        (items) => (noteMeta(source.id, items), items.map((x) => (posts.set(x.id, x), postTile(x, resume.get(x.id), source))).join('')),
        () =>
          activeCount(fitTo(filters, sections())) > 0
            ? emptyHtml('No Matches', `Nothing on ${source.name} fits these filters${query ? ` for "${query}"` : ''}. Try fewer filters.`)
            : query
              ? emptyHtml('No Results', `Nothing on ${source.name} matches "${query}".`)
              : emptyHtml('Nothing Here', 'This source has no posts of this kind.'),
        'tn-m-grid',
        source.id,
        { keyOf: (x) => x.id, lane: listLane(), ...(gate ? { gate } : {}), ...pendingOpt(source.id, filter, fitTo(filters, sections())), ...(deep ? deep.opts : {}) },
      );
    stopPager = pg.stop;
    pagerState = pg.state;
    pagerNow = pg;
  };

  const startGroups = (list: HTMLElement): void => {
      const kind = tab as GroupKind;
      stopPager?.();
      stopPager = pager(
        p.body,
        list,
        (page) => callCore<MediaPage<GroupCard>>('media.groups', { sourceId: source.id, kind, page, ...(query ? { query } : {}) }),
        (items) => items.map((g) => (groups.set(`${g.kind}|${g.id}`, g), groupCard(g, relayOf(source)))).join(''),
        () => emptyHtml('No Results', query ? `No ${source.groupLabels[kind].toLowerCase()} match "${query}".` : 'This source lists none.'),
        'tn-m-grid g3',
        source.id,
        { keyOf: (g) => `${g.kind}|${g.id}` },
      ).stop;
  };

  let shelvesHtml = '';
  /** What each shelf host shows, as rendered: its live innerHTML drifts (lengths filled in, images faded in),
   * so comparing against it redrew the shelf on every change and restarted its fade (a blank tile). */
  const shelvesShown = new WeakMap<HTMLElement, string>();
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
            return postTile(post, frac, source);
          })
          .join('')}</div>`;
      }
      if (fol.length) {
        html += `<div class="sec">Following</div><div class="tn-m-shelf">${fol
          .map((f) => {
            const g: GroupCard = { ...f.group, ...(f.cover ? { cover: f.cover } : {}) };
            groups.set(`${g.kind}|${g.id}`, g);
            return groupCard(g, relayOf(source));
          })
          .join('')}</div>`;
      }
      if (viewed.length) {
        html += `<div class="sec">Recently Viewed</div><div class="tn-m-shelf">${viewed
          .map((h) => {
            const post: MediaPost = { ...h.post };
            posts.set(post.id, post);
            return postTile(post, undefined, source);
          })
          .join('')}</div>`;
      }
      shelvesHtml = html ? `${html}<div class="sec">${esc(source.latestLabel ?? (listOrder === 'popular' ? 'Popular' : 'Latest'))}</div>` : '';
      if (host.isConnected && shelvesShown.get(host) !== shelvesHtml) {
        host.innerHTML = shelvesHtml;
        shelvesShown.set(host, shelvesHtml);
        fadeIn(host);
      }
      // Resume bars on tiles already in the grid.
      for (const t of p.body.querySelectorAll<HTMLElement>('[data-list] [data-post]')) {
        const frac = resume.get(t.dataset.post ?? '');
        const bar = t.querySelector<HTMLElement>('.tn-m-resume');
        if (frac && bar) bar.style.width = `${Math.round(Math.min(1, frac) * 100)}%`;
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
        for (const c of p.body.querySelectorAll<HTMLElement>('[data-filter]')) {
          c.classList.toggle('on', c === f);
          c.setAttribute('aria-selected', String(c === f));
        }
        renderList(false);
      }
      return;
    }
    if (t.closest('[data-filters]')) {
      if (!tapOk()) return;
      const ownOrder = tab !== 'latest' || !!source.latestLabel;
      void openFilterSheet(fitTo(filters, sections()), sections(), ownOrder && !query ? 'Default' : defaultOrderLabel()).then((next) => {
        if (!next || !p.body.isConnected) return;
        setFilters(next);
      });
      return;
    }
    if (t.closest('[data-fclear]')) {
      setFilters({});
      return;
    }
    if (t.closest('[data-watch]')) {
      if (!tapOk()) return;
      const f = fitTo(filters, sections());
      const q = query;
      const fid = feedId();
      const plain: FeedLoader = (page) =>
        fid
          ? callCore<MediaPage<MediaPost>>('media.feed', { sourceId: source.id, feedId: fid, page, filter: 'video', filters: { ...f, type: undefined } })
          : q
            ? callCore<MediaPage<MediaPost>>('media.search', { sourceId: source.id, query: q, page, filters: { ...f, type: 'video' } })
            : callCore<MediaPage<MediaPost>>('media.latest', { sourceId: source.id, page, filter: 'video', filters: { ...f, type: undefined } });
      // A filter or sort: the core's whole-list order, read on as the feed is swiped (no taps).
      const deep =
        !deepMissing && activeCount(f) > 0
          ? deepList({ list: fid ? 'feed' : q ? 'search' : 'latest', sourceId: source.id, ...(fid ? { feedId: fid } : {}), ...(q ? { query: q } : {}), filter: 'video', filters: { ...f, type: 'video' }, lane: `${listLane()}:watch` }, plain)
          : null;
      const fp = openFeed(source, q ? `“${q}”` : tabTitle(), deep?.load ?? plain);
      if (deep) fp.onClose(() => deep.opts.onStop?.());
    }
  });
  const setFilters = (next: MediaFilters): void => {
    if (JSON.stringify(next) === JSON.stringify(filters)) return;
    filters = next;
    saveFilters(source.id, filters);
    p.body.querySelector('[data-filters]')?.replaceWith(htmlNode(filterButton(filters)));
    p.body.querySelector('[data-fsum]')?.replaceWith(htmlNode(filterSummary(filters)));
    renderList(false);
    p.body.scrollTop = 0;
  };
  let debounce = 0;
  p.body.addEventListener('input', (ev) => {
    const input = (ev.target as Element).closest<HTMLInputElement>('[data-search]');
    if (!input) return;
    clearTimeout(debounce);
    // Japanese/emoji input: wait until the word is committed.
    if ((ev).isComposing) return;
    // Group names filter instantly (the core has them all); post search waits for a pause in typing.
    debounce = window.setTimeout(() => runSearch(input), tab === 'latest' ? 450 : 200);
  });
  const runSearch = (input: HTMLInputElement): void => {
    clearTimeout(debounce);
    if (input.value.trim() === query) return;
    query = input.value.trim();
    renderList(false);
  };
  p.body.addEventListener('keydown', (ev) => {
    const input = (ev.target as Element).closest<HTMLInputElement>('[data-search]');
    if (ev.key !== 'Enter' || !input || ev.isComposing) return;
    runSearch(input); // Search on the keyboard: now, no waiting
    input.blur();
  });
  render();
  return p;
}

// ---------------------------------------------------------------------------------------------------------------
// Group screen

export function openGroup(source: MediaSourceInfo, group: GroupCard): Panel {
  ensureStyle();
  markSeen(source.id, { kind: group.kind, id: group.id, name: group.name });
  const p = mediaPanel(group.name, 'media-group', { t: 'group', sourceId: source.id, group: { kind: group.kind, id: group.id, name: group.name, ...(group.count !== undefined ? { count: group.count } : {}), ...(group.cover ? { cover: group.cover } : {}) } });
  const posts = new Map<string, MediaPost>();
  const ctx: PostGridCtx = { source, posts };
  let filter: PostFilter = 'all';
  let following = false;
  let touched = false;
  let filters: MediaFilters = loadFilters(source.id);
  const sections = (): FilterSections => ({ ...sectionsFor(source.filters, seenOf(source.id), false), type: false });
  let stopPager: (() => void) | null = null;
  let pagerState: (() => { page: number; done: boolean }) | null = null;
  let pagerNow: PagerHandle<MediaPost> | null = null;
  p.onClose(() => stopPager?.());
  const groupLane = (): string => `${source.id}:group:${group.kind}:${group.id}:${filter}`;
  let liveDeep: Deep | null = null;
  const groupDeep = (): Deep | null => {
    const f = fitTo(filters, sections());
    if (deepMissing || !wantsDeep(filter, f)) return null;
    return deepList({ list: 'group', sourceId: source.id, group: { kind: group.kind, id: group.id, name: group.name }, filter, filters: f, lane: groupLane() }, groupPlain());
  };
  const groupLoad = (): FeedLoader => liveDeep?.load ?? groupPlain();
  const groupPlain = (): FeedLoader => {
    const f = fitTo(filters, sections());
    const kind = filter;
    const lane = groupLane();
    return (page) => callCore<MediaPage<MediaPost>>('media.groupPosts', { sourceId: source.id, group: { kind: group.kind, id: group.id, name: group.name }, page, filter: kind, filters: f, lane });
  };
  ctx.feed = (tile) => {
    if (!tile.closest('[data-list]')) return null;
    const st = pagerState?.() ?? { page: 1, done: false };
    return { title: group.name, load: groupLoad(), nextPage: st.page, hasNext: !st.done, chip: filter, pager: pagerNow };
  };

  const drawFollow = (): void => {
    p.right.innerHTML = `<button type="button" data-act="hide" aria-label="More">${icon('ellipsis.circle', 22)}</button><button type="button" data-act="follow" aria-pressed="${following}" aria-label="${following ? 'Unfollow' : 'Follow'}">${icon(following ? 'heart.fill' : 'heart', 22)}</button>`;
  };
  drawFollow();
  void callCore<FollowEntry[]>('media.follows')
    .then((list) => {
      if (touched) return; // the heart was tapped before the list arrived: that wins
      following = list.some((f) => f.sourceId === source.id && f.group.kind === group.kind && f.group.id === group.id);
      drawFollow();
    })
    .catch(() => undefined);
  p.right.addEventListener('click', (ev) => {
    if ((ev.target as Element).closest('[data-act="hide"]')) {
      void hideGroup(source.id, group).then((hid) => hid && p.close());
      return;
    }
    if (!(ev.target as Element).closest('[data-act="follow"]')) return;
    touched = true;
    following = !following;
    drawFollow();
    haptic();
    void callCore('media.follow', { sourceId: source.id, group: { kind: group.kind, id: group.id, name: group.name }, on: following })
      .then(() => {
        toast(following ? `Following ${group.name}` : `Unfollowed ${group.name}`);
        stateChanged();
      })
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
        ['both', 'Both'],
      ] as const
    )
      .map(([f, label]) => `<button type="button" class="tn-m-chip${f === filter ? ' on' : ''}" data-filter="${f}" role="tab" aria-selected="${f === filter}">${label}</button>`)
      .join('')}</div>`;
    const count = `<p class="note" style="padding-left:0">${group.count !== undefined ? `${group.count} ${group.count === 1 ? 'post' : 'posts'} · ` : ''}${esc(source.name)}</p>`;
    const sec = sections();
    const canFilter = sec.sorts.length > 0 || sec.length || sec.quality || sec.within;
    const watch = `<button type="button" class="tn-m-wbtn" data-watch aria-label="Watch videos, swipe feed">${icon('play.fill', 14)}Watch</button>`;
    const bar = `<div style="display:flex;align-items:flex-end;gap:8px"><div class="tn-m-chipwrap" style="flex:1;min-width:0">${chips}</div>${canFilter ? filterButton(fitTo(filters, sec)) : ''}${watch}</div>${canFilter ? filterSummary(fitTo(filters, sec)) : ''}`;
    p.body.innerHTML = `${count}${bar}<div data-list></div>`;
    const deep = groupDeep();
    liveDeep = deep;
    const pg = pager(
      p.body,
      p.body.querySelector('[data-list]') as HTMLElement,
      deep?.load ?? groupPlain(),
      (items) => (noteMeta(source.id, items), items.map((x) => (posts.set(x.id, x), postTile(x, undefined, source))).join('')),
      () =>
        activeCount(fitTo(filters, sections())) > 0
          ? emptyHtml('No Matches', `Nothing from ${group.name} fits these filters. Try fewer filters.`)
          : emptyHtml(filter === 'video' ? 'No Videos' : filter === 'photo' ? 'No Photo Sets' : filter === 'both' ? 'No Posts With Both' : 'Nothing Here', `${group.name} has none on ${source.name}.`),
      'tn-m-grid',
      source.id,
      { keyOf: (x) => x.id, lane: groupLane(), ...pendingOpt(source.id, filter, fitTo(filters, sections())), ...(deep ? deep.opts : {}) },
    );
    stopPager = pg.stop;
    pagerState = pg.state;
    pagerNow = pg;
  };
  wireGrid(p.body, ctx, new Map());
  p.body.addEventListener('click', (ev) => {
    const t = ev.target as Element;
    if (t.closest('[data-filters]')) {
      if (!tapOk()) return;
      void openFilterSheet(fitTo(filters, sections()), sections(), defaultOrderLabel()).then((next) => {
        if (!next || !p.body.isConnected || JSON.stringify(next) === JSON.stringify(fitTo(filters, sections()))) return;
        filters = next;
        saveFilters(source.id, filters);
        render();
        p.body.scrollTop = 0;
      });
      return;
    }
    if (t.closest('[data-fclear]')) {
      filters = {};
      saveFilters(source.id, filters);
      render();
      return;
    }
    if (t.closest('[data-watch]')) {
      if (!tapOk()) return;
      const f = fitTo(filters, sections());
      const g = { kind: group.kind, id: group.id, name: group.name };
      const plain: FeedLoader = (page) => callCore<MediaPage<MediaPost>>('media.groupPosts', { sourceId: source.id, group: g, page, filter: 'video', filters: f });
      const deep = !deepMissing && activeCount(f) > 0 ? deepList({ list: 'group', sourceId: source.id, group: g, filter: 'video', filters: { ...f, type: 'video' }, lane: `${groupLane()}:watch` }, plain) : null;
      const fp = openFeed(source, group.name, deep?.load ?? plain);
      if (deep) fp.onClose(() => deep.opts.onStop?.());
      return;
    }
    const f = t.closest<HTMLElement>('[data-filter]');
    if (!f) return;
    const next = f.dataset.filter as PostFilter;
    if (next === filter) return;
    filter = next;
    render();
    p.body.scrollTop = 0;
  });
  render();
  return p;
}

// ---------------------------------------------------------------------------------------------------------------
// Post screen

export function openPost(source: MediaSourceInfo, post: MediaPost, opts: { autoplay?: boolean; startAt?: number } = {}): Panel {
  ensureStyle();
  const p = mediaPanel(post.title || source.name, 'media-post', {
    t: 'post',
    sourceId: source.id,
    post: { id: post.id, title: post.title, hasVideo: post.hasVideo, ...(post.cover ? { cover: post.cover } : {}), ...(post.date ? { date: post.date } : {}) },
  });
  let detail: PostDetail | null = null;
  // Save to my Saved list (header, right): filled once saved.
  let isSaved = false;
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.dataset.testid = 'post-save';
  const drawSave = (): void => {
    saveBtn.innerHTML = icon(isSaved ? 'bookmark.fill' : 'bookmark', 22);
    saveBtn.setAttribute('aria-label', isSaved ? 'Remove from Saved' : 'Save');
    saveBtn.setAttribute('aria-pressed', String(isSaved));
    for (const b of p.body.querySelectorAll('[data-psave]')) {
      b.innerHTML = icon(isSaved ? 'bookmark.fill' : 'bookmark', 18);
      b.setAttribute('aria-label', isSaved ? 'Remove from Saved' : 'Save');
      b.setAttribute('aria-pressed', String(isSaved));
    }
  };
  drawSave();
  // Download into the app (header, right of Save): progress in the button; tap again while running = cancel.
  const dlBtn = document.createElement('button');
  dlBtn.type = 'button';
  dlBtn.dataset.testid = 'post-download';
  let dlState: 'none' | 'running' | 'done' = 'none';
  let dlId = '';
  const drawDl = (pct?: number): void => {
    dlBtn.innerHTML = dlState === 'running' ? `<span style="font-size:13px;font-weight:600;min-width:34px;text-align:center">${pct === undefined ? '…' : `${Math.round(pct * 100)}%`}</span>` : icon(dlState === 'done' ? 'checkmark.circle.fill' : 'arrow.down.circle', 22);
    dlBtn.setAttribute('aria-label', dlState === 'done' ? 'Downloaded' : dlState === 'running' ? 'Downloading, tap to cancel' : 'Download');
  };
  drawDl();
  // ♥ Like (left of Save; also in the video controls): what the For You picks learn from.
  const lk = likeKey(source.id, post.id);
  const likeBtn = document.createElement('button');
  likeBtn.type = 'button';
  likeBtn.dataset.testid = 'post-like';
  const drawLike = (): void => {
    drawHeart(likeBtn, isLiked(lk), 22);
    for (const b of p.body.querySelectorAll('[data-plike]')) drawHeart(b, isLiked(lk), 18);
  };
  drawLike();
  p.onClose(onLikes((k) => (k === undefined || k === lk) && drawLike()));
  const likePost = (): void => {
    toggleLike(source.id, { ...post, ...(detail ? { groups: detail.groups, ...(detail.durationSec !== undefined ? { durationSec: detail.durationSec } : {}), ...(detail.height !== undefined ? { height: detail.height } : {}), ...(post.cover || !detail.cover ? {} : { cover: detail.cover }) } : {}) });
    haptic();
  };
  likeBtn.addEventListener('click', likePost);
  void checkLiked([lk]);
  void loadLikeCount();
  p.right.append(dlBtn, likeBtn, saveBtn);
  if (source.accountSave) {
    // The account bookmark sits left of Save (and in the video controls, for full screen).
    const xb = document.createElement('button');
    xb.type = 'button';
    xb.dataset.xsave = noteAccount(source, post);
    xb.dataset.xsize = '22';
    drawAccount(xb);
    p.right.insertBefore(xb, saveBtn);
  }
  void callCore<DownloadEntry[]>('media.downloads')
    .then((list) => {
      const hit = list.find((x) => x.sourceId === source.id && x.post.id === post.id);
      if (hit && dlState === 'none') {
        dlState = 'done';
        dlId = hit.id;
        drawDl();
      }
    })
    .catch(() => undefined);
  dlBtn.addEventListener('click', () => void download());
  const download = async (): Promise<void> => {
    if (dlState === 'running') {
      await TachiNative.cancelDownload({ id: dlId }).catch(() => undefined);
      return;
    }
    if (dlState === 'done') {
      const pick = await actionSheet({ title: 'Downloaded', message: 'Kept in this app only.', actions: [{ title: 'Remove Download', destructive: true }], cancel: 'Cancel' });
      if (pick !== 0) return;
      await TachiNative.deleteDownload({ id: dlId }).catch(() => undefined);
      await callCore('media.downloadRemove', { id: dlId }).catch(() => undefined);
      dlState = 'none';
      drawDl();
      for (const w of downloadWatchers) w();
      toast('Download removed');
      return;
    }
    const d = detail;
    if (!d) {
      toast('Wait for the post to load');
      return;
    }
    dlId = downloadIdOf(source.id, post.id);
    dlState = 'running';
    drawDl();
    try {
      const done = await downloadPost(source, post, d, dlId, (f) => {
        if (dlState === 'running') drawDl(f);
      });
      dlState = 'done';
      drawDl();
      for (const w of downloadWatchers) w();
      downloadedNotice(done, dlId);
    } catch (err) {
      dlState = 'none';
      drawDl();
      downloadFailed(err, dlId, source, post);
    }
  };
  saveBtn.addEventListener('click', () => {
    const on = !isSaved;
    isSaved = on; // optimistic
    drawSave();
    haptic();
    const keep: MediaPost = { ...post, ...(detail?.durationSec !== undefined ? { durationSec: detail.durationSec } : {}), ...(post.cover || !detail?.cover ? {} : { cover: detail.cover }) };
    void callCore<SaveResult>('media.save', { sourceId: source.id, post: keep, on })
      .then((r) => {
        noteSaveCount(r);
        toast(on ? 'Saved' : 'Removed from Saved');
        savedChanged({ key: `${source.id}|${post.id}`, on });
      })
      .catch((err: unknown) => {
        isSaved = !on;
        drawSave();
        toast(errText(err), true);
      });
  });
  let video: HTMLVideoElement | null = null;
  /** The playing video's quality watch (play-quality.ts): top version, fallback, the long-press info line. */
  let quality: QualityWatch | null = null;
  /** Which of the post's videos `video` is: only the first one's position is the post's resume point. */
  let videoIndex = -1;
  /** Where that video started: a few seconds must actually be watched before it counts as progress. */
  let videoFrom = 0;
  let lastSave = 0;
  let playToken = 0;
  let closed = false;
  let photoIO: IntersectionObserver | null = null;
  let thumbIO: IntersectionObserver | null = null;
  let vidIO: IntersectionObserver | null = null;
  p.onClose(() => {
    photoIO?.disconnect();
    thumbIO?.disconnect();
    vidIO?.disconnect();
  });
  /** Seconds that must be watched past the start before a position is saved (a preview or a stray tap isn't). */
  const WATCHED_S = 5;

  const saveAt = (position: number, duration: number, notify = true): void => {
    // Positions are written batched (quiet): on the last one (pause, end, close) the core writes now and the
    // shelves below refresh once.
    void callCore('media.progress', { sourceId: source.id, postId: post.id, position, duration })
      .then(() => (notify ? flushProgress() : undefined))
      .catch(() => undefined);
  };
  const save = (force = false): void => {
    if (!video || videoIndex !== 0 || !detail || !Number.isFinite(video.duration) || video.currentTime <= 0) return;
    if (Math.abs(video.currentTime - videoFrom) < WATCHED_S) return;
    const now = Date.now();
    if (!force && now - lastSave < PROGRESS_EVERY_MS) return;
    lastSave = now;
    saveAt(video.currentTime, video.duration, force);
  };
  p.onClose(() => {
    closed = true;
    playToken++;
    save(true);
    if (!video) return;
    const v = video;
    // Picture in picture keeps playing after Back: park the element outside the screen until PiP ends.
    const pip = (v as HTMLVideoElement & { webkitPresentationMode?: string }).webkitPresentationMode === 'picture-in-picture' || document.pictureInPictureElement === v;
    if (pip) {
      const parked = document.createElement('div');
      parked.style.cssText = 'position:fixed;width:1px;height:1px;left:-10px;top:0;opacity:0;pointer-events:none';
      parked.append(v);
      document.body.append(parked);
      const end = (): void => {
        save(true);
        v.pause();
        v.removeAttribute('src');
        v.load();
        parked.remove();
      };
      v.addEventListener('leavepictureinpicture', end, { once: true });
      v.addEventListener('webkitpresentationmodechanged', () => {
        if ((v as HTMLVideoElement & { webkitPresentationMode?: string }).webkitPresentationMode !== 'picture-in-picture') end();
      });
      v.addEventListener('timeupdate', () => save());
      return;
    }
    v.pause();
    v.removeAttribute('src');
    v.load();
  });

  // The box takes the video's shape when the tap opens the post (learned / the source's usual / 16:9) and keeps it: the
  // page never moves under the player. The poster fills the frame the video will have; the video fits the box.
  const ear = bestAspect(source.id, post.id, 0, 16 / 9);
  const playerHtml = (cover?: string): string =>
    `<div class="tn-m-player" data-player style="--par:${Math.max(0.8, Math.min(2.4, ear)).toFixed(4)};--ear:${ear.toFixed(4)}">${cover ? (relayOf(source) ? img(cover, '', relayOf(source)) : `<img src="${esc(cover)}" alt="" referrerpolicy="no-referrer">`) : ''}<div class="msg"><span class="spin"></span></div></div>`;

  p.body.innerHTML = `${post.hasVideo ? playerHtml(post.cover) : ''}<h2 class="tn-m-title" data-big-title>${esc(post.title)}</h2><div class="tn-m-pmeta">${esc(shortDate(post.date))}</div><div data-detail>${'<div class="tn-m-grid g3">' + '<span class="tn-m-ph skel"></span>'.repeat(9) + '</div>'}</div>`;
  watchRelayed(p.body);

  async function playVideo(index: number, autoplay: boolean, startAt?: number): Promise<void> {
    if (!detail || closed) return;
    const v = detail.videos[index];
    if (!v) return;
    const token = ++playToken;
    let box = p.body.querySelector<HTMLElement>('[data-player]');
    if (!box) {
      p.body.insertAdjacentHTML('afterbegin', playerHtml(v.poster ?? detail.cover));
      watchRelayed(p.body);
      box = p.body.querySelector<HTMLElement>('[data-player]');
      if (!box) return;
    }
    save(true);
    if (video) {
      video.pause();
      video.remove();
      video = null;
      videoIndex = -1;
    }
    const msg = box.querySelector('.msg') ?? box.appendChild(Object.assign(document.createElement('div'), { className: 'msg' }));
    msg.innerHTML = '<span class="spin"></span>';
    try {
      // kept: the last address looked up while its link is good (the rescue below asks fresh).
      const s = await callCore<MediaStream>('media.video', { sourceId: source.id, ref: v.ref, kept: true });
      if (closed || !box.isConnected || token !== playToken) return; // left, or a newer pick won
      dropPreview(box);
      for (const old of box.querySelectorAll('video')) {
        old.pause();
        old.remove();
      }
      if (needsNative(s)) {
        nativeVideo(box, msg, s, index, autoplay, startAt ?? (index === 0 ? resumeAt(detail.position, detail.duration) : 0));
        return;
      }
      const el = document.createElement('video');
      // Own controls (owner's rule: only sound and full screen/exit): the native bar adds AirPlay, picture in
      // picture and a speed menu.
      el.controls = false;
      el.disablePictureInPicture = true;
      el.setAttribute('x-webkit-airplay', 'deny');
      el.muted = localStorage.getItem(FEED_MUTE_KEY) === '1';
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
      el.addEventListener('timeupdate', () => save());
      el.addEventListener('pause', () => save(true));
      el.addEventListener('ended', () => save(true));
      // Starts on the stream's top version; its real size goes to the core (play-quality.ts).
      quality?.stop();
      const watch = watchQuality(el, s, { sourceId: source.id, postId: post.id, index, ...(((post.height ?? detail.height) !== undefined) ? { claimed: post.height ?? detail.height } : {}), base: pageUrl, onFacts: (f) => adoptFacts(source.id, post.id, f) });
      quality = watch;
      watches.set(el, { watch, stream: s });
      // Recovery chain (video-rescue.ts): the error shows only once every route failed.
      const rescue = rescueVideo({
        v: el,
        sourceId: source.id,
        postId: post.id,
        stream: s,
        pageUrl: (st) => watch.pick(st),
        quality: watch,
        fresh: () => callCore<MediaStream>('media.video', { sourceId: source.id, ref: v.ref }),
        wanted: () => !closed && video === el && el.isConnected,
        spin: () => {
          msg.innerHTML = '<span class="spin"></span>';
          box?.append(msg);
        },
        fail: (why) => {
          msg.innerHTML = `${icon('exclamationmark.triangle', 24)}<span>This video didn't load.</span><span class="tn-m-why">${esc(why)}</span><button type="button" class="btn alt" style="width:auto;margin:0" data-again>Try Again</button>`;
          box?.append(msg);
          msg.querySelector('[data-again]')?.addEventListener('click', () => void playVideo(index, true));
        },
        native: (st) =>
          upscaleOn()
            .then((upscale) => playNative({ ...nativeSrc(st), headers: st.headers ?? {}, startAt: el.currentTime, upscale, ...(st.retag ? { retag: true } : {}) }, { sourceId: source.id, postId: post.id, index, stream: st }))
            .then(() => undefined),
      });
      // A starving buffer pauses cleanly with the spinner (never a slow-motion picture), plays on at 3 s ahead; on the
      // top version, stalls that keep coming switch to the player's own pick.
      guardStarvation(el, {
        wanted: () => !closed && video === el && el.isConnected,
        onHold: () => {
          msg.innerHTML = '<span class="spin"></span>';
          box?.append(msg);
          watch.noteHold();
        },
        onResume: () => msg.remove(),
      });
      el.src = playSrc(s, pageUrl) ?? s.url;
      // The poster stays over the video until its first frame, then fades (no black frame, no jump).
      const poster = box.querySelector('img');
      if (poster) {
        const off = (): void => {
          poster.classList.add('is-gone');
          window.setTimeout(() => poster.remove(), 220);
        };
        el.addEventListener('playing', off, { once: true });
        el.addEventListener('seeked', () => el.readyState >= 2 && off(), { once: true });
      }
      el.addEventListener('loadedmetadata', () => learnAspect(source.id, post.id, index, el.videoWidth, el.videoHeight));
      el.addEventListener('resize', () => learnAspect(source.id, post.id, index, el.videoWidth, el.videoHeight));
      box.prepend(el);
      wireControls(box, el);
      if (!box.dataset.qinfo) {
        box.dataset.qinfo = '1';
        longPressInfo(box, () => (video && box?.contains(video) ? quality : null));
      }
      video = el;
      videoIndex = index;
      videoFrom = start;
      if (autoplay) {
        rescue.arm(8000);
        // Sound per the last choice; a system that wants a tap for sound plays it muted (the sound button shows it).
        void el.play().catch((err: unknown) => {
          if ((err as { name?: string }).name !== 'NotAllowedError' || el.muted) return void msg.remove();
          el.muted = true;
          void el.play().catch(() => msg.remove());
        });
      } else msg.remove();
    } catch (err) {
      if (closed || token !== playToken) return;
      msg.setAttribute('data-err', '');
      msg.innerHTML = `${icon(navigator.onLine ? 'exclamationmark.triangle' : 'wifi.slash', 24)}<b>${esc(errTitle(err))}</b><span>${esc(navigator.onLine ? errText(err) : 'Connect to the internet and try again.')}</span><div style="display:flex;gap:8px">${verifyHtml(err, source.id)}<button type="button" class="btn alt" style="width:auto;margin:0" data-again>Try Again</button></div>`;
      msg.querySelector('[data-again]')?.addEventListener('click', () => void playVideo(index, true));
    }
  }

  /** The inline player's controls: sound, full screen/exit, a thin timeline; tap = play/pause, double tap = seek. */
  function wireControls(box: HTMLElement, el: HTMLVideoElement): void {
    box.querySelector('.tn-m-pctl')?.remove();
    const bar = document.createElement('div');
    bar.className = 'tn-m-pctl';
    bar.innerHTML = `<button type="button" data-pmute aria-label="Sound"></button><span class="tn-m-pseek" data-pseekw><input type="range" min="0" max="1000" value="0" step="1" aria-label="Position" data-pseek></span><span class="t" data-ptime>0:00</span>${source.accountSave ? `<button type="button" data-xsave="${esc(`${source.id}|${post.id}`)}" data-xsize="18"></button>` : ''}<button type="button" data-plike aria-label="Like"></button><button type="button" data-psave aria-label="Save"></button><button type="button" data-pfull aria-label="Full screen">${icon('arrow.up.left.and.arrow.down.right', 18)}</button>`;
    box.append(bar);
    const mute = bar.querySelector('[data-pmute]') as HTMLButtonElement;
    const full = bar.querySelector('[data-pfull]') as HTMLButtonElement;
    for (const xb of bar.querySelectorAll<HTMLElement>('[data-xsave]')) drawAccount(xb);
    bar.querySelector('[data-psave]')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      saveBtn.click();
    });
    bar.querySelector('[data-plike]')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      likePost();
    });
    drawSave();
    drawLike();
    const range = bar.querySelector('[data-pseek]') as HTMLInputElement;
    const time = bar.querySelector('[data-ptime]') as HTMLElement;
    const drawMute = (): void => {
      mute.innerHTML = icon(el.muted ? 'speaker.slash.fill' : 'speaker.wave.2.fill', 18);
      mute.setAttribute('aria-label', el.muted ? 'Sound off' : 'Sound on');
    };
    const drawFull = (): void => {
      const on = box.classList.contains('is-full');
      full.innerHTML = icon(on ? 'arrow.down.right.and.arrow.up.left' : 'arrow.up.left.and.arrow.down.right', 18);
      full.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
    };
    drawMute();
    drawFull();
    el.addEventListener('volumechange', drawMute);
    let dragging = false;
    el.addEventListener('timeupdate', () => {
      if (dragging || !Number.isFinite(el.duration) || el.duration <= 0) return;
      range.value = String(Math.round((el.currentTime / el.duration) * 1000));
      time.textContent = `${formatDuration(el.currentTime)} / ${formatDuration(el.duration)}`;
    });
    // A starvation hold (starve-guard.ts) shows the spinner, not the paused state.
    el.addEventListener('pause', () => {
      if (!el.dataset.starveHold) box.classList.add('is-paused');
    });
    el.addEventListener('play', () => box.classList.remove('is-paused'));
    range.addEventListener('input', () => {
      dragging = true;
      if (!Number.isFinite(el.duration)) return;
      const t = (Number(range.value) / 1000) * el.duration;
      time.textContent = `${formatDuration(t)} / ${formatDuration(el.duration)}`;
      const rr = range.getBoundingClientRect();
      framePreview(bar, el).show(t, rr.left + (Number(range.value) / 1000) * rr.width);
    });
    range.addEventListener('change', () => {
      dragging = false;
      framePreview(bar, el).hide();
      if (Number.isFinite(el.duration)) el.currentTime = (Number(range.value) / 1000) * el.duration;
    });
    // The timeline's touch band (owner, 2026-12-11: grabbing it at the screen's edge swiped the app away): the line and
    // buttons sit 24 pt up (in full screen above the home-indicator inset); a 56 pt band (36 above the line, 20 below)
    // takes the touch anywhere along it, not only on the knob (the input itself takes none). Drag; let go to jump.
    const band = bar.querySelector('[data-pseekw]') as HTMLElement;
    let held = -1;
    const seekAt = (x: number): void => {
      const rr = range.getBoundingClientRect();
      range.value = String(Math.round(Math.max(0, Math.min(1, (x - rr.left) / Math.max(1, rr.width))) * 1000));
      range.dispatchEvent(new Event('input'));
    };
    band.addEventListener('pointerdown', (ev) => {
      if (!Number.isFinite(el.duration) || el.duration <= 0) return;
      ev.preventDefault();
      held = ev.pointerId;
      band.setPointerCapture(ev.pointerId);
      seekAt(ev.clientX);
    });
    band.addEventListener('pointermove', (ev) => {
      if (ev.pointerId === held) seekAt(ev.clientX);
    });
    band.addEventListener('pointerup', (ev) => {
      if (ev.pointerId !== held) return;
      held = -1;
      range.dispatchEvent(new Event('change'));
    });
    band.addEventListener('pointercancel', (ev) => {
      if (ev.pointerId !== held) return;
      held = -1;
      dragging = false;
      framePreview(bar, el).hide();
    });
    mute.addEventListener('click', (ev) => {
      ev.stopPropagation();
      el.muted = !el.muted;
      localStorage.setItem(FEED_MUTE_KEY, el.muted ? '1' : '0');
      drawMute();
    });
    full.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (box.classList.contains('is-full') || !/^https:/i.test(el.currentSrc)) {
        box.classList.toggle('is-full');
        drawFull();
        return;
      }
      // Full screen in the native player when it can sharpen (720p and below) or smooth (Smooth Motion, 30 fps and
      // below) the video (iOS 26+); it picks up where the page player was and hands the position back.
      void Promise.all([upscaleOn(), smoothMotionOn()]).then(([upscale, smooth]) => {
        if (!upscale && !smooth) {
          box.classList.toggle('is-full');
          drawFull();
          return;
        }
        const wasPlaying = !el.paused;
        el.pause();
        const wq = watches.get(el);
        void playNative({ url: el.currentSrc, headers: {}, startAt: el.currentTime, upscale, ...(currentQuality(el) ? { quality: currentQuality(el) } : {}) }, wq ? { sourceId: source.id, postId: post.id, index: Math.max(0, videoIndex), stream: wq.stream } : undefined)
          .then((r) => {
            if (r.position > 0) el.currentTime = r.position;
            if (wasPlaying) void el.play().catch(() => undefined);
          })
          .catch(() => {
            box.classList.add('is-full');
            drawFull();
            if (wasPlaying) void el.play().catch(() => undefined);
          });
      });
    });
    // Controls hide 3 s after the video starts; a tap away from the middle shows/hides them, the middle plays/pauses.
    let hideTimer = 0;
    const hideLater = (): void => {
      clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => {
        if (!el.paused && !dragging && el.isConnected) box.classList.add('is-bare');
      }, 3000);
    };
    el.addEventListener('play', hideLater);
    el.addEventListener('pause', () => {
      clearTimeout(hideTimer);
      box.classList.remove('is-bare');
    });
    const taps = seekTaps(
      (_t, x, y) => {
        if (!inMiddle(box, x, y)) {
          box.classList.toggle('is-bare');
          if (!box.classList.contains('is-bare') && !el.paused) hideLater();
          return;
        }
        if (el.paused) void el.play().catch(() => undefined);
        else el.pause();
      },
      () => (el.error ? null : el),
    );
    // One listener per player box (a retry wires a new video into the same box).
    playerTaps.set(box, (ev) => {
      if (!box.classList.contains('is-bare')) hideLater();
      if ((ev.target as Element).closest('button, input, [data-pseekw], .msg')) return;
      taps(ev);
    });
    if (!box.dataset.wired) {
      box.dataset.wired = '1';
      const b = box;
      b.addEventListener('click', (ev) => playerTaps.get(b)?.(ev));
      // In full screen a pinch picks Fill / Fit, like the reels.
      pinchFit(b, () => b.classList.contains('is-full'));
    }
    fitTall(el, box);
  }

  /**
   * A stream that needs request headers (e.g. a Referer) can't play in the page's <video>: it opens in the
   * native full-screen player (GalleryVideo.swift), which reports where it stopped for resume.
   */
  function nativeVideo(box: HTMLElement, msg: Element, s: MediaStream, index: number, autoplay: boolean, start: number): void {
    const poster = s.poster ?? detail?.videos[index]?.poster ?? detail?.cover;
    box.querySelector('img')?.remove();
    if (poster) {
      box.insertAdjacentHTML('afterbegin', relayOf(source) ? img(poster, '', relayOf(source)) : `<img src="${esc(poster)}" alt="" referrerpolicy="no-referrer">`);
      watchRelayed(box);
    }
    msg.innerHTML = `<button type="button" class="btn" style="width:auto;margin:0;display:flex;gap:8px;align-items:center" data-native-play>${icon('play.fill', 16)} Play</button>`;
    let from = start;
    let playing = false;
    const button = msg.querySelector<HTMLButtonElement>('[data-native-play]');
    const record = (r: { position: number; duration: number }): void => {
      if (index === 0 && r.position > 0 && Math.abs(r.position - start) >= WATCHED_S) saveAt(r.position, r.duration);
    };
    const play = (): void => {
      if (playing || closed) return;
      playing = true;
      if (button) button.disabled = true;
      // While it plays, the native player reports its position every few seconds (a kill mid-video keeps it).
      const sub = TachiNative.addListener('galleryVideoProgress', record).catch(() => null);
      void upscaleOn()
        .then((upscale) => playNative({ ...nativeSrc(s), headers: s.headers ?? {}, startAt: from, upscale, ...(s.retag ? { retag: true } : {}) }, { sourceId: source.id, postId: post.id, index, stream: s }))
        .then((r) => {
          from = resumeAt(r.position, r.duration);
          record(r);
        })
        .catch((err: unknown) => toast(/not implemented|unimplemented/i.test(errText(err)) ? 'Update the app to play this video.' : errText(err), true))
        .finally(() => {
          playing = false;
          if (button) button.disabled = false;
          void sub.then((h) => h?.remove());
        });
    };
    button?.addEventListener('click', play);
    if (autoplay && !closed) play();
  }

  const draw = (d: PostDetail): void => {
    const host = p.body.querySelector('[data-detail]') as HTMLElement;
    // People as chips; genres as picture cards (genre-card.ts), each the genre's newest post on this source.
    const people = d.groups.filter((g) => g.kind !== 'genre');
    const genres = d.groups.filter((g) => g.kind === 'genre');
    const on = (g: MediaGroupRef): boolean => d.following.includes(`${g.kind}|${g.id}`);
    const chips = `${people.length ? `<div class="tn-m-chips">${people.map((g) => `<button type="button" class="tn-m-chip${on(g) ? ' on' : ''}" data-group="${esc(g.kind)}|${esc(g.id)}">${esc(g.name)}</button>`).join('')}</div>` : ''}${
      genres.length ? `<div class="tn-m-genrow" data-post-genres>${genres.map((g) => genreCard({ name: g.name, sources: [{ sourceId: source.id, group: g }] }, { attrs: `data-group="${esc(g.kind)}|${esc(g.id)}"`, ...(on(g) ? { sub: 'Following' } : {}) })).join('')}</div>` : ''
    }`;
    // Several videos: one preview each (tap = watch it in the swipe feed, then swipe through the others).
    const vtile = (v: MediaPostDetail['videos'][number], i: number): string =>
      `<button type="button" class="tn-m-tile" data-vtile="${i}" aria-label="${esc(v.title || `Video ${i + 1}`)}">${img(v.poster ?? d.cover, '', relayOf(source))}${lengthOf(v) !== undefined ? `<span class="tn-m-meta"><span>${formatDuration(lengthOf(v) as number)}</span></span>` : `<span class="tn-m-badge">${icon('play.fill', 11)}</span>`}<span class="tn-m-cap">${esc(v.title || `Video ${i + 1}`)}</span></button>`;
    // Many clips: the first 60 now, the rest as you scroll (a 300-video post isn't 300 tiles at once).
    const vids =
      d.videos.length > 1
        ? `<div class="sec" style="padding-left:0">${d.videos.length} Videos</div><div class="tn-m-grid" data-vtiles>${d.videos.slice(0, PHOTO_PAGE).map(vtile).join('')}</div>${d.videos.length > PHOTO_PAGE ? '<div class="tn-m-more" data-vtiles-more></div>' : ''}`
        : '';
    const photos = d.photos.length
      ? `<div class="sec" style="padding-left:0">${d.photos.length} ${d.photos.length === 1 ? 'Photo' : 'Photos'}</div><div class="tn-m-grid g3" data-photos></div><div class="tn-m-more" data-photos-more></div>`
      : d.videos.length
        ? ''
        : emptyHtml('Nothing to Show', 'This post has no photos or videos the app can open.');
    // Who and what (people, genres) right under the title, then the clips, then the photos.
    host.innerHTML = `${chips}${vids}${photos}`;
    genreArt(host);
    const vgrid = host.querySelector<HTMLElement>('[data-vtiles]');
    const vmore = host.querySelector<HTMLElement>('[data-vtiles-more]');
    if (vgrid && vmore) {
      let vshown = PHOTO_PAGE;
      vidIO?.disconnect();
      vidIO = new IntersectionObserver(
        (es) => {
          if (!es.some((e) => e.isIntersecting)) return;
          vgrid.insertAdjacentHTML('beforeend', d.videos.slice(vshown, vshown + PHOTO_PAGE).map((v, j) => vtile(v, vshown + j)).join(''));
          vshown += PHOTO_PAGE;
          fadeIn(vgrid);
          if (vshown >= d.videos.length) {
            vidIO?.disconnect();
            vmore.remove();
          } else if (vidIO) {
            vidIO.unobserve(vmore);
            vidIO.observe(vmore);
          }
        },
        { root: p.body, rootMargin: '0px 0px 800px 0px' },
      );
      vidIO.observe(vmore);
    }
    // Big sets: the grid grows as you scroll (a 400-photo post must not load every photo at once). Tiles show the
    // site's thumbnail (or the photo, decoded at tile size); photos far off screen are unloaded again, like the viewer.
    const grid = host.querySelector<HTMLElement>('[data-photos]');
    const more = host.querySelector<HTMLElement>('[data-photos-more]');
    if (grid && more) {
      let shown = 0;
      const relay = relayOf(source);
      thumbIO?.disconnect();
      const tio = new IntersectionObserver(
        (es) => {
          for (const e of es) {
            const im = e.target as HTMLImageElement;
            if (e.isIntersecting) {
              const u = im.dataset.src;
              if (!u) continue;
              im.removeAttribute('data-src');
              if (relay && /^https:/i.test(u)) setImage(im, u, relay);
              else im.src = u;
            } else if (im.getAttribute('src') && !im.dataset.src) {
              // Far off screen: free the decoded picture (it loads again on the way back).
              im.dataset.src = im.dataset.u ?? '';
              im.removeAttribute('src');
              im.classList.remove('is-in');
            }
          }
        },
        { root: p.body, rootMargin: '200% 0px 200% 0px' },
      );
      thumbIO = tio;
      const phTile = (ph: MediaPhoto, i: number): string => {
        const u = ph.thumb ?? ph.url;
        // width/height: the shape is known before any byte arrives, and WebKit can decode at the tile's size.
        const wh = ph.width && ph.height ? ` width="${Math.round(ph.width)}" height="${Math.round(ph.height)}"` : '';
        return `<button type="button" class="tn-m-ph" data-photo="${i}" aria-label="Photo ${i + 1}"><img data-src="${esc(u)}" data-u="${esc(u)}" alt=""${wh} decoding="async" referrerpolicy="no-referrer"></button>`;
      };
      const addPhotos = (): void => {
        const next = d.photos.slice(shown, shown + PHOTO_PAGE);
        grid.insertAdjacentHTML('beforeend', next.map((ph, j) => phTile(ph, shown + j)).join(''));
        for (const im of [...grid.querySelectorAll<HTMLImageElement>('img[data-u]:not([data-w])')]) {
          im.dataset.w = '1';
          im.addEventListener('load', () => im.classList.add('is-in'));
          tio.observe(im);
        }
        shown += next.length;
        if (shown >= d.photos.length) {
          photoIO?.disconnect();
          more.remove();
        }
      };
      photoIO?.disconnect();
      photoIO = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && addPhotos(), { root: p.body, rootMargin: '0px 0px 800px 0px' });
      addPhotos();
      if (more.isConnected) photoIO.observe(more);
    }
    fadeIn(host);
  };

  const loadPost = async (): Promise<void> => {
    try {
      const d = await callCore<PostDetail>('media.post', { sourceId: source.id, postId: post.id });
      if (closed) return;
      detail = d;
      isSaved = d.saved === true;
      if (typeof d.liked === 'boolean') noteLiked(lk, d.liked);
      if (source.accountSave) {
        noteAccount(source, d);
        drawAccounts(`${source.id}|${post.id}`);
      }
      drawSave();
      if (!d.videos.length) p.body.querySelector('[data-player]')?.remove();
      draw(d);
      // One tap to watch: a post with a video plays it as the page opens (a restored screen waits for a tap).
      if (d.videos.length) void playVideo(0, opts.autoplay ?? true, opts.startAt);
      // Photos: the viewer's script loads while the page is read (a tap on a photo opens it at once).
      if (d.photos.length) eroPlayerScript.prefetch(400);
    } catch (err) {
      if (closed) return;
      p.body.querySelector('[data-player]')?.remove();
      const box = p.body.querySelector('[data-detail]') as HTMLElement;
      box.innerHTML = errBox(err, source.id);
      box.querySelector('[data-retry]')?.addEventListener('click', () => {
        box.innerHTML = '<div class="tn-m-grid g3">' + '<span class="tn-m-ph skel"></span>'.repeat(9) + '</div>';
        void loadPost();
      });
    }
  };
  void loadPost();

  p.body.addEventListener('click', (ev) => {
    const t = ev.target as Element;
    const ph = t.closest<HTMLElement>('[data-photo]');
    if (ph && detail) {
      if (!tapOk()) return;
      video?.pause();
      openViewer(detail.photos, Number(ph.dataset.photo), relayOf(source));
      return;
    }
    const vt = t.closest<HTMLElement>('[data-vtile]');
    if (vt && detail) {
      if (!tapOk()) return;
      video?.pause();
      const d = detail;
      const one = d.videos.map((v, i): FeedPost => ({ ...post, title: v.title || `${d.title} · Video ${i + 1}`, cover: v.poster ?? d.cover ?? post.cover, hasVideo: true, videoIndex: i, durationSec: v.durationSec }));
      openFeed(source, d.title, () => Promise.resolve({ items: [], hasNext: false }), { posts: one, index: Number(vt.dataset.vtile), nextPage: 1, hasNext: false });
      return;
    }
    const g = t.closest<HTMLElement>('[data-group]');
    if (g && detail) {
      const ref = detail.groups.find((x) => `${x.kind}|${x.id}` === g.dataset.group);
      if (ref && tapOk()) {
        video?.pause();
        openGroup(source, ref);
      }
    }
  });
  return p;
}

// ---------------------------------------------------------------------------------------------------------------
// Photo viewer

/** The photo viewer (one full-width column; ero-player chunk, src/ui/ero-player/viewer.ts): loaded as a post opens. */
export function openViewer(photos: MediaPhoto[], start: number, relay?: string): void {
  void eroPlayerScript.load().then((ui) => ui.openViewer(photos, start, relay), (err: unknown) => toast(errText(err), true));
}

// ---------------------------------------------------------------------------------------------------------------
// Universal genre search: every gallery source's genres merged by name; one genre shows a row per source.

/** Genre lists changed (a merge or split): open Genres screens reload. */
const GENRES_CHANGED = 'tn-media-genres-changed';

/** media.genres as the core answers it. */
interface GenrePayload {
  genres: GenreEntry[];
  categories?: GenreEntry[];
  sources: string[];
  failed: string[];
  version?: string;
  unchanged?: true;
}
/**
 * The genre list for this app run (Genres and Search All share it): a 15,000-genre list is megabytes over the
 * bridge, so it is fetched once; only Refresh, a merge/split or a source change fetches it again.
 */
let genreCache: Promise<GenrePayload> | null = null;
/** The last list received (kept across invalidations: its version lets the core answer "unchanged"). */
let genreHeld: GenrePayload | null = null;
/** Every genre (the Genres screen's list), for Your Taste's genre cards. */
export const genreEntries = (): Promise<GenreEntry[]> => genrePayload().then((r) => r.genres);

function genrePayload(refresh = false): Promise<GenrePayload> {
  if (refresh || !genreCache) {
    const since = !refresh && genreHeld?.version ? genreHeld.version : undefined;
    const next = callCore<GenrePayload>('media.genres', { compact: true, ...(refresh ? { refresh: true } : {}), ...(since ? { since } : {}) }).then((r) => {
      if (r.unchanged && genreHeld) return genreHeld;
      // Compact: categories name their genres by key; one map turns them into the members the screens read.
      const byKey = new Map(r.genres.map((g) => [g.key, g]));
      for (const c of r.categories ?? []) {
        if (!c.members && c.memberKeys) c.members = c.memberKeys.map((k) => byKey.get(k)).filter((g): g is GenreEntry => g !== undefined);
      }
      genreHeld = r;
      return r;
    });
    genreCache = next;
    next.catch(() => {
      if (genreCache === next) genreCache = null;
    });
  }
  return genreCache;
}
window.addEventListener(GENRES_CHANGED, () => (genreCache = null));
window.addEventListener(MEDIA_SOURCES_CHANGED, () => (genreCache = null));

/** Genres sorted into the screen's buckets once per list (search then only filters; no sort or lower-casing per key). */
interface GenreRow {
  g: GenreEntry;
  /** name + aliases, lower case, for "includes" search. */
  hay: string;
}
interface GenreBuckets {
  everywhere: GenreRow[];
  several: GenreRow[];
  single: GenreRow[];
}
const genreBuckets = new WeakMap<GenreEntry[], GenreBuckets>();
function bucketsOf(all: GenreEntry[], sourceCount: number): GenreBuckets {
  const hit = genreBuckets.get(all);
  if (hit) return hit;
  const b: GenreBuckets = { everywhere: [], several: [], single: [] };
  for (const g of all) {
    const row = { g, hay: [g.name, ...(g.aka ?? [])].join('\n').toLowerCase() };
    if (sourceCount > 1 && g.sources.length >= sourceCount) b.everywhere.push(row);
    else if (g.sources.length > 1) b.several.push(row);
    else b.single.push(row);
  }
  const coll = new Intl.Collator();
  b.single.sort((x, y) => coll.compare(x.g.name, y.g.name));
  genreBuckets.set(all, b);
  return b;
}
/** Chips drawn per bucket at first; "Show More" adds this many more. */
const GENRE_CAP = 300;

/** Genres across every source; with `pick`, a picker that merges the given genre into the tapped one. */
export function openGenres(pick?: GenreEntry): Panel {
  ensureStyle();
  const p = mediaPanel(pick ? `Merge “${pick.name}” Into…` : 'Genres', 'media-genres', pick ? undefined : { t: 'genres' });
  let all: GenreEntry[] = [];
  let cats: GenreEntry[] = [];
  let failedNames: string[] = [];
  let sourceCount = 0;
  let query = '';
  if (!pick) p.right.innerHTML = `<button type="button" data-act="refresh" aria-label="Refresh genres">${icon('arrow.clockwise', 20)}</button>`;
  const reload = (): void => void load(false);
  window.addEventListener(GENRES_CHANGED, reload);
  p.onClose(() => window.removeEventListener(GENRES_CHANGED, reload));

  const chip = (g: GenreEntry): string => {
    const sub = g.sources.length > 1 ? `${g.sources.length} sources` : undefined;
    return genreCard(g, { attrs: `data-genre="${esc(g.key)}"`, ...(sub ? { sub } : {}), label: `${g.name}, genre${sub ? `, ${sub}` : ''}${g.aka?.length ? `, also ${g.aka.join(', ')}` : ''}` });
  };
  /** Each bucket's matching genres (for "Show More") and how many are drawn. */
  const drawn = new Map<string, { rows: GenreRow[]; n: number }>();
  const block = (id: string, title: string, rows: GenreRow[]): string => {
    if (!rows.length) return '';
    const n = Math.min(rows.length, GENRE_CAP);
    drawn.set(id, { rows, n });
    return `<div class="sec" style="padding-left:0;margin-top:14px">${esc(title)}</div><div class="tn-m-gens" data-gb="${id}">${rows
      .slice(0, n)
      .map((r) => chip(r.g))
      .join('')}</div>${rows.length > n ? `<button type="button" class="link" data-gmore="${id}" style="margin-top:8px">Show More (${rows.length - n} more)</button>` : ''}`;
  };
  const showMore = (id: string): void => {
    const d = drawn.get(id);
    const box = p.body.querySelector<HTMLElement>(`[data-gb="${id}"]`);
    const btn = p.body.querySelector<HTMLElement>(`[data-gmore="${id}"]`);
    if (!d || !box) return;
    const add = d.rows.slice(d.n, d.n + GENRE_CAP);
    box.insertAdjacentHTML('beforeend', add.map((r) => chip(r.g)).join(''));
    genreArt(box);
    d.n += add.length;
    if (!btn) return;
    if (d.n >= d.rows.length) btn.remove();
    else btn.textContent = `Show More (${d.rows.length - d.n} more)`;
  };

  const draw = (): void => {
    const host = p.body.querySelector<HTMLElement>('[data-genres]');
    if (!host) return;
    const q = query.toLowerCase();
    const b = bucketsOf(all, sourceCount);
    const keep = (rows: GenreRow[]): GenreRow[] => (q || pick ? rows.filter((r) => (!pick || r.g.key !== pick.key) && (!q || r.hay.includes(q))) : rows);
    // Shared genres first (they search the most sources at once), then the long tail A–Z (at most GENRE_CAP chips
    // per group at first: 15,000 chips in one go froze the screen).
    const everywhere = keep(b.everywhere);
    const several = keep(b.several);
    const single = keep(b.single);
    const anyShown = everywhere.length + several.length + single.length > 0;
    drawn.clear();
    // Categories first (about 30 umbrella tags over every source); never offered as a merge target.
    const catShown = pick ? [] : q ? cats.filter((c) => c.name.toLowerCase().includes(q)) : cats;
    const catHtml = catShown.length
      ? `<div class="sec" style="padding-left:0;margin-top:14px">Categories (${catShown.length})</div><div class="tn-m-gens is-2">${catShown
          .map((c) => genreCard(c, { attrs: `data-cat="${esc(c.key)}"`, sub: `${c.members?.length ?? 0} genres · ${c.sources.length} ${c.sources.length === 1 ? 'source' : 'sources'}` }))
          .join('')}</div>`
      : '';
    host.innerHTML = anyShown || catShown.length
      ? `${catHtml}${block('every', `On Every Source (${everywhere.length})`, everywhere)}${block('several', `On Several Sources (${several.length})`, several)}${block('one', `On One Source (${single.length})`, single)}`
      : emptyHtml('No Genres', q ? `No genre matches "${query}".` : 'None of your gallery sources list genres yet.');
    genreArt(host);
    const note = p.body.querySelector('[data-failed]') as HTMLElement;
    note.textContent = failedNames.length ? `Couldn't load genres from ${failedNames.join(', ')}.` : '';
  };

  const load = async (refresh: boolean): Promise<void> => {
    p.body.innerHTML = `<div class="tn-m-search"><div class="search tn-m-sfield" role="search"><div class="search-box">${icon('magnifyingglass', 16, 'search-icon')}<input type="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="Search genres" placeholder="Search genres" value="${esc(query)}" data-search></div></div></div><p class="note" style="padding-left:0" data-failed></p><div data-genres><div class="tn-m-gens">${genreCardSkels(12)}</div></div>`;
    try {
      if (sources === null) await refreshMediaSources();
      const r = await genrePayload(refresh);
      all = r.genres;
      cats = r.categories ?? [];
      sourceCount = r.sources.length;
      failedNames = r.failed.map((id) => sources?.find((s) => s.id === id)?.name ?? id);
      draw();
    } catch (err) {
      const host = p.body.querySelector('[data-genres]') as HTMLElement;
      host.innerHTML = errBox(err, undefined);
      host.querySelector('[data-retry]')?.addEventListener('click', () => void load(false));
    }
  };

  p.right.addEventListener('click', (ev) => {
    if ((ev.target as Element).closest('[data-act="refresh"]')) void load(true);
  });
  // Typing filters after a short pause (every key redrawing thousands of chips stalled the keyboard).
  let typing = 0;
  p.body.addEventListener('input', (ev) => {
    const input = (ev.target as Element).closest<HTMLInputElement>('[data-search]');
    if (!input) return;
    clearTimeout(typing);
    typing = window.setTimeout(() => {
      if (input.value.trim() === query) return;
      query = input.value.trim();
      draw();
    }, 120);
  });
  p.onClose(() => clearTimeout(typing));
  p.body.addEventListener('click', (ev) => {
    const gm = (ev.target as Element).closest<HTMLElement>('[data-gmore]');
    if (gm) {
      showMore(gm.dataset.gmore ?? '');
      return;
    }
    const cb = (ev.target as Element).closest<HTMLElement>('[data-cat]');
    const cat = cb && cats.find((x) => x.key === cb.dataset.cat);
    if (cat) {
      if (tapOk()) openGenre(cat);
      return;
    }
    const b = (ev.target as Element).closest<HTMLElement>('[data-genre]');
    const g = b ? all.find((x) => x.key === b.dataset.genre) : undefined;
    if (!g || !tapOk()) return;
    if (!pick) {
      openGenre(g);
      return;
    }
    void (async () => {
      if (!(await confirmStep(`Merge “${pick.name}” into “${g.name}”?`, `They show as one genre, ${g.name}, from now on. You can split them again from ${g.name}’s menu.`, 'Merge'))) return;
      try {
        await callCore('media.genreMerge', { from: pick.key, into: g.key });
        p.close();
        window.dispatchEvent(new CustomEvent(GENRES_CHANGED, { detail: { from: pick.key, into: g.key } }));
        toast(`Merged into ${g.name}`);
      } catch (err) {
        toast(errText(err), true);
      }
    })();
  });
  void load(false);
  return p;
}

export function openGenre(genre: GenreEntry, start?: PostFilter): Panel {
  ensureStyle();
  // A category's genres aren't kept in the saved screen stack (hundreds of entries): it reopens without the chips.
  const { members: _m, ...savable } = genre;
  const p = mediaPanel(genre.name, 'media-genre', { t: 'genre', genre: savable });
  const isCat = genre.key.startsWith('cat:');
  let filter: PostFilter = start ?? 'all';
  let gen = 0;
  // Merged away (into another genre): this screen's genre no longer exists, so it closes.
  const onMerged = (ev: Event): void => {
    if ((ev as CustomEvent<{ from?: string }>).detail?.from === genre.key) p.close();
  };
  window.addEventListener(GENRES_CHANGED, onMerged);
  p.onClose(() => window.removeEventListener(GENRES_CHANGED, onMerged));
  if (!isCat) p.right.innerHTML = `<button type="button" data-act="menu" aria-label="More">${icon('ellipsis.circle', 22)}</button>`;
  p.right.querySelector('[data-act="menu"]')?.addEventListener('click', () => {
    void (async () => {
      let mergedIn: string[] = [];
      try {
        mergedIn = await callCore<string[]>('media.genreMerged', { key: genre.key });
      } catch {
        // menu still offers Merge
      }
      const actions = [{ title: 'Merge Into Another Genre…' }, ...(mergedIn.length ? [{ title: `Split Merged Genres (${mergedIn.length})` }] : []), { title: 'Hide This Genre', destructive: true }];
      const choice = await actionSheet({ title: genre.name, ...(genre.aka?.length ? { message: `Also: ${genre.aka.join(', ')}` } : {}), actions, cancel: 'Cancel' });
      if (choice === actions.length - 1) {
        const first = genre.sources[0];
        if (await hideGroup(first?.sourceId ?? '', { kind: 'genre', id: first?.group.id ?? genre.key, name: genre.name }, true)) {
          window.dispatchEvent(new CustomEvent(GENRES_CHANGED, { detail: {} }));
          p.close();
        }
        return;
      }
      if (choice === 0) {
        if (tapOk()) openGenres(genre);
      } else if (choice === 1) {
        if (!(await confirmStep('Split Merged Genres?', `Genres you merged into ${genre.name} show on their own again.`, 'Split'))) return;
        try {
          await callCore('media.genreMerge', { from: genre.key, into: null });
          window.dispatchEvent(new CustomEvent(GENRES_CHANGED, { detail: {} }));
          toast('Split back out');
        } catch (err) {
          toast(errText(err), true);
        }
      }
    })();
  });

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
        ['both', 'Both'],
      ] as const
    )
      .map(([f, label]) => `<button type="button" class="tn-m-chip${f === filter ? ' on' : ''}" data-filter="${f}" role="tab" aria-selected="${f === filter}">${label}</button>`)
      .join('')}</div>`;
    // A category: its genres as chips (most sources first), each opening that genre across every source.
    const members = (genre.members ?? []).slice().sort((a, b) => b.sources.length - a.sources.length || a.name.localeCompare(b.name));
    const memberHtml = members.length
      ? `<div class="tn-m-genrow" data-members>${members
          .slice(0, 40)
          .map((m) => genreCard(m, { attrs: `data-member="${esc(m.key)}"`, ...(m.sources.length > 1 ? { sub: `${m.sources.length} sources` } : {}) }))
          .join('')}</div>`
      : '';
    const gwatch = withIt.length ? `<button type="button" class="tn-m-wbtn" data-gwatch aria-label="Watch videos, swipe feed">${icon('play.fill', 14)}Watch</button>` : '';
    p.body.innerHTML = `<div style="display:flex;align-items:flex-end;gap:8px"><div class="tn-m-chipwrap" style="flex:1;min-width:0">${chips}</div>${gwatch}</div>${memberHtml}${withIt
      .map(
        (x, i) =>
          `<section data-row="${i}"><div class="sec" style="display:flex;justify-content:space-between;align-items:center;padding-left:0;padding-right:0">${esc(x.source.name)}<button type="button" class="link" data-all="${i}">See All</button></div><div class="tn-m-shelf">${'<span class="tn-m-tile skel"></span>'.repeat(4)}</div></section>`,
      )
      .join('')}${without.length ? `<p class="note" style="padding-left:0;margin-top:18px">Not on ${esc(without.map((s) => s.name).join(', '))}.</p>` : ''}`;
    genreArt(p.body);
    withIt.forEach((x, i) => {
      const section = p.body.querySelector(`[data-row="${i}"]`) as HTMLElement;
      const shelf = section.querySelector('.tn-m-shelf') as HTMLElement;
      const posts = new Map<string, MediaPost>();
      const rowFilter = filter;
      const plain: FeedLoader = (page) => callCore<MediaPage<MediaPost>>('media.groupPosts', { sourceId: x.source.id, group: x.group, page, filter: rowFilter });
      // A chip: the core's list over the site's pages (no per-page checking here), read on as the feed is swiped.
      const deep =
        !deepMissing && rowFilter !== 'all'
          ? deepList(
              { list: 'group', sourceId: x.source.id, group: { kind: x.group.kind, id: x.group.id, name: x.group.name }, filter: rowFilter, filters: { type: rowFilter }, lane: `genre:${genre.key}:${x.source.id}:${rowFilter}` },
              plain,
              () => gen === mine && section.isConnected,
              2,
            )
          : null;
      wireGrid(section, { source: x.source, posts, feed: () => ({ title: `${genre.name} · ${x.source.name}`, load: deep?.load ?? plain, nextPage: 2, hasNext: true, chip: rowFilter }) }, new Map());
      section.querySelector('[data-all]')?.addEventListener('click', () => {
        if (tapOk()) openGroup(x.source, { ...x.group, ...(x.count !== undefined ? { count: x.count } : {}) });
      });
      void (deep ? deep.load(1) : plain(1))
        .then((res) => {
          if (gen !== mine) return;
          shelf.innerHTML = res.items.length
            ? res.items.map((post) => (posts.set(post.id, post), postTile(post, undefined, x.source))).join('')
            : `<p class="note" style="padding-left:0">None here${filter === 'all' ? '' : ' of this kind'}.</p>`;
          fadeIn(shelf);
        })
        .catch((err: unknown) => {
          if (gen !== mine) return;
          shelf.innerHTML = errBox(err, x.source.id, true);
          shelf.querySelector('[data-retry]')?.addEventListener('click', render);
        });
    });
  };
  p.body.addEventListener('click', (ev) => {
    const mb = (ev.target as Element).closest<HTMLElement>('[data-member]');
    const m = mb && genre.members?.find((x) => x.key === mb.dataset.member);
    if (m) {
      if (tapOk()) openGenre(m);
      return;
    }
    if ((ev.target as Element).closest('[data-gwatch]')) {
      if (!tapOk()) return;
      const list = sources ?? [];
      const parts = genre.sources
        .map((x) => ({ x, source: list.find((s) => s.id === x.sourceId) }))
        .filter((y): y is { x: (typeof genre.sources)[number]; source: MediaSourceInfo } => !!y.source)
        .map(({ x, source }) => ({ source, load: (page: number) => callCore<MediaPage<MediaPost>>('media.groupPosts', { sourceId: source.id, group: x.group, page, filter: 'video' }) }));
      openMixedFeed(genre.name, parts);
      return;
    }
    const f = (ev.target as Element).closest<HTMLElement>('[data-filter]');
    if (!f || f.dataset.filter === filter) return;
    filter = f.dataset.filter as PostFilter;
    render();
  });
  p.onClose(() => (gen = -1));
  render();
  return p;
}


// ---------------------------------------------------------------------------------------------------------------
// Watch: a full-screen vertical swipe feed of a list's videos (swipe up = next, autoplay, tap = pause)

const FEED_MUTE_KEY = 'tachinovel.v2.feedMuted';
/** Slides in the page around the one on screen (each side): the rest of a long feed is data only. */
const FEED_WINDOW = 3;
/** Playable addresses resolved this session (post + video lookups), per source|post|video; site links expire, so 10 min. */
const RESOLVED_TTL_MS = 10 * 60_000;
const resolved = new Map<string, { at: number; s: MediaStream }>();
function resolvedGet(k: string): MediaStream | undefined {
  const e = resolved.get(k);
  if (e && Date.now() - e.at < RESOLVED_TTL_MS) return e.s;
  resolved.delete(k);
  return undefined;
}
function resolvedPut(k: string, st: MediaStream): void {
  resolved.delete(k);
  resolved.set(k, { at: Date.now(), s: st });
  if (resolved.size > 400) resolved.delete(resolved.keys().next().value as string);
}
/** Slow network: the browser says so (Save Data, 2G/3G), or the last two reels each took over 1.5 s to start. */
const startTimes: number[] = [];
/** Seconds the reel on screen must have buffered ahead before its neighbours start buffering. */
const WARM_AHEAD_S = 8;
/** Longest a playing reel without buffer info keeps its neighbours waiting (ms). */
const WARM_MAX_WAIT_MS = 4000;
function slowNet(): boolean {
  const c = (navigator as Navigator & { connection?: { effectiveType?: string; saveData?: boolean } }).connection;
  if (c && (c.saveData === true || /(^|-)2g$|^3g$/.test(c.effectiveType ?? ''))) return true;
  return startTimes.length >= 2 && startTimes.slice(-2).every((t) => t > 1500);
}
/** Videos added to a feed per page at most (the rest of a huge page waits for the next "more"). */
const FEED_PAGE = 200;
/** The post player's tap handler, per player box (replaced when a retry wires a new video in). */
const playerTaps = new WeakMap<HTMLElement, (ev: MouseEvent) => void>();

type FeedLoader = (page: number) => Promise<MediaPage<MediaPost>>;

/**
 * Taps on a playing video: one tap = onSingle (after a short wait), a double tap on the left half = back 15 s,
 * on the right half = forward 15 s (a bubble shows which). Returns a click handler.
 */
/** Whether a tap is in the middle of `box` (the play/pause spot); taps elsewhere show or hide the controls. */
function inMiddle(box: Element, x: number, y: number): boolean {
  const r = box.getBoundingClientRect();
  return Math.abs(x - (r.left + r.width / 2)) < r.width * 0.2 && Math.abs(y - (r.top + r.height / 2)) < r.height * 0.2;
}

/** Slow network, reels open: thumbnails still loading in the screens under the feed wait behind the next reel. */
function lowerGridImages(): void {
  for (const im of document.querySelectorAll<HTMLImageElement>('.tn-m-grid img, .tn-m-row img')) if (!im.complete) im.setAttribute('fetchpriority', 'low');
}

/**
 * Full-screen picture (native/video-fit.ts, app-wide; ERO setting "Full-Screen Videos" and a pinch): 'fill' (the
 * default: the whole screen, like Netflix; a frame of the other orientation keeps its bars unless pinched out again)
 * or 'fit' (whole video, unless filling crops at most FIT_MAX_CROP).
 */
type ReelsFit = VideoFit;
/** A second pinch out in Fill, for this session, per orientation: fill even a frame of the other orientation. */
const fillForced: { portrait?: boolean; landscape?: boolean } = {};
const orientation = (): 'portrait' | 'landscape' => (window.innerHeight >= window.innerWidth ? 'portrait' : 'landscape');
export function reelsFitSetting(): ReelsFit {
  return videoFit();
}
/** The ERO setting changed: it applies at once, and drops any forced fill of this session. */
export function setReelsFit(v: ReelsFit): void {
  delete fillForced.portrait;
  delete fillForced.landscape;
  setVideoFit(v);
  refitAll();
}
/** Boxes laid out by fitTall, with the shapes known so far (poster, video). */
const fitBoxes = new Map<HTMLElement, { poster?: [number, number]; video?: [number, number]; guess?: [number, number] }>();
let fitWired = false;
/**
 * A box's fill classes: `fill-vid` (the video fills the screen) only from the video's own size, never the poster's;
 * `fill-img` (the poster fills) from the video's size once known, else the poster's own. Both follow the app-wide
 * Fill / Fit choice (shouldFill: in Fill a frame of the other orientation keeps its bars unless pinched out again).
 */
function applyFit(box: HTMLElement): void {
  const s = fitBoxes.get(box);
  if (!s) return;
  const mode = videoFit();
  const forced = fillForced[orientation()] === true;
  const fits = (wh: [number, number] | undefined): boolean => !!wh && shouldFill(mode, wh[0], wh[1], window.innerWidth, window.innerHeight, forced);
  box.classList.toggle('fill-vid', s.video ? fits(s.video) : s.guess ? fits(s.guess) : mode === 'fill');
  // Locked (on screen, see lockFit): the poster keeps its place; only the video's own fill follows its real size.
  if (box.dataset.arLock !== '2') box.classList.toggle('fill-img', fits(s.video ?? s.guess ?? s.poster));
}
/**
 * The shape a box takes before anything has loaded: the video's learned shape, its stream's, or its source's usual
 * (aspect.ts). The poster then fills that frame instead of setting its own shape.
 */
function fitGuess(box: HTMLElement, ar: number | undefined): void {
  if (!ar) return;
  const s = fitBoxes.get(box) ?? {};
  fitBoxes.set(box, s);
  if (s.video) return;
  s.guess = [ar, 1];
  box.style.setProperty('--ar', ar.toFixed(5));
  box.classList.add('has-ar');
  applyFit(box);
}
/**
 * A reel on screen keeps its frame (owner: "it reformats"): a video whose real shape arrives after this only fits
 * inside the frame (bars), never resizes it. Its shape is learned, so the next time the frame is right from the start.
 */
function lockFit(box: HTMLElement): void {
  if (!box.dataset.arLock) box.dataset.arLock = '1';
}
/**
 * Whether a held frame (shape `held`) still shows a video of shape `real` at the size its own frame would give: it
 * fills the slide anyway, or its own frame fits inside the held one. Otherwise (a tall video in a wide frame) the
 * picture would shrink, so the frame takes the video's shape once.
 */
function holdsFrame(box: HTMLElement, held: number, real: number, s: { video?: [number, number] }): boolean {
  if (s.video && shouldFill(videoFit(), s.video[0], s.video[1], window.innerWidth, window.innerHeight, fillForced[orientation()] === true)) return true;
  const W = box.clientWidth;
  const H = box.clientHeight;
  if (!W || !H) return true;
  const fit = (ar: number): [number, number] => (ar < W / H ? [H * ar, H] : [W, W / ar]);
  const [hw, hh] = fit(held);
  const [rw, rh] = fit(real);
  return hw + 1 >= rw && hh + 1 >= rh;
}
function refitAll(): void {
  for (const [box, s] of [...fitBoxes]) {
    if (!box.isConnected) fitBoxes.delete(box);
    else {
      // Turned or pinched: everything is laid out again anyway, so a held frame takes the video's real shape now.
      if (box.dataset.arLock === '2' && s.video) {
        box.dataset.arLock = '1';
        box.style.setProperty('--ar', (s.video[0] / s.video[1]).toFixed(5));
      }
      applyFit(box);
    }
  }
}
/**
 * Gives `box` the media's shape (--ar, has-ar): a feed slide lays its poster and its video out in that same box, so
 * nothing jumps when the video starts, and both use contain inside it (the poster's shape never crops the video).
 * The video's own size wins once known: it is read on every event that may bring or change it (WebKit reports 0×0 at
 * loadedmetadata for some streams and fills it in later with `resize`; a quality switch changes it mid-stream).
 * Fill/fit classes follow (applyFit), recomputed on rotation and resize.
 */
function fitTall(media: HTMLVideoElement | HTMLImageElement, box: HTMLElement, learn?: [sourceId: string, postId: string, index: number]): void {
  if (!fitWired) {
    fitWired = true;
    window.addEventListener('resize', refitAll);
    window.addEventListener('orientationchange', refitAll);
    // Another player (native, anime) or the setting changed the choice.
    window.addEventListener(VIDEO_FIT_CHANGED, refitAll);
  }
  const s = fitBoxes.get(box) ?? {};
  fitBoxes.set(box, s);
  const set = (w: number, h: number, fromVideo: boolean): void => {
    if (!(w > 0 && h > 0)) return;
    if (fromVideo) {
      if (s.video?.[0] === w && s.video[1] === h) return;
      s.video = [w, h];
      box.dataset.arv = '1';
      if (learn) learnAspect(learn[0], learn[1], learn[2], w, h);
      const cur = Number(box.style.getPropertyValue('--ar'));
      if (box.dataset.arLock && box.classList.contains('has-ar') && Math.abs(cur - w / h) > 0.02 && holdsFrame(box, cur, w / h, s)) {
        // On screen with another shape that shows whole and full size inside the frame: the frame stays.
        box.dataset.arLock = '2';
        applyFit(box);
        return;
      }
    } else {
      s.poster = [w, h];
      if (s.video || s.guess) {
        applyFit(box);
        return;
      }
    }
    box.style.setProperty('--ar', (w / h).toFixed(5));
    box.classList.add('has-ar');
    applyFit(box);
  };
  if (media instanceof HTMLVideoElement) {
    const read = (): void => set(media.videoWidth, media.videoHeight, true);
    for (const ev of ['loadedmetadata', 'resize', 'loadeddata', 'playing', 'canplay']) media.addEventListener(ev, read);
    if (media.readyState >= 1) read();
    return;
  }
  const read = (): void => set(media.naturalWidth, media.naturalHeight, false);
  media.addEventListener('load', read);
  if (media.complete) read();
}

/**
 * Pinch on the reels (or the full-screen player): out = Fill, in = Fit, remembered app-wide (every player, native
 * ones too), with a small toast. A second pinch out while already in Fill fills even a frame of the other orientation
 * (this session, this orientation). iOS sends gesture events (with the scale); other touch screens two-finger touches.
 */
function pinchFit(el: HTMLElement, when: () => boolean = () => true): void {
  const pick = (scale: number): void => {
    if (!when()) return;
    const v = fitFromPinch(scale);
    if (!v) return;
    if (v === 'fill' && videoFit() === 'fill') fillForced[orientation()] = true;
    if (v === 'fit') fillForced[orientation()] = false;
    setVideoFit(v);
    refitAll();
    haptic();
    toast(v === 'fill' ? 'Fill' : 'Fit');
  };
  const stop = (ev: Event): void => ev.preventDefault();
  el.addEventListener('gesturestart', stop);
  el.addEventListener('gesturechange', stop);
  el.addEventListener('gestureend', (ev) => {
    ev.preventDefault();
    pick((ev as Event & { scale?: number }).scale ?? 1);
  });
  let d0 = 0;
  let d1 = 0;
  const dist = (t: TouchList): number => Math.hypot((t[0]?.clientX ?? 0) - (t[1]?.clientX ?? 0), (t[0]?.clientY ?? 0) - (t[1]?.clientY ?? 0));
  el.addEventListener(
    'touchstart',
    (ev) => {
      if (ev.touches.length === 2) d0 = d1 = dist(ev.touches);
    },
    { passive: true },
  );
  el.addEventListener(
    'touchmove',
    (ev) => {
      if (ev.touches.length !== 2 || !d0) return;
      d1 = dist(ev.touches);
      ev.preventDefault();
    },
    { passive: false },
  );
  el.addEventListener(
    'touchend',
    (ev) => {
      if (!d0 || ev.touches.length > 1) return;
      // iOS also sends gesture events for the same pinch: those decide there.
      if (!('ongesturestart' in window)) pick(d1 / d0);
      d0 = d1 = 0;
    },
    { passive: true },
  );
}

type FramePreview = { show(t: number, x: number): void; hide(): void };
const framePreviews = new WeakMap<HTMLVideoElement, FramePreview>();

/**
 * A small window over a timeline showing the frame at the time being dragged to: a second, muted copy of the
 * video seeks behind the scenes (made on first drag, kept while its video is on screen; dropPreview frees it).
 */
function framePreview(host: HTMLElement, main: HTMLVideoElement): FramePreview {
  const known = framePreviews.get(main);
  if (known) return known;
  let box: HTMLElement | null = null;
  let pv: HTMLVideoElement | null = null;
  let ready = false;
  let busy = false;
  let want = -1;
  let guard = 0;
  const seek = (): void => {
    if (!pv || !ready || busy || want < 0) return;
    busy = true;
    const t = want;
    want = -1;
    clearTimeout(guard);
    guard = window.setTimeout(() => {
      busy = false; // a seek that never reports back must not freeze the preview
      seek();
    }, 1200);
    if (typeof pv.fastSeek === 'function') pv.fastSeek(t);
    else pv.currentTime = t;
  };
  const make = (): HTMLElement => {
    const b = document.createElement('div');
    b.className = 'tn-m-fprev';
    if (main.videoWidth > main.videoHeight) b.classList.add('is-wide');
    if (main.videoWidth && main.videoHeight) b.style.aspectRatio = `${main.videoWidth}/${main.videoHeight}`;
    b.innerHTML = '<span></span>';
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.setAttribute('playsinline', '');
    v.disablePictureInPicture = true;
    v.preload = 'auto';
    v.addEventListener('loadedmetadata', () => {
      ready = true;
      seek();
    }, { once: true });
    v.addEventListener('seeked', () => {
      busy = false;
      clearTimeout(guard);
      seek();
    });
    const previewUrl = main.currentSrc || main.src;
    corsForLocal(v, previewUrl);
    v.src = previewUrl;
    b.prepend(v);
    // iOS draws a paused video's frames only once it has played: start and stop it straight away (muted).
    void v.play().then(() => v.pause()).catch(() => undefined);
    pv = v;
    ready = false;
    busy = false;
    return b;
  };
  const fp: FramePreview = {
    show(t, x) {
      if (!box || !box.isConnected) {
        box = make();
        host.append(box);
      }
      box.hidden = false;
      const hr = host.getBoundingClientRect();
      const w = box.offsetWidth;
      box.style.left = `${Math.max(8, Math.min(hr.width - w - 8, x - hr.left - w / 2))}px`;
      const label = box.querySelector('span');
      if (label) label.textContent = formatDuration(t);
      want = t;
      seek();
    },
    hide() {
      if (box) box.hidden = true;
    },
  };
  framePreviews.set(main, fp);
  return fp;
}

/** Frees the frame preview inside `host` (its copy of the video stops downloading). */
function dropPreview(host: Element): void {
  for (const b of host.querySelectorAll('.tn-m-fprev')) {
    const v = b.querySelector('video');
    if (v) {
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
    b.remove();
  }
}

function seekTaps(onSingle: (target: Element, x: number, y: number) => void, videoOf: (target: Element) => HTMLVideoElement | null | undefined): (ev: MouseEvent) => void {
  let last = 0;
  let lastSide = 0;
  let timer = 0;
  return (ev) => {
    const target = ev.target as Element;
    const v = videoOf(target);
    if (!v) return;
    const r = v.getBoundingClientRect();
    const side = ev.clientX < r.left + r.width / 2 ? -1 : 1;
    const now = Date.now();
    if (now - last < 300 && side === lastSide) {
      clearTimeout(timer);
      last = 0;
      const d = Number.isFinite(v.duration) ? v.duration : Infinity;
      seekTo(v, Math.max(0, Math.min(d - 0.25, v.currentTime + side * 15)));
      const host = v.parentElement;
      if (host) {
        host.querySelector('.tn-m-seek')?.remove();
        const b = document.createElement('span');
        b.className = `tn-m-seek ${side < 0 ? 'l' : 'r'}`;
        b.textContent = side < 0 ? '« 15 s' : '15 s »';
        host.append(b);
        setTimeout(() => b.remove(), 650);
      }
      return;
    }
    last = now;
    lastSide = side;
    clearTimeout(timer);
    const { clientX: x, clientY: y } = ev;
    timer = window.setTimeout(() => onSingle(target, x, y), 260);
  };
}

/** A feed slide: a post, or one video of a post with several (videoIndex). */
/** A feed slide; `src` is set when one feed mixes sources (ERO → Watch). */
type FeedPost = MediaPost & {
  videoIndex?: number;
  src?: MediaSourceInfo;
  /** A downloaded video: its address in the page, its file on the phone and its download. */
  local?: string;
  localFile?: string;
  downloadId?: string;
  /** The whole post, for a slide split from it (Save keeps the post's own title and cover). */
  base?: MediaPost;
};

/**
 * Hide a person/series (on this source) or a genre (everywhere): asks first, then their posts and pages are left
 * out of every list. Undo in ERO › Settings › Hidden. Resolves true when hidden.
 */
async function hideGroup(sourceId: string, g: MediaGroupRef, skipMenu = false): Promise<boolean> {
  const what = g.kind === 'genre' ? 'genre' : g.kind === 'person' ? 'person' : 'series';
  if (!skipMenu) {
    const pick = await actionSheet({ title: g.name, actions: [{ title: `Hide This ${what === 'person' ? 'Person' : what === 'genre' ? 'Genre' : 'Series'}`, destructive: true }], cancel: 'Cancel' });
    if (pick !== 0) return false;
  }
  if (!(await confirmStep(`Hide ${g.name}?`, g.kind === 'genre' ? 'Posts with this genre are left out on every source. Undo in Spicy › Settings › Hidden.' : 'Their posts and page are left out on this source. Undo in Spicy › Settings › Hidden.', 'Hide'))) return false;
  try {
    await callCore('media.hide', { sourceId, group: { kind: g.kind, id: g.id, name: g.name }, on: true });
    toast(`Hidden: ${g.name}`);
    // Its card goes at once; open lists then reload without its posts.
    for (const el of document.querySelectorAll(`.tn-m-gcard[data-group="${CSS_ESC(`${g.kind}|${g.id}`)}"]`)) el.remove();
    stateChanged();
    hiddenChanged();
    return true;
  } catch (err) {
    toast(errText(err), true);
    return false;
  }
}

/** ERO › Settings › Hidden: what I've hidden, with Unhide. */
/** ERO → Video Problems: the recovery log (each failed start, what was tried, what finally played). On the phone only. */
export function openVideoDiagnostics(): Panel {
  ensureStyle();
  const p = mediaPanel('Video Problems', 'media-vdiag');
  const draw = (): void => {
    const list = videoDiagnostics();
    p.right.innerHTML = list.length ? '<button type="button" data-vclear>Clear</button>' : '';
    p.body.innerHTML = list.length
      ? `<div class="sec" style="padding-left:0">${list.length} recent</div><div class="card">${list
          .map((d) => {
            const won = d.won ? `played via ${d.won}` : 'did not play';
            const steps = d.tried.map((t) => `${t.route}: ${t.reason}`).join(' → ');
            return `<div class="row" data-vdiag><span style="flex:1;min-width:0"><span style="display:block"><b>${esc(won)}</b> · ${esc(d.source)} · ${esc(d.container)}</span><span style="display:block;font-size:var(--fs-footnote,13px);color:var(--label-2)">${esc(shortDate(new Date(d.at).toISOString()))} · post ${esc(d.post)}</span><span style="display:block;font-size:var(--fs-footnote,13px);color:var(--label-2)">${esc(steps)}</span></span></div>`;
          })
          .join('')}</div>`
      : emptyHtml('No Problems', 'Videos that needed a second try, or did not play, are listed here.');
  };
  p.root.addEventListener('click', (ev) => {
    if (!(ev.target as Element).closest('[data-vclear]')) return;
    clearVideoDiagnostics();
    draw();
  });
  draw();
  return p;
}

/**
 * Retry All: every post left out after its tries (failedDownloads: not saved since, not in line, not removed) back in
 * line at once, deduped; one toast (no toast per post: each outcome lands in Download Problems).
 */
function retryAllProblems(after?: () => void): void {
  const list = failedDownloads().flatMap((p) => (p.post ? [{ id: p.id, sourceId: p.sourceId, post: p.post }] : []));
  if (!list.length) return;
  const r = retryAllFailed(list);
  toast(r.added ? `Trying ${r.added} again · in Spicy › Downloads` : 'Already in line');
  for (const d of r.done) void d.then(() => {
    for (const w of downloadWatchers) w();
  }, () => undefined);
  after?.();
}

/** Retry a failed post from Download Problems or Downloads: back in line (first), with the toast for its outcome. */
function retryProblem(key: string, after?: () => void): void {
  const rec = findProblem(key);
  if (!rec?.post) return;
  const post = rec.post;
  const r = retryFailedDownload({ id: rec.id, sourceId: rec.sourceId, post });
  toast(r.status === 'queued' ? 'Already in line' : 'Trying again · in Spicy › Downloads');
  after?.();
  const source = (sources ?? []).find((x) => x.id === rec.sourceId);
  r.done.then(
    (done) => {
      for (const w of downloadWatchers) w();
      downloadedNotice(done, rec.id);
    },
    (err: unknown) => {
      if (source) downloadFailed(err, rec.id, source, post);
    },
  );
}

/**
 * ERO › Download Problems: every gallery download or save that failed (download-problems.ts), newest first, each
 * with its reason, where it failed and the native error; More shows the full detail, Copy Details puts it on the
 * clipboard, Retry puts the post back in line. Copy All and Clear in the bar. `focus`: a record to open (the toast).
 */
export function openDownloadProblems(focus?: string): Panel {
  ensureStyle();
  closeProblemToast();
  const p = mediaPanel('Download Problems', 'media-dlprob');
  const open = new Set<string>(focus ? [focus] : []);
  const draw = (): void => {
    const list = downloadProblems();
    p.right.innerHTML = list.length ? '<button type="button" data-pclear>Clear</button>' : '';
    p.body.innerHTML = list.length
      ? problemListHtml(list, open, failedDownloads().filter((x) => !downloadQueued(x.id)).length)
      : emptyHtml('No Problems', 'Downloads that failed, and videos left out of a download, are listed here with what went wrong.');
    const row = focus ? [...p.body.querySelectorAll<HTMLElement>('[data-prob]')].find((r) => r.dataset.prob === focus) : undefined;
    row?.scrollIntoView({ block: 'center' });
    focus = undefined;
  };
  const onChange = (): void => draw();
  window.addEventListener(PROBLEMS_CHANGED, onChange);
  p.onClose(() => window.removeEventListener(PROBLEMS_CHANGED, onChange));
  p.root.addEventListener('click', (ev) => {
    const t = ev.target as Element;
    if (t.closest('[data-pcopyall]')) {
      void copyToClipboard(problemsText()).then((ok) => toast(ok ? 'Copied' : 'Couldn’t copy', !ok));
      return;
    }
    if (t.closest('[data-pclear]')) {
      void confirmStep('Clear Download Problems?', 'The list of failed downloads is emptied. Downloads and their queue stay as they are.', 'Clear').then((yes) => {
        if (!yes) return;
        clearDownloadProblems();
        draw();
      });
      return;
    }
    const toggle = t.closest<HTMLElement>('[data-prob-toggle]')?.dataset.probToggle;
    if (toggle) {
      if (open.has(toggle)) open.delete(toggle);
      else open.add(toggle);
      draw();
      return;
    }
    const copy = findProblem(t.closest<HTMLElement>('[data-prob-copy]')?.dataset.probCopy ?? '');
    if (copy) {
      void copyToClipboard(problemText(copy)).then((ok) => toast(ok ? 'Copied' : 'Couldn’t copy', !ok));
      return;
    }
    if (t.closest('[data-pretryall]')) {
      retryAllProblems(draw);
      return;
    }
    const retry = t.closest<HTMLElement>('[data-prob-retry]')?.dataset.probRetry;
    if (retry) retryProblem(retry);
  });
  draw();
  return p;
}

export function openHidden(): Panel {
  ensureStyle();
  const p = mediaPanel('Hidden', 'media-hidden');
  let list: { kind: GroupKind; name: string; sourceId?: string; id?: string }[] = [];
  const draw = async (): Promise<void> => {
    const prefs = await callCore<{ hidden: typeof list }>('media.prefs').catch(() => ({ hidden: [] as typeof list }));
    list = prefs.hidden;
    const names = new Map((sources ?? []).map((s) => [s.id, s.name]));
    // Hidden genres as cards (colour only: no picture of what was hidden), then people and series as rows.
    const gens = list.map((h, i) => [h, i] as const).filter(([h]) => h.kind === 'genre');
    const rows = list.map((h, i) => [h, i] as const).filter(([h]) => h.kind !== 'genre');
    p.body.innerHTML = list.length
      ? `<div class="sec" style="padding-left:0">${list.length} hidden</div>${
          gens.length
            ? `<div class="tn-m-gens is-2" data-hidden-genres style="margin-bottom:16px">${gens
                .map(([h, i]) => genreCard({ name: h.name }, { tag: 'div', label: `${h.name}, genre, hidden on every source`, extra: `<button type="button" class="tn-m-genbtn tap" data-unhide="${i}" aria-label="Unhide ${esc(h.name)}">Unhide</button>` }))
                .join('')}</div>`
            : ''
        }${rows.length ? `<div class="card">${rows
          .map(
            ([h, i]) =>
              `<div class="row"><span style="flex:1;min-width:0"><span style="display:block" class="ellipsis">${esc(h.name)}</span><span style="display:block;font-size:var(--fs-footnote,13px);color:var(--label-2)">${h.kind === 'genre' ? 'Genre · every source' : `${h.kind === 'person' ? 'Person' : 'Series'} · ${esc(names.get(h.sourceId ?? '') ?? 'removed source')}`}</span></span><button type="button" class="link" data-unhide="${i}">Unhide</button></div>`,
          )
          .join('')}</div>` : ''}`
      : emptyHtml('Nothing Hidden', 'Hide a person or genre from its page (the ⋯ button). Their posts are left out of every list.');
    // The genre's colour only: no picture of what the user chose to hide.
    genreArt(p.body);
  };
  p.body.addEventListener('click', (ev) => {
    const b = (ev.target as Element).closest<HTMLElement>('[data-unhide]');
    const h = b ? list[Number(b.dataset.unhide)] : undefined;
    if (!h) return;
    void callCore('media.hide', { sourceId: h.sourceId ?? '', group: { kind: h.kind, id: h.id ?? h.name, name: h.name }, on: false })
      .then(() => {
        toast(`Showing ${h.name} again`);
        stateChanged();
        hiddenChanged();
        if (h.kind === 'genre') window.dispatchEvent(new CustomEvent(GENRES_CHANGED, { detail: {} }));
        void draw();
      })
      .catch((err: unknown) => toast(errText(err), true));
  });
  void draw();
  return p;
}

/** "Today", "Yesterday", a weekday this week, else a date: the day headers of History. */
function dayLabel(at: number, now = Date.now()): string {
  const day = (t: number): number => Math.floor((t - new Date(t).getTimezoneOffset() * 60_000) / 86_400_000);
  const d = day(now) - day(at);
  if (d <= 0) return 'Today';
  if (d === 1) return 'Yesterday';
  if (d < 7) return new Date(at).toLocaleDateString(undefined, { weekday: 'long' });
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(at).getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' });
}

/** ERO → History: everything opened, every source, newest first, by day; resume videos where they stopped. */
export function openHistory(): Panel {
  ensureStyle();
  const p = mediaPanel('History', 'media-history');
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.textContent = 'Clear';
  clear.dataset.testid = 'history-clear';
  p.right.append(clear);
  let rows: HistoryEntry[] = [];
  const byId = (): Map<string, MediaSourceInfo> => new Map((sources ?? []).map((s) => [s.id, s]));
  const draw = async (): Promise<void> => {
    try {
      const srcs = byId();
      rows = (await callCore<HistoryEntry[]>('media.history')).filter((h) => srcs.has(h.sourceId));
      clear.hidden = rows.length === 0;
      if (!rows.length) {
        p.body.innerHTML = emptyHtml('No History', 'Posts and videos you open show up here, from every source. Kept on this phone only.');
        return;
      }
      let html = '';
      let last = '';
      rows.forEach((h, i) => {
        const label = dayLabel(h.at);
        if (label !== last) {
          html += `<div class="sec" style="padding-left:0">${esc(label)}</div>`;
          last = label;
        }
        const s = srcs.get(h.sourceId) as MediaSourceInfo;
        const at = resumeAt(h.position, h.duration);
        const frac = at > 0 && h.duration ? Math.min(1, at / h.duration) : 0;
        const left = at > 0 && h.duration ? ` · ${formatDuration(Math.max(0, h.duration - at))} left` : '';
        const time = new Date(h.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
        html += `<div style="display:flex;align-items:center"><button type="button" class="tn-m-hrow" data-hidx="${i}"><span class="tn-m-hcov">${img(h.post.cover, '', relayOf(s))}${frac ? `<i style="width:${Math.round(frac * 100)}%"></i>` : ''}</span><span class="tn-m-htext"><span class="tn-m-htitle">${esc(h.post.title || 'Untitled')}</span><span class="tn-m-hsub">${esc(s.name)} · ${time}${h.post.hasVideo ? left : ''}</span></span></button><button type="button" class="tn-m-hdel" data-hdel="${i}" aria-label="Remove from History">${icon('trash', 18)}</button></div>`;
      });
      p.body.innerHTML = html;
      fadeIn(p.body);
    } catch (err) {
      p.body.innerHTML = errBox(err, '', true);
      p.body.querySelector('[data-retry]')?.addEventListener('click', () => void draw());
    }
  };
  clear.addEventListener('click', () => {
    void actionSheet({ title: 'Clear all history?', message: 'Every source. This can’t be undone.', actions: [{ title: 'Clear History', destructive: true }], cancel: 'Cancel' }).then(async (picked) => {
      if (picked !== 0) return;
      await callCore('media.history.clear', {}).catch(() => undefined);
      stateChanged();
      void draw();
    });
  });
  p.body.addEventListener('click', (ev) => {
    const t = ev.target as Element;
    const del = t.closest<HTMLElement>('[data-hdel]');
    if (del) {
      const h = rows[Number(del.dataset.hdel)];
      if (!h) return;
      void callCore('media.history.clear', { sourceId: h.sourceId, postId: h.post.id })
        .then(() => {
          stateChanged();
          void draw();
        })
        .catch((err: unknown) => toast(errText(err), true));
      return;
    }
    const row = t.closest<HTMLElement>('[data-hidx]');
    const h = row ? rows[Number(row.dataset.hidx)] : undefined;
    const s = h ? byId().get(h.sourceId) : undefined;
    if (!h || !s || !tapOk()) return;
    const at = resumeAt(h.position, h.duration);
    openPost(s, { ...h.post }, h.post.hasVideo ? { autoplay: true, ...(at > 0 ? { startAt: at } : {}) } : {});
  });
  p.body.innerHTML = `<div class="tn-m-grid">${'<span class="tn-m-tile skel"></span>'.repeat(4)}</div>`;
  void draw();
  return p;
}

/** ERO → Downloads: posts saved into the app's own storage (offline; never in Photos, Files or phone search). */
export function openDownloads(): Panel {
  ensureStyle();
  ensureDownloadsStyle();
  const p = mediaPanel('Downloads', 'media-downloads');
  let list: DownloadEntry[] = [];
  // "Download on", the download queue card, then the grid (downloads-ui.ts).
  p.body.innerHTML = `<div data-dl-head>${headHtml()}</div><div data-dl-f60></div><div data-dl-card hidden></div><div data-dl-failed></div><div data-dl-list></div>`;
  const head = p.body.querySelector('[data-dl-head]') as HTMLElement;
  // Save Videos at 60 fps (fps60-ui.ts; the work is the core's media/fps60.ts): Upgrade button, status line.
  const f60Host = p.body.querySelector('[data-dl-f60]') as HTMLElement;
  let f60: Fps60Status | null = null;
  const drawF60 = (): void => {
    f60Host.innerHTML = fps60BlockHtml(list, f60);
  };
  p.onClose(
    watchFps60((s) => {
      f60 = s;
      if (f60Host.isConnected) drawF60();
    }),
  );
  void fps60Status().then((s) => {
    f60 = s;
    drawF60();
  });
  const upgrade = async (items: { id: string; name: string }[]): Promise<void> => {
    const n = await queueFps60(items);
    toast(n ? `${n} video${n === 1 ? '' : 's'} in line for 60 fps` : 'Already in line');
  };
  f60Host.addEventListener('click', (ev) => {
    if (!(ev.target as Element).closest('[data-f60-all]') || !tapOk()) return;
    haptic();
    void upgrade(upgradable(list, f60)).catch((err: unknown) => toast(errText(err), true));
  });
  const card = p.body.querySelector('[data-dl-card]') as HTMLElement;
  const failedHost = p.body.querySelector('[data-dl-failed]') as HTMLElement;
  const host = p.body.querySelector('[data-dl-list]') as HTMLElement;
  // Posts left out after their tries (download-problems.ts): reason, Retry, Details, Remove. Gone once saved or back
  // in line.
  const drawFailed = (): void => {
    const have = new Set(list.map((x) => x.id));
    failedHost.innerHTML = failedSectionHtml(failedDownloads().filter((x) => !have.has(x.id) && !downloadQueued(x.id)));
  };
  const onProblems = (): void => drawFailed();
  window.addEventListener(PROBLEMS_CHANGED, onProblems);
  p.onClose(() => window.removeEventListener(PROBLEMS_CHANGED, onProblems));
  failedHost.addEventListener('click', (ev) => {
    if ((ev.target as Element).closest('[data-dl-retryall]')) {
      retryAllProblems(drawFailed);
      return;
    }
    const btn = (ev.target as Element).closest<HTMLElement>('[data-dl-retry],[data-dl-why],[data-dl-dismiss]');
    const rec = findProblem(btn?.dataset.dlRetry ?? btn?.dataset.dlWhy ?? btn?.dataset.dlDismiss ?? '');
    if (!btn || !rec) return;
    if (btn.dataset.dlRetry !== undefined) retryProblem(rec.key, drawFailed);
    else if (btn.dataset.dlWhy !== undefined) openDownloadProblems(rec.key);
    else dismissFailed(rec.id);
  });
  let stopPg: (() => void) | null = null;
  p.onClose(() => stopPg?.());
  /** Tiles just added by the pager: their quality pills (read from the saved files). */
  const decorateNew = (grid: HTMLElement): void => {
    for (const t of grid.querySelectorAll<HTMLElement>('[data-didx]:not([data-dec])')) {
      t.dataset.dec = '1';
      const x = list[Number(t.dataset.didx)];
      if (x) decorateTile(t, x);
    }
  };
  const dlTile = (x: DownloadEntry, i: number, dir: string | null): string => {
    const firstPhoto = x.files.find((f) => f.name.startsWith('cover.')) ?? x.files.find((f) => f.kind === 'photo');
    const local = firstPhoto && dir ? localSrc(dir, x.id, firstPhoto.name).src : undefined;
    // A saved cover that won't load (older downloads kept none) falls back to the post's own cover online.
    const remote = x.post.cover && /^https:/i.test(x.post.cover) ? x.post.cover : undefined;
    const cover = local ?? remote;
    // The quality pill comes from the saved file itself (decorateTile), not the site's listing.
    const { height: _siteHeight, cover: _c, ...rest } = x.post;
    const post: MediaPost = { ...rest, ...(cover ? { cover } : {}) };
    let html = postTile(post).replace('data-post=', `data-didx="${i}" data-x=`);
    if (local && remote) html = html.replace('<img ', `<img data-fallback="${esc(remote)}" `);
    return html;
  };
  const draw = async (): Promise<void> => {
    try {
      list = await callCore<DownloadEntry[]>('media.downloads');
      drawFailed();
      drawF60();
      const usage = await TachiNative.downloadsUsage().catch(() => ({ bytes: list.reduce((a, x) => a + x.files.reduce((b, f) => b + f.bytes, 0), 0) }));
      stopPg?.();
      stopPg = null;
      if (!list.length) {
        host.innerHTML = emptyHtml('No Downloads', 'Tap ↓ on a post to keep it for offline viewing. Downloads stay private to this app.');
        drawCard(card, list);
        return;
      }
      const dir = await downloadsDir().catch(() => null);
      host.innerHTML = `<p class="note" style="padding-left:0">${list.length} post${list.length === 1 ? '' : 's'} · ${bytesLabel(usage.bytes)} on this phone</p><div data-dl-grid></div>`;
      const rows = list.map((x, i) => ({ x, i }));
      // A page at a time as you scroll (1,000 downloads drawn at once froze the screen for seconds).
      stopPg = pager(
        p.body,
        host.querySelector('[data-dl-grid]') as HTMLElement,
        (page) => Promise.resolve({ items: rows.slice((page - 1) * LOCAL_PAGE, page * LOCAL_PAGE), hasNext: page * LOCAL_PAGE < rows.length }),
        (items) => items.map(({ x, i }) => dlTile(x, i, dir)).join(''),
        () => '',
        'tn-m-grid',
        undefined,
        { local: true, after: decorateNew },
      ).stop;
      drawCard(card, list);
    } catch (err) {
      host.innerHTML = errBox(err, '', true);
      host.querySelector('[data-retry]')?.addEventListener('click', () => void draw());
    }
  };
  const watcher = (): void => void draw();
  downloadWatchers.add(watcher);
  p.onClose(() => downloadWatchers.delete(watcher));
  wireHead(head, () => drawCard(card, list));
  const removeOne = async (x: DownloadEntry): Promise<void> => {
    await TachiNative.deleteDownload({ id: x.id }).catch(() => undefined);
    await callCore('media.downloadRemove', { id: x.id }).catch(() => undefined);
    for (const w of downloadWatchers) w();
    toast('Download removed');
  };
  // Hold a tile: its size and quality, Remove Download.
  const held = wireLongPress(
    host,
    (t) => list[Number(t.dataset.didx)],
    (x) => removeOne(x as DownloadEntry),
    haptic,
    (err: unknown) => toast(errText(err), true),
    (x) => {
      const items = f60?.available && f60.supported ? upgradable([x], f60) : [];
      return items.length ? () => upgrade(items) : null;
    },
  );
  host.addEventListener('click', (ev) => {
    if (held()) {
      ev.preventDefault();
      return;
    }
    const t = (ev.target as Element).closest<HTMLElement>('[data-didx]');
    const x = t ? list[Number(t.dataset.didx)] : undefined;
    if (!x || !tapOk()) return;
    const isVideoOnly = (d: DownloadEntry): boolean => d.files.some((f) => f.kind === 'video') && !d.files.some((f) => f.kind === 'photo' && !f.name.startsWith('cover.'));
    if (!isVideoOnly(x)) {
      openLocalPost(x);
      return;
    }
    // Video downloads open as a swipe feed (like reels), from the phone: every downloaded video, one slide each.
    void (async () => {
      const byId = new Map((sources ?? []).map((s) => [s.id, s]));
      const slides: FeedPost[] = [];
      let index = 0;
      const dir = await downloadsDir();
      for (const d of list.filter(isVideoOnly)) {
        const src = byId.get(d.sourceId);
        if (!src) continue;
        const firstPhoto = d.files.find((f) => f.name.startsWith('cover.'));
        const cover = firstPhoto ? localSrc(dir, d.id, firstPhoto.name).src : undefined;
        const vids = d.files.filter((f) => f.kind === 'video');
        for (let k = 0; k < vids.length; k++) {
          const f = vids[k] as DownloadEntry['files'][number];
          const file = localSrc(dir, d.id, f.name);
          if (d === x && k === 0) index = slides.length;
          slides.push({ ...d.post, ...(cover ? { cover } : {}), ...(vids.length > 1 ? { videoIndex: k, title: `${d.post.title} · Video ${k + 1}` } : {}), src, local: file.src, localFile: file.path, downloadId: d.id });
        }
      }
      const first = slides[index]?.src;
      if (!first) {
        openLocalPost(x);
        return;
      }
      openFeed(first, 'Downloads', () => Promise.resolve({ items: [], hasNext: false }), { posts: slides, index, nextPage: 2, hasNext: false });
    })().catch((err: unknown) => toast(errText(err), true));
  });
  host.innerHTML = `<div class="tn-m-grid">${'<span class="tn-m-tile skel"></span>'.repeat(4)}</div>`;
  void draw();
  return p;
}

/** A downloaded post, played from the phone: its videos (native player, sharpened like any other) and photos. */
function openLocalPost(x: DownloadEntry): Panel {
  const p = mediaPanel(x.post.title || 'Download', 'media-local-post');
  const del = document.createElement('button');
  del.type = 'button';
  del.innerHTML = icon('trash', 20);
  del.setAttribute('aria-label', 'Remove download');
  p.right.append(del);
  const vids = x.files.filter((f) => f.kind === 'video');
  const photos = x.files.filter((f) => f.kind === 'photo' && !f.name.startsWith('cover.'));
  let photoSrc: string[] = [];
  void (async () => {
    const vidSrc = await Promise.all(vids.map((f) => localFile(x.id, f.name)));
    const ph = await Promise.all(photos.map((f) => localFile(x.id, f.name)));
    photoSrc = ph.map((f) => f.src);
    const size = x.files.reduce((a, f) => a + f.bytes, 0);
    p.body.innerHTML = `<h2 class="tn-m-title" data-big-title>${esc(x.post.title)}</h2><div class="tn-m-pmeta">${bytesLabel(size)} · on this phone</div>${
      vids.length
        ? `<div class="sec" style="padding-left:0">${vids.length} Video${vids.length === 1 ? '' : 's'}</div><div class="card">${vidSrc
            .map((f, i) => `<button type="button" class="row" data-lplay="${esc(f.path)}">${icon('play.fill', 18)}<span style="flex:1">Video ${i + 1}</span><span style="color:var(--label-2)">${bytesLabel(vids[i]?.bytes ?? 0)}</span></button>`)
            .join('')}</div>`
        : ''
    }${photos.length ? `<div class="sec" style="padding-left:0">${photos.length} Photo${photos.length === 1 ? '' : 's'}</div><div class="tn-m-grid g3">${photoSrc.map((src, i) => `<button type="button" class="tn-m-ph" data-lph="${i}"><img src="${esc(src)}" alt="" loading="lazy" decoding="async" data-fade></button>`).join('')}</div>` : ''}`;
    fadeIn(p.body);
  })().catch((err: unknown) => (p.body.innerHTML = errBox(err, '', true)));
  p.body.addEventListener('click', (ev) => {
    const t = ev.target as Element;
    const play = t.closest<HTMLElement>('[data-lplay]');
    if (play) {
      void upscaleOn().then((upscale) => playNative({ url: `file://${play.dataset.lplay ?? ''}`, headers: {}, startAt: 0, upscale })).catch((err: unknown) => toast(errText(err), true));
      return;
    }
    const ph = t.closest<HTMLElement>('[data-lph]');
    if (ph) openViewer(photoSrc.map((url) => ({ url })), Number(ph.dataset.lph));
  });
  del.addEventListener('click', () => {
    void confirmStep('Remove Download?', 'The files are deleted from this phone.', 'Remove').then(async (ok) => {
      if (!ok) return;
      await TachiNative.deleteDownload({ id: x.id }).catch(() => undefined);
      await callCore('media.downloadRemove', { id: x.id }).catch(() => undefined);
      for (const w of downloadWatchers) w();
      toast('Download removed');
      p.close();
    });
  });
  return p;
}

/**
 * Saved › Download All: adds the shown posts that aren't fully downloaded to the download queue, in list order, and
 * returns at once. The Saved button follows the whole queue ("Downloading 3 of 15", Stop), also after Saved was closed
 * and reopened; Stop empties the line. Posts cut off mid-download resume (files already saved are kept).
 */
let bulkDl: { n: number; i: number; ok: number; failed: number; frac: number; stop: boolean; id: string } | null = null;
const bulkWatchers = new Set<() => void>();
function bulkChanged(): void {
  for (const w of bulkWatchers) w();
}
/** The Saved button's view of the queue; setting `stop` (the button's Stop) empties the line. */
function bulkFromQueue(): typeof bulkDl {
  const st = downloadQueue.state();
  if (!st.running.length && !st.waiting.length) return null;
  const frac = st.running.length ? st.running.reduce((a, r) => a + r.fraction, 0) / st.running.length : 0;
  const view = { n: st.total, i: st.done, ok: st.done, failed: 0, frac, id: st.current?.id ?? '' };
  return Object.defineProperty(view, 'stop', {
    enumerable: true,
    get: () => false,
    set: (v: boolean) => {
      // Later, not now: the Saved button reads this object again right after setting stop.
      if (v) setTimeout(() => downloadQueue.stopAll(), 0);
    },
  }) as typeof view & { stop: boolean };
}
downloadQueue.watchers.add(() => {
  bulkDl = bulkFromQueue();
  bulkChanged();
});
async function downloadAll(list: { source: MediaSourceInfo; post: MediaPost }[]): Promise<void> {
  const ids = list.map((x) => downloadIdOf(x.source.id, x.post.id));
  const have = await completeIds(ids);
  const todo = list.filter((x, i) => !have.has(ids[i] as string) && !downloadQueued(ids[i] as string));
  if (!todo.length) {
    toast(ids.some((id) => downloadQueued(id)) ? 'Already in line' : 'Everything here is downloaded');
    return;
  }
  if (!(await confirmStep(`Download ${todo.length} Post${todo.length === 1 ? '' : 's'}?`, 'Several download at once (on Wi-Fi only, unless changed in Downloads) and are kept inside this app only (never in Photos or phone search). Protected videos are skipped.', 'Download', false))) return;
  for (const x of todo) enqueueDownload({ source: x.source, post: x.post, id: downloadIdOf(x.source.id, x.post.id) }).done.catch(() => undefined);
  const st = downloadQueue.state();
  toast(`Added ${todo.length} to downloads · ${st.waiting.length + (st.current ? 1 : 0)} in line`);
}

async function showGoneSaved(row: HTMLElement): Promise<void> {
  if (!sources) return;
  const installed = new Set(sources.map((s) => s.id));
  const [saved, follows] = await Promise.all([callCore<SavedEntry[]>('media.saved').catch(() => [] as SavedEntry[]), callCore<FollowEntry[]>('media.follows').catch(() => [] as FollowEntry[])]);
  const n = { saved: goneItems(saved, installed).length, follows: goneItems(follows, installed).length };
  if (!row.isConnected || (n.saved === 0 && n.follows === 0)) return;
  const parts = [n.saved ? `${n.saved} saved post${n.saved === 1 ? '' : 's'}` : '', n.follows ? `${n.follows} follow${n.follows === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
  (row.querySelector('[data-gone-text]') as HTMLElement).textContent = `${SOURCE_REMOVED}: ${parts} kept (they show again if it comes back)`;
  row.hidden = false;
  row.querySelector('[data-gone-remove]')?.addEventListener('click', () => {
    void (async () => {
      if (!(await confirmStep('Remove Them?', `${parts} from sources that are no longer installed are removed for good.`, 'Remove'))) return;
      for (const x of goneItems(saved, installed)) await callCore('media.save', { sourceId: x.sourceId, post: x.post, on: false }).catch(() => undefined);
      for (const f of goneItems(follows, installed)) await callCore('media.follow', { sourceId: f.sourceId, group: f.group, on: false }).catch(() => undefined);
      row.hidden = true;
      toast('Removed');
    })();
  });
}

/** ERO → Saved: my saved posts from every source, newest first (All / Videos / Photos; a video opens the swipe feed). */
export function openSaved(): Panel {
  ensureStyle();
  const p = mediaPanel('Saved', 'media-saved');
  let kind: PostFilter = 'all';
  // Sources whose posts can come from the user's account bookmarks (e.g. X): only those, or everything but them.
  let acct: 'any' | 'only' | 'none' = 'any';
  const acctSources = (sources ?? []).filter((x) => x.accountSave);
  const acctName = acctSources.length === 1 ? (acctSources[0] as MediaSourceInfo).name : 'Account';
  let shown: { source: MediaSourceInfo; post: MediaPost }[] = [];
  p.body.innerHTML = `<div class="tn-m-chips" style="margin-top:10px">${(['all', 'video', 'photo', 'both'] as const)
    .map((k) => `<button type="button" class="tn-m-chip${k === kind ? ' on' : ''}" data-skind="${k}">${{ all: 'All', video: 'Videos', photo: 'Photos', both: 'Both' }[k]}</button>`)
    .join('')}<button type="button" class="tn-m-chip" data-sliked data-testid="saved-liked" aria-label="Liked posts">${icon('heart.fill', 13)} Liked</button>${
    acctSources.length
      ? `</div><div class="tn-m-chips tn-m-acct"><button type="button" class="tn-m-chip" data-sacct="only" aria-pressed="false">Only ${esc(acctName)}</button><button type="button" class="tn-m-chip" data-sacct="none" aria-pressed="false">No ${esc(acctName)}</button>`
      : ''
  }</div><div class="tn-m-dlall"><button type="button" class="btn alt" data-dlall></button><span data-dlall-note></span></div><div class="tn-m-dlall" data-gone-note hidden><span data-gone-text></span><button type="button" class="btn alt" data-gone-remove>Remove</button></div><div data-saved><div class="tn-m-grid">${'<span class="tn-m-tile skel"></span>'.repeat(6)}</div></div>`;
  /** No chip picked: the list is read from the core a page at a time (5,000 saved posts are never sent at once). */
  const paged = (): boolean => kind === 'all' && acct === 'any';
  /** Paged: Saved's size (media.savedKeys), and how far saves/unsaves since page 1 moved the core's offsets. */
  let total = -1;
  let shift = 0;
  /** Indexes into `shown` unsaved while this screen was open (their tiles are gone; indexes stay stable). */
  const gone = new Set<number>();
  const live = (): { source: MediaSourceInfo; post: MediaPost }[] => (gone.size ? shown.filter((_, i) => !gone.has(i)) : shown);
  const host = p.body.querySelector('[data-saved]') as HTMLElement;
  const dlBtn = p.body.querySelector('[data-dlall]') as HTMLButtonElement;
  const dlNote = p.body.querySelector('[data-dlall-note]') as HTMLElement;
  // Saved posts and follows from sources that are gone (removed by hand, or parked out of the app file): kept by the
  // core (they show again if the source comes back); one line says how many, with Remove.
  void showGoneSaved(p.body.querySelector('[data-gone-note]') as HTMLElement);
  const drawBulk = (): void => {
    const b = bulkDl;
    dlBtn.innerHTML = b ? `${icon('stop.fill', 14)} Stop` : `${icon('arrow.down.circle', 16)} Download All`;
    dlBtn.setAttribute('aria-label', b ? 'Stop downloading' : 'Download all shown posts');
    dlNote.textContent = b ? `Downloading ${Math.min(b.i + 1, b.n)} of ${b.n}${b.frac > 0 ? ` · ${Math.round(b.frac * 100)}%` : ''}` : '';
    dlBtn.disabled = !b && (paged() ? total === 0 : live().length === 0);
  };
  drawBulk();
  bulkWatchers.add(drawBulk);
  p.onClose(() => bulkWatchers.delete(drawBulk));
  const keyAt = (x: { source: MediaSourceInfo; post: MediaPost }): string => `${x.source.id}|${x.post.id}`;
  let stopPg: (() => void) | null = null;
  p.onClose(() => stopPg?.());
  postLookups.add({ alive: () => host.isConnected, get: (key) => shown.find((x) => keyAt(x) === key)?.post });
  const nothing = (): string => emptyHtml(kind === 'all' ? 'Nothing Saved Yet' : 'Nothing Here', 'Tap the bookmark on a post to keep it here. Saved posts stay inside this app only.');
  const pass = (list: SavedEntry[]): { source: MediaSourceInfo; post: MediaPost }[] => {
    const byId = new Map((sources ?? []).map((s) => [s.id, s]));
    return list
      .filter((x) => byId.has(x.sourceId) && (kind === 'all' || (kind === 'video' ? x.post.hasVideo : kindOf(x.post) === kind)))
      .filter((x) => acct === 'any' || (acct === 'only') === (byId.get(x.sourceId)?.accountSave === true))
      .map((x) => ({ source: byId.get(x.sourceId) as MediaSourceInfo, post: x.post }));
  };
  /** Every post the screen lists (Download All, the feed): paged, the rest is read now. */
  const everything = async (): Promise<{ source: MediaSourceInfo; post: MediaPost }[]> => (paged() ? pass(await callCore<SavedEntry[]>('media.saved')) : live());
  const tileOf = (source: MediaSourceInfo, post: MediaPost, i: number): string => postTile(post, undefined, source).replace('data-post=', `data-sidx="${i}" data-x=`);
  const render = (items: { source: MediaSourceInfo; post: MediaPost; i: number }[]): string =>
    items
      .filter(({ i }) => !gone.has(i))
      .map(({ source, post, i }) => tileOf(source, post, i))
      .join('');
  const draw = async (): Promise<void> => {
    try {
      gone.clear();
      stopPg?.();
      stopPg = null;
      shown = [];
      shift = 0;
      if (paged()) {
        void callCore<{ keys: string[]; count: number }>('media.savedKeys')
          .then((r) => {
            total = r.count;
            drawBulk();
          })
          .catch(() => undefined);
        // A page at a time as you scroll (5,000 saved posts drawn at once froze the screen for 4 s).
        stopPg = pager(
          p.body,
          host,
          async (page) => {
            const got = await callCore<SavedEntry[]>('media.saved', { offset: Math.max(0, (page - 1) * LOCAL_PAGE + shift), limit: LOCAL_PAGE });
            const items = pass(got).map((x) => (shown.push(x), { ...x, i: shown.length - 1 }));
            return { items, hasNext: got.length === LOCAL_PAGE };
          },
          render,
          nothing,
          'tn-m-grid',
          undefined,
          { local: true, keyOf: (x) => keyAt(x) },
        ).stop;
      } else {
        shown = pass(await callCore<SavedEntry[]>('media.saved'));
        if (!shown.length) host.innerHTML = nothing();
        else {
          const rows = shown.map((x, i) => ({ ...x, i }));
          stopPg = pager(
            p.body,
            host,
            (page) => Promise.resolve({ items: rows.slice((page - 1) * LOCAL_PAGE, page * LOCAL_PAGE), hasNext: page * LOCAL_PAGE < rows.length }),
            render,
            nothing,
            'tn-m-grid',
            undefined,
            { local: true },
          ).stop;
        }
      }
      drawBulk();
    } catch (err) {
      host.innerHTML = errBox(err, '', true);
      host.querySelector('[data-retry]')?.addEventListener('click', () => void draw());
    }
  };
  // One post saved or unsaved anywhere: its tile comes or goes (no redraw, no list re-read). A sync: drawn again.
  const watcher = (ch?: SavedChange): void => {
    if (!ch) {
      void draw();
      return;
    }
    if (!ch.on) {
      if (paged()) {
        shift--;
        if (total > 0) total--;
      }
      const i = shown.findIndex((x, j) => !gone.has(j) && keyAt(x) === ch.key);
      if (i >= 0) {
        gone.add(i);
        host.querySelector(`[data-sidx="${i}"]`)?.remove();
        if (gone.size >= shown.length && (!paged() || total === 0)) {
          stopPg?.();
          host.innerHTML = nothing();
        }
      }
      drawBulk();
      return;
    }
    // Saved: the newest saved post is this one; its tile goes first.
    if (paged()) {
      shift++;
      if (total >= 0) total++;
    }
    void callCore<SavedEntry[]>('media.saved', { offset: 0, limit: 1 })
      .then((top) => {
        const e = top[0];
        if (!e || `${e.sourceId}|${e.post.id}` !== ch.key || !host.isConnected) return;
        const hit = pass([e])[0];
        if (!hit || shown.some((x, j) => !gone.has(j) && keyAt(x) === ch.key)) return;
        const grid = host.querySelector<HTMLElement>(':scope > .tn-m-grid');
        if (!grid) {
          void draw();
          return;
        }
        shown.push(hit);
        grid.insertAdjacentHTML('afterbegin', tileOf(hit.source, hit.post, shown.length - 1));
        fadeIn(grid);
        drawBulk();
      })
      .catch(() => undefined);
  };
  savedWatchers.add(watcher);
  p.onClose(() => savedWatchers.delete(watcher));
  p.body.addEventListener('click', (ev) => {
    const t = ev.target as Element;
    if (t.closest('[data-dlall]')) {
      if (bulkDl) {
        bulkDl.stop = true;
        void TachiNative.cancelDownload({ id: bulkDl.id }).catch(() => undefined);
      } else
        void everything()
          .then((all) => downloadAll(all))
          .catch((err: unknown) => toast(errText(err), true));
      return;
    }
    const ac = t.closest<HTMLElement>('[data-sacct]');
    if (ac) {
      // Tap again to clear: back to every source.
      acct = acct === ac.dataset.sacct ? 'any' : (ac.dataset.sacct as typeof acct);
      for (const c of p.body.querySelectorAll<HTMLElement>('[data-sacct]')) {
        c.classList.toggle('on', c.dataset.sacct === acct);
        c.setAttribute('aria-pressed', String(c.dataset.sacct === acct));
      }
      void draw();
      return;
    }
    if (t.closest('[data-sliked]')) {
      if (tapOk()) void eroTasteScript.load().then((ui) => ui.openLiked(), () => undefined);
      return;
    }
    const chip = t.closest<HTMLElement>('[data-skind]');
    if (chip) {
      kind = chip.dataset.skind as typeof kind;
      for (const c of p.body.querySelectorAll<HTMLElement>('[data-skind]')) c.classList.toggle('on', c === chip);
      void draw();
      return;
    }
    const tile = t.closest<HTMLElement>('[data-sidx]');
    const hit = tile && !gone.has(Number(tile.dataset.sidx)) ? shown[Number(tile.dataset.sidx)] : undefined;
    if (!hit || !tapOk()) return;
    if (!playsInFeed(hit.post, kind)) {
      openPost(hit.source, hit.post);
      return;
    }
    void everything()
      .catch(() => live())
      .then((all) => {
        const vids: FeedPost[] = all.filter((x) => playsInFeed(x.post, kind)).map((x) => ({ ...x.post, src: x.source }));
        const index = Math.max(0, vids.findIndex((x) => x.id === hit.post.id && x.src?.id === hit.source.id));
        openFeed(hit.source, 'Saved', () => Promise.resolve({ items: [], hasNext: false }), { posts: vids, index, nextPage: 2, hasNext: false });
      });
  });
  void draw();
  return p;
}

/** ERO → Watch: the newest videos of every source, one swipe feed (sources interleaved, a failing source skipped). */
/** ERO › Watch: every source's videos in one swipe feed (null while no source has videos). */
export function openWatch(): Panel | null {
  return openWatchAll(sources ?? []);
}

/** The ERO bar's Watch tab: my For You feed (ero-taste chunk), every source ranked by my likes. */
export function openForYouWatch(): void {
  void eroTasteScript.load().then((ui) => ui.openForYouFeed(sources ?? []), (err: unknown) => toast(errText(err)));
}

/** ERO › Watch › Cosplay: cos videos from every site. */
export function openCosplay(): Panel | null {
  return openCosFeed(sources ?? []);
}

/** The gallery sources as last loaded (null until the first list arrives). */
export function gallerySources(): readonly MediaSourceInfo[] | null {
  return sources;
}

function openWatchAll(sources: readonly MediaSourceInfo[], title = 'Watch', opts?: Parameters<typeof openMixedFeed>[2]): Panel | null {
  return openMixedFeed(title, sources.map((s) => ({ source: s, load: (page) => callCore<MediaPage<MediaPost>>('media.latest', { sourceId: s.id, page, filter: 'video' }) })), opts);
}

/**
 * ERO → Cosplay: one swipe feed of cos videos from every source. Each source's search for "cos" (which the core
 * widens to cos + cosplay, matches of either first); a source without search or results is skipped.
 */
function openCosFeed(sources: MediaSourceInfo[]): Panel | null {
  return openMixedFeed('Cosplay', sources.map((s) => ({ source: s, load: (page) => callCore<MediaPage<MediaPost>>('media.search', { sourceId: s.id, query: 'cos', page, filters: { type: 'video' } }) })));
}

/**
 * One swipe feed over several sources' lists: their videos interleaved page by page; a failing source is skipped.
 * `head`: videos that go first (For You's best matches, already ranked); `skip`: list videos left out (watched ones).
 */
function openMixedFeed(title: string, all: { source: MediaSourceInfo; load: FeedLoader }[], opts: { head?: Promise<FeedPost[]>; skip?: (x: FeedPost) => boolean } = {}): Panel | null {
  // Sources self-healing found broken (src/ui/heal) sit out until they work again (all of them broken: asked anyway).
  const broken = healHidden.peek().ero;
  const working = broken.length ? all.filter((x) => !broken.includes(x.source.id)) : all;
  const parts = working.length ? working : all;
  const first = parts[0]?.source;
  if (!first) return null;
  let head = opts.head;
  const done = new Set<string>();
  const sources = parts.map((x) => x.source);
  const loaders = new Map(parts.map((x) => [x.source.id, x.load]));
  /** Each source's next page, its request in flight, and answers that came in after a batch was handed out. */
  const pageOf = new Map(sources.map((s) => [s.id, 1]));
  const inflight = new Map<string, Promise<void>>();
  const arrived: { s: MediaSourceInfo; r: MediaPage<MediaPost> | null }[] = [];
  const ask = (s: MediaSourceInfo): void => {
    if (done.has(s.id) || inflight.has(s.id)) return;
    const n = pageOf.get(s.id) ?? 1;
    const req = (loaders.get(s.id) as FeedLoader)(n)
      .then((r) => ({ s, r }))
      .catch(() => ({ s, r: null as MediaPage<MediaPost> | null }))
      .then((x) => {
        inflight.delete(s.id);
        pageOf.set(s.id, n + 1);
        if (!x.r || !x.r.hasNext) done.add(s.id);
        arrived.push(x);
      });
    inflight.set(s.id, req);
  };
  // The feed starts with the first sources to answer (a slow source joins on a later page instead of holding the
  // first video back): after the first answer, the others get a moment more, then the batch goes out.
  return openFeed(first, title, async () => {
    for (const s of sources) ask(s);
    if (!arrived.length && inflight.size) await Promise.race(inflight.values());
    if (inflight.size) await Promise.race([Promise.all(inflight.values()), new Promise((res) => setTimeout(res, MIX_GRACE_MS))]);
    const batch = arrived.splice(0);
    if (batch.length && batch.every((x) => !x.r) && done.size >= sources.length && !inflight.size) throw new Error('No gallery source answered. Check your connection and try again.');
    // The head first (For You reads what was watched before it answers, so `skip` is complete by then).
    const top = head ? await head.catch(() => []) : [];
    head = undefined;
    const lists = batch.map(({ s, r }) => (r?.items ?? []).filter((x) => x.hasVideo).map((x): FeedPost => ({ ...x, src: s })).filter((x) => !opts.skip?.(x)));
    const items: FeedPost[] = [];
    for (let k = 0; lists.some((l) => k < l.length); k++) for (const l of lists) if (l[k]) items.push(l[k] as FeedPost);
    // 3+ likes: each batch leans toward my taste (~75 % best matches, the rest exploration; nothing dropped).
    return { items: [...top, ...(await leanFeed(items, (x) => (x.src ?? first).id))], hasNext: done.size < sources.length || inflight.size > 0 || arrived.length > 0 };
  }, undefined, !!opts.head);
}
/** A mixed feed waits this long after its first source answers for the others. */
const MIX_GRACE_MS = 900;

export function openFeed(source: MediaSourceInfo, title: string, load: FeedLoader, start?: { posts: FeedPost[]; index: number; nextPage: number; hasNext: boolean } & FeedReturn, fresh = false): Panel {
  ensureStyle();
  const p = mediaPanel(title, 'media-feed');
  p.root.classList.add('tn-m-feedv');
  const srcOf = (x: FeedPost | undefined): MediaSourceInfo => x?.src ?? source;
  p.body.innerHTML = `<div class="tn-m-feed" data-feed role="feed" aria-label="${esc(title)}"><div class="tn-m-fsize" aria-hidden="true"></div></div><div class="tn-m-fbar"><button type="button" data-fclose aria-label="Close">${icon('xmark', 20)}</button><span class="ellipsis">${esc(title)}</span><button type="button" data-fmute aria-label="Sound"></button></div><div class="tn-m-frail"><button type="button" data-fxsave data-xsize="24" hidden></button><button type="button" data-flike aria-label="Like"></button><button type="button" data-fsave aria-label="Save"></button></div>`;
  const feed = p.body.querySelector<HTMLElement>('[data-feed]') as HTMLElement;
  pinchFit(feed);
  const sizer = feed.querySelector<HTMLElement>('.tn-m-fsize') as HTMLElement;
  const muteBtn = p.body.querySelector<HTMLButtonElement>('[data-fmute]') as HTMLButtonElement;
  // Bookmark the video on screen (the owner's one extra control in the video view): saves its post to Saved.
  const saveBtnF = p.body.querySelector<HTMLButtonElement>('[data-fsave]') as HTMLButtonElement;
  const keyOf = (x: FeedPost | undefined): string => (x ? `${srcOf(x).id}|${x.id}` : '');
  const xBtnF = p.body.querySelector<HTMLButtonElement>('[data-fxsave]') as HTMLButtonElement;
  const likeBtnF = p.body.querySelector<HTMLButtonElement>('[data-flike]') as HTMLButtonElement;
  /** The post a slide stands for (the feed's own fields stripped; a per-video slide = its whole post). */
  const postOfSlide = (x: FeedPost): MediaPost => {
    const { src: _src, videoIndex: vi, local: _local, base, ...rest } = x;
    return base ?? (vi === undefined ? rest : { ...rest, title: rest.title.replace(/ · Video \d+$/, '') });
  };
  const drawFeedSave = (): void => {
    const cur = posts[active];
    drawHeart(likeBtnF, isLiked(keyOf(cur)), 24);
    if (cur) void checkLiked(posts.slice(active, active + 6).map(keyOf));
    const xs = cur ? srcOf(cur) : undefined;
    xBtnF.hidden = !(cur && xs?.accountSave);
    if (cur && xs?.accountSave) {
      xBtnF.dataset.xsave = noteAccount(xs, cur);
      drawAccount(xBtnF);
    } else delete xBtnF.dataset.xsave;
    // Saved state is the app's own copy (savedTiles), kept current by every save: no list fetch per feed.
    const on = savedTiles.has(keyOf(posts[active]));
    if (saveBtnF.getAttribute('aria-pressed') === String(on) && saveBtnF.firstElementChild) return;
    saveBtnF.innerHTML = icon(on ? 'bookmark.fill' : 'bookmark', 24);
    saveBtnF.setAttribute('aria-label', on ? 'Remove from Saved' : 'Save');
    saveBtnF.setAttribute('aria-pressed', String(on));
  };
  if (!savedKnown) {
    void callCore<{ keys: string[]; count: number }>('media.savedKeys')
      .then((r) => {
        for (const k of r.keys) savedTiles.add(k);
        savedKnown = true;
        savedCount = r.count;
        drawFeedSave();
      })
      .catch(() => undefined);
  }
  const onSaved = (): void => drawFeedSave();
  savedWatchers.add(onSaved);
  p.onClose(() => savedWatchers.delete(onSaved));
  p.onClose(onLikes(onSaved));
  /** When the slide on screen became active: a video left within ~3 s for the next one is a skip (taste −0.5). */
  let shownAt = 0;

  /** Every loaded video (data), and the few slides actually in the page (active ±FEED_WINDOW), by index. */
  const posts: FeedPost[] = [];
  const mounted = new Map<number, HTMLElement>();
  /** Slides holding a <video> (playing, warm or paused nearby). */
  const withVideo = new Set<number>();
  /** "sourceId|postId" of every video already in the feed (a site repeating posts never shows one twice). */
  const seenFeed = new Set<string>();
  /** Videos of a big page not added yet (FEED_PAGE at a time). */
  const pending: FeedPost[] = [];
  /** A video's own first frame (from its post page), shown instead of the list cover when the slide is drawn. */
  const shots = new Map<number, string>();
  const streams = new Map<number, Promise<MediaStream>>();
  let page = 1;
  let hasNext = true;
  let loading = false;
  let emptyRun = 0;
  let active = -1;
  let closed = false;
  let errAt = -1;
  /** A deep list: its quiet line ("Finding more 20–40 min videos… 140 checked") shows on the end card. */
  const isDeep = deepWatch.has(load);
  let tailText = 'Finding more videos…';
  const unwatch = deepWatch.get(load)?.((t) => {
    if (!t) return;
    tailText = t;
    const el = feed.querySelector<HTMLElement>(':scope > [data-ftail] [data-ftext]');
    if (el) el.textContent = t;
  });
  let muted = localStorage.getItem(FEED_MUTE_KEY) === '1';
  // Where I was in this feed last time (same list = same source + title), for a week; restored as pages load.
  const placeKey = `${source.id}:${title}`;
  let restoreId: string | null = null;
  // A ranked feed (For You, `fresh`) starts at its best match instead.
  if (!start && !fresh) restoreId = feedPlace(placeKey);
  // Videos pick up where I stopped (watch history, every screen), and loop or move on when they end (ERO setting).
  const resumeMap = new Map<string, number>();
  let endMode: 'loop' | 'next' | 'shuffle' = 'next';
  /** Sharpen Low-Res Videos (ERO settings): low-res reels are sharpened in the feed too. */
  let sharpOn = false;
  /** Slides already played in this feed (Shuffle picks among the others). */
  const played = new Set<number>();
  void Promise.all([callCore<HistoryEntry[]>('media.history').catch(() => [] as HistoryEntry[]), callCore<{ feedEnd: 'loop' | 'next' | 'shuffle'; upscale: boolean }>('media.prefs').catch(() => ({ feedEnd: 'next' as const, upscale: false }))]).then(([hist, prefs]) => {
    endMode = prefs.feedEnd;
    sharpOn = prefs.upscale;
    // Its script loads while the feed is idle, so the first low-res video is sharpened from its first frames.
    if (sharpOn) eroPlayerScript.prefetch();
    for (const h of hist) {
      const at = resumeAt(h.position, h.duration);
      if (at > 0) resumeMap.set(`${h.sourceId}|${h.post.id}`, at);
    }
  });
  const drawMute = (): void => {
    muteBtn.innerHTML = icon(muted ? 'speaker.slash.fill' : 'speaker.wave.2.fill', 18);
    muteBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
    for (const el of mounted.values()) {
      const v = el.querySelector('video');
      if (v) v.muted = muted;
    }
  };
  drawMute();

  const slideOf = (i: number): HTMLElement | null => mounted.get(i) ?? null;

  const slideHtml = (x: FeedPost, i: number): string => {
    const q = x.hasVideo ? qualityBadge(x.height, x.soft) : null;
    const len = lengthOf(x);
    // The length is in the time label below (it turns into time / length while playing), so not here too. The quality
    // follows what the player proves (adoptFacts fills data-squality).
    const views = x.views !== undefined ? `${compact(x.views)} views` : '';
    const meta = `<span data-squality${views ? ' data-sep' : ''}>${q ? esc(q) + (views ? ' · ' : '') : ''}</span>${esc(views)}`;
    const g = x.groups?.[0];
    // Only close and sound are buttons while a video plays (owner's rule); the creator is plain text.
    // The poster loads at once (not lazily): the slides around the one on screen are ready before a swipe.
    return `<section class="tn-m-slide" data-slide="${i}" data-slide-post="${esc(`${srcOf(x).id}|${x.id}`)}" style="top:${i * 100}%" aria-label="${esc(x.title)}">${img(shots.get(i) ?? x.cover, '', relayOf(srcOf(x))).replace(' loading="lazy"', '')}<div class="tn-m-sstate"><span class="spin"></span></div><div class="tn-m-scap">${g ? `<span class="tn-m-sgroup">${esc(g.name)}</span>` : ''}<p>${esc(x.title)}</p><span class="tn-m-smeta">${meta}</span></div><div class="tn-m-scrub" data-scrub aria-hidden="true"><b class="tn-m-scrubt"></b><span class="tn-m-stime">${len !== undefined ? formatDuration(len) : ''}</span><div class="tn-m-sprog"><i></i></div></div></section>`;
  };

  /** The scroll length: every loaded video (plus the error card after them), though only a few slides exist. */
  const sizeFeed = (): void => {
    if (!sizer.isConnected) feed.prepend(sizer);
    // After the last video: the error card, or (more to come) the "Finding more…" card one swipe on.
    const tail = errAt < 0 && hasNext && posts.length > 0 && !closed;
    sizer.style.height = `${(posts.length + (errAt >= 0 || tail ? 1 : 0)) * 100}%`;
    let card = feed.querySelector<HTMLElement>(':scope > [data-ftail]');
    if (!tail) {
      card?.remove();
      return;
    }
    if (!card) {
      feed.insertAdjacentHTML('beforeend', `<div class="tn-m-sempty tn-m-ftail" data-ftail><span data-ftext>${esc(tailText)}</span></div>`);
      card = feed.lastElementChild as HTMLElement;
    }
    card.style.top = `${posts.length * 100}%`;
  };
  const mount = (i: number): void => {
    const x = posts[i];
    if (!x || mounted.has(i) || closed) return;
    feed.insertAdjacentHTML('beforeend', slideHtml(x, i));
    const el = feed.lastElementChild as HTMLElement;
    mounted.set(i, el);
    if (x.hasVideo) fitGuess(el, bestAspect(srcOf(x).id, x.base?.id ?? x.id, x.videoIndex ?? 0, 0) || undefined);
    const im = el.querySelector<HTMLImageElement>(':scope > img');
    if (im) fitTall(im, el);
    if (i === active || (active < 0 && i === (start?.index ?? 0))) lockFit(el);
    fadeIn(el);
  };
  const unmount = (i: number): void => {
    const el = mounted.get(i);
    if (!el) return;
    unload(i);
    el.remove();
    mounted.delete(i);
  };
  /** Slides c-FEED_WINDOW .. c+FEED_WINDOW are in the page; the rest are not (a swipe touches at most a few). */
  let centre = -1;
  const ensureWindow = (c: number): void => {
    if (c === centre && mounted.size) return;
    centre = c;
    for (const j of [...mounted.keys()]) if (Math.abs(j - c) > FEED_WINDOW) unmount(j);
    for (let j = Math.max(0, c - FEED_WINDOW); j <= Math.min(posts.length - 1, c + FEED_WINDOW); j++) mount(j);
  };
  /** Moves to slide i (its neighbours drawn first, so scroll snapping has them to land on). */
  const goTo = (i: number, smooth = false): void => {
    if (i < 0 || i >= posts.length) return;
    ensureWindow(i);
    feed.scrollTo({ top: i * feed.clientHeight, behavior: smooth ? 'smooth' : 'instant' });
    if (!smooth) check();
  };

  const addPosts = (list: FeedPost[]): void => {
    if (!list.length) return;
    // Where the feed is, read before anything changes; then the slides there go in BEFORE the end card moves: WebKit
    // re-snaps to the only snap point left in a layout pass, so a first page drawn card-first opened the feed on its
    // "Finding more…" card at the end (the Watch tab started at video 104 of 105).
    const at = centre >= 0 ? centre : Math.max(0, Math.round(feed.scrollTop / Math.max(1, feed.clientHeight)));
    centre = -1;
    feed.querySelector(':scope > .tn-m-sempty:not([data-err]):not([data-ftail])')?.remove();
    posts.push(...list);
    ensureWindow(at);
    sizeFeed();
    // Also when the new videos land under a finger resting on the end card: the one now on screen plays.
    check();
  };

  const more = async (): Promise<void> => {
    if (loading || closed) return;
    if (pending.length) {
      addPosts(pending.splice(0, FEED_PAGE));
      return;
    }
    if (!hasNext) return;
    loading = true;
    try {
      const res = await load(page);
      // The list the feed came from gets the page too (its grid draws it instead of asking again).
      start?.onPage?.(page, res);
      if (closed) return;
      page++;
      hasNext = res.hasNext;
      if (!hasNext) sizeFeed();
      const vids: FeedPost[] = [];
      for (const x of res.items as FeedPost[]) {
        noteMeta(srcOf(x).id, [x]);
        if (!x.hasVideo) continue;
        const k = keyOf(x);
        if (seenFeed.has(k)) continue;
        seenFeed.add(k);
        vids.push(x);
      }
      // A deep list only answers empty when it ended; others look on a few pages, then wait for the next swipe.
      if (vids.length === 0 && hasNext && (isDeep || emptyRun < SCAN_PAGES)) {
        emptyRun++;
        loading = false;
        void more();
        return;
      }
      emptyRun = 0;
      pending.push(...vids.slice(FEED_PAGE));
      addPosts(vids.slice(0, FEED_PAGE));
      if (restoreId) {
        const id = restoreId;
        const at = posts.findIndex((x) => keyOf(x) === id || (!id.includes('|') && x.id === id));
        if (at >= 0) {
          restoreId = null;
          requestAnimationFrame(() => goTo(at));
        } else if (page > 6 || (!hasNext && !pending.length)) restoreId = null;
        else setTimeout(() => void more(), 0);
      }
      if (posts.length === 0) {
        feed.innerHTML = `<div class="tn-m-sempty">${emptyHtml('No Videos', `Nothing to watch here${hasNext ? ' yet' : ''}.`)}</div>`;
      }
    } catch (err) {
      if (closed) return;
      const box = errBox(err, source.id);
      if (posts.length === 0) feed.innerHTML = `<div class="tn-m-sempty" data-err>${box}</div>`;
      else {
        // After the last video: a slide-sized card (swipe on to reach it).
        errAt = posts.length;
        feed.insertAdjacentHTML('beforeend', `<div class="tn-m-sempty" data-err style="top:${errAt * 100}%">${box}</div>`);
        sizeFeed();
      }
      feed.querySelector('[data-err] [data-retry]')?.addEventListener('click', () => {
        feed.querySelector('[data-err]')?.remove();
        errAt = -1;
        if (posts.length) sizeFeed();
        void more();
      });
    } finally {
      loading = false;
    }
  };

  /** The stream for slide i (resolved once; the next slides' are fetched ahead). */
  /** Slides whose next lookup must ask the site (rescue, Try Again): a kept address may be the one that just failed. */
  const askFresh = new Set<number>();
  const streamOf = (i: number): Promise<MediaStream> => {
    let s = streams.get(i);
    const x = posts[i];
    // A downloaded video: played from the phone (no site request).
    if (!s && x?.local) {
      s = Promise.resolve<MediaStream>({ url: x.local, type: 'mp4' });
      streams.set(i, s);
    }
    const key = x ? `${srcOf(x).id}|${x.id}|${x.videoIndex ?? 0}` : '';
    const hit = !s && x ? resolvedGet(key) : undefined;
    if (hit) {
      s = Promise.resolve(hit);
      streams.set(i, s);
    }
    if (!s && x) {
      const sid = srcOf(x).id;
      s = callCore<MediaPostDetail>('media.post', { sourceId: sid, postId: x.id, peek: true }).then((d) => {
        const v = d.videos[x.videoIndex ?? 0];
        if (!v) throw new Error('This post has no video the app can play');
        if (x.videoIndex === undefined && d.videos.length > 1) expand(i, x, d);
        // The list's cover can be a photo of the set: show this video's own first frame before it plays.
        const shot = v.poster;
        // Still at i? (a post before it may have been split into several slides meanwhile)
        const at = posts[i] === x || posts[i]?.id === x.id ? i : posts.indexOf(x);
        if (shot && shot !== x.cover && at >= 0) {
          shots.set(at, shot);
          const el = slideOf(at);
          const im = el?.querySelector<HTMLImageElement>(':scope > img');
          if (el && !el.querySelector('video')) {
            const hidden = im?.classList.contains('is-hidden');
            im?.remove();
            el.insertAdjacentHTML('afterbegin', img(shot, '', relayOf(srcOf(x))).replace(' loading="lazy"', ''));
            const ni = el.querySelector<HTMLImageElement>(':scope > img');
            if (ni) {
              if (hidden) ni.classList.add('is-hidden');
              fitTall(ni, el);
            }
            fadeIn(el);
          }
        }
        // kept: the core may answer with the last address looked up while its link is good (service.ts video).
        return callCore<MediaStream>('media.video', { sourceId: sid, ref: v.ref, kept: !askFresh.delete(i) }).then((st) => {
          resolvedPut(key, st);
          return st;
        });
      });
      s.catch(() => streams.delete(i));
      streams.set(i, s);
    }
    return s ?? Promise.reject(new Error('No such video'));
  };

  /**
   * A post with several videos: one slide per video right after it (like Downloads). Slides past it move down;
   * only posts at or after the one on screen are split, so nothing under the finger moves.
   */
  const expand = (i: number, x: FeedPost, d: MediaPostDetail): void => {
    if (closed || posts[i] !== x || i < active) return;
    const { src: _s, videoIndex: _v, local: _l, base: _b, ...whole } = x;
    const base = x.base ?? whole;
    const extra: FeedPost[] = d.videos.slice(1).map((v, k) => ({ ...x, base, title: v.title || `${d.title || x.title} · Video ${k + 2}`, cover: v.poster ?? d.cover ?? x.cover, hasVideo: true, videoIndex: k + 1, ...(v.durationSec !== undefined ? { durationSec: v.durationSec } : {}) }));
    posts[i] = { ...x, videoIndex: 0, base };
    const n = extra.length;
    const shift = <V,>(m: Map<number, V>): void => {
      const moved = [...m].filter(([k]) => k > i);
      for (const [k] of moved) m.delete(k);
      for (const [k, v] of moved) m.set(k + n, v);
    };
    const shiftSet = (set: Set<number>): void => {
      const moved = [...set].filter((k) => k > i);
      for (const k of moved) set.delete(k);
      for (const k of moved) set.add(k + n);
    };
    // Slides after it are taken out and drawn again at their new places (their videos stop; at most a few).
    for (const j of [...mounted.keys()]) if (j > i) unmount(j);
    posts.splice(i + 1, 0, ...extra);
    shift(streams);
    shift(shots);
    shift(progress);
    shiftSet(played);
    if (errAt > i) {
      errAt += n;
      const card = feed.querySelector<HTMLElement>(':scope > [data-err]');
      if (card) card.style.top = `${errAt * 100}%`;
    }
    sizeFeed();
    const c = centre;
    centre = -1;
    ensureWindow(c);
    if (active >= 0 && active !== i) return;
    // The next slides changed: warm the new next one.
    void streamOf(i + 1).catch(() => undefined);
    void play(i + 1, true);
  };

  /** Watch progress for Continue Watching: a few seconds in, then every 10 s and when leaving. */
  const progress = new Map<number, { from: number; at: number }>();
  let progressed = false;
  const record = (i: number, v: HTMLVideoElement, force = false): void => {
    const x = posts[i];
    const pr = progress.get(i) ?? { from: v.currentTime, at: 0 };
    progress.set(i, pr);
    // Continue Watching follows a post's first video (as the post page does).
    if (!x || (x.videoIndex ?? 0) > 0 || !Number.isFinite(v.duration) || v.currentTime - pr.from < 5) return;
    const now = Date.now();
    if (!force && now - pr.at < 10_000) return;
    pr.at = now;
    progressed = true;
    // Screens below hear about it once, when the feed closes (not on every tick).
    void callCore('media.progress', { sourceId: srcOf(x).id, postId: x.id, position: v.currentTime, duration: v.duration }).catch(() => undefined);
  };

  const unload = (i: number): void => {
    withVideo.delete(i);
    warm.delete(i);
    const el = slideOf(i);
    const v = el?.querySelector('video');
    if (!el || !v) return;
    record(i, v, true);
    rescues.get(v)?.stop();
    rescues.delete(v);
    guards.get(v)?.stop();
    guards.delete(v);
    sharpeners.get(v)?.stop();
    sharpeners.delete(v);
    v.pause();
    v.removeAttribute('src');
    v.load();
    v.remove();
    dropPreview(el);
    el.querySelector('img')?.classList.remove('is-hidden');
  };

  const showState = (el: HTMLElement, html: string): void => {
    const st = el.querySelector<HTMLElement>('.tn-m-sstate');
    if (st) {
      st.innerHTML = html;
      st.hidden = html === '';
    }
  };

  /** Reels whose video is mounted ahead of time (buffering, paused at the start) and not on screen yet. */
  const warm = new Set<number>();
  /** Reels whose address lookup already got its one silent retry. */
  const lookupRetried = new Set<number>();
  /** Each mounted video's recovery chain. */
  const rescues = new Map<HTMLVideoElement, Rescue>();
  /** Each mounted video's starvation guard (starve-guard.ts: a clean pause + spinner instead of slow motion). */
  const guards = new Map<HTMLVideoElement, StarveGuard>();
  /**
   * Videos are kept from one behind to two ahead of the one on screen (a fast double swipe lands on a warm one); on a
   * slow network only one ahead, so the next reel gets the whole connection.
   */
  const keeps = (i: number): boolean => active >= 0 && i >= active - 1 && i <= active + (slowNet() && !posts[active]?.local ? 1 : 2);
  /**
   * Playable addresses for the next 4 and the one before are looked up as soon as a reel is on screen, 3 at a time,
   * nearest first. Lookups not started yet are dropped when the feed moves on (cancelled); answers stay cached.
   */
  const resolveQ: number[] = [];
  let resolving = 0;
  const pumpResolve = (): void => {
    while (resolving < 3 && resolveQ.length && !closed) {
      const j = resolveQ.shift() as number;
      if (streams.has(j) || !posts[j] || posts[j]?.local) continue;
      resolving++;
      void streamOf(j)
        .catch(() => undefined)
        .finally(() => {
          resolving--;
          pumpResolve();
        });
    }
  };
  const resolveAround = (i: number): void => {
    resolveQ.length = 0;
    for (const j of [i + 1, i + 2, i - 1, i + 3, i + 4]) if (j >= 0 && j < posts.length && !streams.has(j)) resolveQ.push(j);
    pumpResolve();
  };
  /**
   * Warm-ups share the connection with the reel on screen, so they start only once it has WARM_AHEAD_S buffered ahead
   * (or all of it): on a slow network the playing video is never starved by its neighbours (a starved video drops
   * frames: the "slow motion" look). One poll loop per reel on screen; on a fast network it passes within a moment.
   */
  let warmFor = -1;
  const scheduleWarm = (i: number): void => {
    if (warmFor === i) return;
    warmFor = i;
    const since = performance.now();
    const tick = (): void => {
      if (closed || active !== i) {
        if (warmFor === i) warmFor = -1;
        return;
      }
      const v = slideOf(i)?.querySelector('video') ?? null;
      const ahead = v ? bufferedAhead(v) : 0;
      // No buffer info from the player (NaN): its own "can play through" stands in. A reel that failed has nothing to
      // protect (its neighbours warm now), and one that plays without ever reporting a buffer gets them after
      // WARM_MAX_WAIT_MS as long as it isn't starving right then.
      const failed = !!v?.error;
      const waited = performance.now() - since > WARM_MAX_WAIT_MS && !!v && v.readyState >= 3 && Number.isNaN(ahead);
      if (!failed && !waited && (!v || (Number.isNaN(ahead) ? v.readyState < 4 : ahead < WARM_AHEAD_S))) {
        window.setTimeout(tick, 300);
        return;
      }
      warmFor = -1;
      void play(i + 1, true);
      // Cellular / Low Data / Low Power (net-policy.ts): only the next reel warms.
      if (slowNet() || prefetchLevel() !== 'full') return;
      void play(i + 2, true);
      if (i > 0) void play(i - 1, true);
    };
    window.setTimeout(tick, 120);
  };
  /** The reel on screen stalled: neighbours still downloading are dropped (the whole connection goes to it); they warm again once it is safe. */
  const yieldTo = (i: number): void => {
    for (const j of [...withVideo]) {
      if (j === i) continue;
      const w = slideOf(j)?.querySelector('video');
      if (w && bufferedAhead(w) !== Infinity) unload(j);
    }
    scheduleWarm(i);
  };
  /** The reel on screen and when it got there: its time to the first frame tells a slow network apart. */
  let startFor = -1;
  let startAt = 0;
  const play = async (i: number, warmOnly = false): Promise<void> => {
    const el = slideOf(i);
    if (!el || closed) return;
    let v = el.querySelector('video');
    if (v) {
      if (warmOnly) return;
      warm.delete(i);
      if (v.readyState < 2) {
        showState(el, '<span class="spin"></span>');
        rescues.get(v)?.arm(8000);
      }
      v.muted = muted;
      v.loop = endMode === 'loop';
      void v.play().catch(() => {
        if (!v) return;
        muted = true;
        drawMute();
        v.muted = true;
        void v.play().catch(() => undefined);
      });
      return;
    }
    // A downloaded file starts at once: no spinner (the poster stays until its first frame).
    if (!warmOnly && !posts[i]?.local) showState(el, '<span class="spin"></span>');
    try {
      const s = await streamOf(i);
      if (closed || !el.isConnected || (warmOnly ? active === i || !keeps(i) : active !== i)) return;
      if (el.querySelector('video')) return void (warmOnly ? undefined : play(i));
      if (needsNative(s)) {
        if (warmOnly) return;
        // Needs request headers: only the native player can send them (one tap, full screen).
        showState(el, `<button type="button" class="btn" style="width:auto;margin:0" data-snative="${i}">${icon('play.fill', 16)} Play</button>`);
        return;
      }
      v = document.createElement('video');
      v.playsInline = true;
      v.setAttribute('playsinline', '');
      v.muted = muted;
      // Far ahead (3+): the size and length only; nearer reels buffer.
      // Low Data / Low Power Mode: a warm-up reads the size and length only (its first frames load once it is on screen).
      v.preload = (Math.abs(i - active) >= 3 || (warmOnly && prefetchLevel() === 'none')) && !posts[i]?.local ? 'metadata' : 'auto';
      // On a slow network the next reel goes before the thumbnails left in the grid under the feed.
      if (warmOnly && slowNet()) v.setAttribute('fetchpriority', 'high');
      v.loop = endMode === 'loop';
      const resume = (posts[i]?.videoIndex ?? 0) > 0 ? undefined : resumeMap.get(`${srcOf(posts[i]).id}|${posts[i]?.id ?? ''}`);
      if (resume) {
        const vv = v;
        vv.addEventListener('loadedmetadata', () => {
          if (vv.currentTime < 1 && Number.isFinite(vv.duration) && resume < vv.duration - 3) vv.currentTime = resume;
        }, { once: true });
      }
      v.addEventListener('playing', () => {
        // A warm-up play (to make iOS buffer it): stop at the first frame, keep the preview over it.
        if (warm.has(i) && active !== i) {
          v?.pause();
          return;
        }
        if (startFor === i) {
          startTimes.push(performance.now() - startAt);
          if (startTimes.length > 4) startTimes.shift();
          startFor = -1;
        }
        showState(el, '');
        el.querySelector('img')?.classList.add('is-hidden');
        // Low-res video: sharpened on a canvas over it (the setting Sharpen Low-Res Videos; it turns itself off
        // when the phone can't keep up or the frames can't be read).
        const vv = v;
        if (vv && sharpOn && (vv.crossOrigin === 'anonymous' || vv.currentSrc.startsWith(location.origin)) && !sharpeners.has(vv)) {
          // The sharpener is its own script (ui-ero-player.js): started as soon as it is loaded, if this video still plays.
          const start = (ui: EroPlayerUi): void => {
            if (sharpeners.has(vv) || vv.paused || !vv.isConnected) return;
            const sh = ui.sharpenVideo(vv, el);
            if (sh) sharpeners.set(vv, sh);
          };
          const ui = eroPlayerScript.loaded();
          if (ui) start(ui);
          else eroPlayerScript.load().then(start, () => undefined);
        }
      });
      v.addEventListener('waiting', () => {
        if (active !== i) return;
        showState(el, '<span class="spin"></span>');
        if (!posts[i]?.local) yieldTo(i);
      });
      // The total length as soon as the video knows it (lists without a length show it too).
      const tl = el.querySelector<HTMLElement>('.tn-m-stime');
      const bar = el.querySelector<HTMLElement>('.tn-m-sprog i');
      v.addEventListener('loadedmetadata', () => {
        if (tl && v && Number.isFinite(v.duration) && v.duration > 0 && !tl.textContent?.includes('/')) setText(tl, formatDuration(Math.round(v.duration)));
      });
      v.addEventListener('timeupdate', () => {
        if (!v) return;
        if (bar && Number.isFinite(v.duration) && v.duration > 0) bar.style.width = `${(v.currentTime / v.duration) * 100}%`;
        // Time and length, always readable while the controls show (no need to hold the timeline).
        if (tl && Number.isFinite(v.duration) && v.duration > 0) setText(tl, `${formatDuration(Math.floor(v.currentTime))} / ${formatDuration(Math.round(v.duration))}`);
        record(i, v);
      });
      v.addEventListener('ended', () => {
        if (v) record(i, v, true);
        if (endMode === 'shuffle') {
          // A random reel not played yet in this feed (more are loaded when few are left); next if none.
          const left: number[] = [];
          for (let j = 0; j < posts.length; j++) if (j !== i && !played.has(j)) left.push(j);
          if (left.length < 4 && (hasNext || pending.length)) void more();
          goTo(left[Math.floor(Math.random() * left.length)] ?? i + 1);
          return;
        }
        goTo(i + 1, true);
      });
      // A failure is never shown while a route is left: reload, a fresh address, the relay, the re-tag, the native
      // player (video-rescue.ts); the poster and spinner stay up meanwhile.
      const x = posts[i];
      const vv = v;
      const file = x?.local ? x.localFile : undefined;
      // Starts on the stream's top version; its real size goes to the core (play-quality.ts).
      const sid = srcOf(x).id;
      const of = { sourceId: sid, postId: x?.id ?? '', index: x?.videoIndex ?? 0 };
      const watch = watchQuality(v, s, { ...of, ...(x?.height !== undefined ? { claimed: x.height } : {}), base: pageUrl, onFacts: (f) => adoptFacts(sid, of.postId, f) });
      watches.set(v, { watch, stream: s });
      if (!el.dataset.qinfo) {
        el.dataset.qinfo = '1';
        longPressInfo(el, () => {
          const cur = el.querySelector('video');
          return cur ? (watches.get(cur)?.watch ?? null) : null;
        });
      }
      rescues.set(
        v,
        rescueVideo({
          v,
          sourceId: srcOf(x).id,
          postId: x?.id ?? '',
          stream: s,
          pageUrl: (st) => watch.pick(st),
          quality: watch,
          // A downloaded file never goes to the network: the same file once more, then the native player on it.
          ...(x?.local ? { routes: ['reload', 'native'] as VideoRoute[] } : {}),
          fresh: () => {
            streams.delete(i);
            askFresh.add(i);
            const y = posts[i];
            if (y) resolved.delete(`${srcOf(y).id}|${y.id}|${y.videoIndex ?? 0}`);
            return streamOf(i);
          },
          wanted: () => !closed && active === i && vv.isConnected,
          spin: () => {
            if (active === i) showState(el, '<span class="spin"></span>');
          },
          fail: (why) =>
            x?.local
              ? showState(el, `<span>${icon('exclamationmark.triangle', 22)} This download's file is missing.</span><span class="tn-m-why">${esc(why)}</span>${x.downloadId ? `<button type="button" class="btn alt" style="width:auto;margin:0" data-sremove="${i}">Remove</button>` : ''}`)
              : showState(el, `<span>${icon('exclamationmark.triangle', 22)} This video didn't load.</span><span class="tn-m-why">${esc(why)}</span><button type="button" class="btn alt" style="width:auto;margin:0" data-sretry="${i}">Try Again</button>`),
          native: (st) =>
            upscaleOn()
              .then((upscale) =>
                playNative(file ? { url: `file://${file}`, headers: {}, startAt: vv.currentTime, upscale } : { ...nativeSrc(st), headers: st.headers ?? {}, startAt: 0, upscale, ...(st.retag ? { retag: true } : {}) }, { ...of, stream: st }),
              )
              .then(() => undefined),
        }),
      );
      // A starving buffer pauses cleanly with the spinner (never a slow-motion picture) and plays on at 3 s ahead;
      // downloads play from the phone and are never held.
      if (!x?.local) {
        guards.set(
          v,
          guardStarvation(v, {
            wanted: () => !closed && active === i && vv.isConnected,
            onHold: () => {
              showState(el, '<span class="spin"></span>');
              yieldTo(i);
              watch.noteHold();
            },
            onResume: () => showState(el, ''),
          }),
        );
      }
      if (x) fitTall(v, el, [srcOf(x).id, x.base?.id ?? x.id, x.videoIndex ?? 0]);
      else fitTall(v, el);
      const playUrl = playSrc(s, pageUrl) ?? s.url;
      corsForLocal(v, playUrl);
      v.src = playUrl;
      el.prepend(v);
      withVideo.add(i);
      if (!warmOnly) rescues.get(v)?.arm(8000);
      if (warmOnly) {
        // iOS only buffers a video that has been asked to play: a muted play, paused on its first frame.
        warm.add(i);
        v.muted = true;
        void v.play().catch(() => v?.load());
        return;
      }
      await v.play().catch(async (err: unknown) => {
        // Sound needs a tap on some systems: play muted and show the sound button state (a load error is the
        // video's own error event, not a reason to mute).
        if (!v || closed || (err as { name?: string }).name !== 'NotAllowedError') return;
        muted = true;
        drawMute();
        await v.play().catch(() => showState(el, `<button type="button" class="btn" style="width:auto;margin:0" data-stap="${i}">${icon('play.fill', 16)} Play</button>`));
      });
    } catch (err) {
      if (closed || active !== i) return;
      // The address lookup failed: asked once more (a fresh lookup) before anything is shown.
      if (!lookupRetried.has(i) && !/verify|sign in|captcha/i.test(errText(err))) {
        lookupRetried.add(i);
        streams.delete(i);
        window.setTimeout(() => void play(i), 600);
        return;
      }
      showState(el, `<div data-err style="display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center"><b>${esc(errTitle(err))}</b><span>${esc(errText(err))}</span><div style="display:flex;gap:8px">${verifyHtml(err, source.id)}<button type="button" class="btn alt" style="width:auto;margin:0" data-retry data-sretry="${i}">Try Again</button></div></div>`);
    }
  };

  const setActive = (i: number): void => {
    if (i === active || closed) return;
    const prev = active;
    active = i;
    ensureWindow(i);
    if (prev >= 0) {
      const pe = slideOf(prev);
      pe?.querySelector('video')?.pause();
      // iOS may drop a paused, off-screen video's picture: the preview goes back over it (no black slide on return).
      pe?.querySelector('img')?.classList.remove('is-hidden');
    }
    played.add(i);
    const pp = prev >= 0 ? posts[prev] : undefined;
    if (pp?.hasVideo && i === prev + 1 && !pp.local && performance.now() - shownAt < 3000) void callCore('media.tasteSignal', { kind: 'skip', sourceId: srcOf(pp).id, post: postOfSlide(pp) }).catch(() => undefined);
    shownAt = performance.now();
    drawFeedSave();
    startFor = i;
    startAt = performance.now();
    void play(i);
    // The next 4 reels' addresses (and the one before) are asked for now, in parallel. Building the next players
    // (and freeing far ones) waits for the swipe's frame to finish: the next one starts buffering a moment later,
    // the one after it (and the one before, for a swipe back) after that; on a slow network only the next one.
    resolveAround(i);
    // Downloaded files: the neighbours are mounted and buffering at once (no network to share).
    if (posts[i]?.local) {
      for (const j of [...withVideo]) if (!keeps(j)) unload(j);
      void play(i + 1, true);
      void play(i + 2, true);
      if (i > 0) void play(i - 1, true);
      if (i >= posts.length - 8) void more();
      return;
    }
    if (slowNet()) lowerGridImages();
    window.setTimeout(() => {
      if (closed || active !== i) return;
      for (const j of [...withVideo]) if (!keeps(j)) unload(j);
    }, 120);
    scheduleWarm(i);
    // Well ahead of the end (the core keeps reading as further offsets are asked for).
    if (i >= posts.length - 8) void more();
  };

  // Which slide is on screen, from the scroll offset (no per-slide observers; O(1) per frame).
  let holdUntil = 0;
  const check = (): void => {
    if (closed || performance.now() < holdUntil) return;
    // Read fresh: a cached height goes stale for a frame when the phone turns (scroll runs before the resize watch).
    const h = feed.clientHeight;
    if (!h || !posts.length) return;
    const pos = feed.scrollTop / h;
    const i = Math.max(0, Math.min(posts.length - 1, Math.round(pos)));
    // Reels coming into view keep the frame they show from now on.
    for (const j of [Math.floor(pos), Math.ceil(pos)]) {
      const sl = mounted.get(j);
      if (sl) lockFit(sl);
    }
    ensureWindow(i);
    if (Math.abs(pos - i) <= 0.4) setActive(i);
    // On the "Finding more…" card past the last video: keep pulling.
    else if (pos > posts.length - 0.6) void more();
  };
  let raf = 0;
  feed.addEventListener(
    'scroll',
    () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        check();
      });
    },
    { passive: true },
  );

  // Turning the phone resizes every slide while the scroll offset stays in pixels: the feed landed on another
  // slide (and played another video). While the size changes, the scroll is ignored and the feed is put back
  // on the slide that was playing, at its new size.
  let lastSize = `${feed.clientWidth}x${feed.clientHeight}`;
  const keepSlide = (): void => {
    const size = `${feed.clientWidth}x${feed.clientHeight}`;
    if (size === lastSize || closed) return;
    lastSize = size;
    holdUntil = performance.now() + 700;
    const pin = (): void => {
      if (active >= 0) feed.scrollTop = active * feed.clientHeight;
    };
    pin();
    requestAnimationFrame(() => {
      pin();
      requestAnimationFrame(pin);
    });
    window.setTimeout(pin, 350);
    window.setTimeout(pin, 700);
  };
  const sizeWatch = new ResizeObserver(keepSlide);
  sizeWatch.observe(feed);
  p.onClose(() => sizeWatch.disconnect());

  p.body.addEventListener('click', (ev) => {
    const t = ev.target as Element;
    if (t.closest('[data-fclose]')) return p.close();
    if (t.closest('[data-flike]')) {
      const x = posts[active];
      if (!x) return;
      toggleLike(srcOf(x).id, postOfSlide(x));
      haptic();
      return;
    }
    if (t.closest('[data-fsave]')) {
      const x = posts[active];
      if (!x) return;
      const k = keyOf(x);
      const on = !savedTiles.has(k);
      if (on) savedTiles.add(k);
      else savedTiles.delete(k);
      drawFeedSave();
      haptic();
      // The post as a list shows it (the feed's own fields stripped; a per-video slide saves its whole post).
      const post = postOfSlide(x);
      void callCore<SaveResult>('media.save', { sourceId: srcOf(x).id, post, on })
        .then((r) => {
          noteSaveCount(r);
          toast(on ? 'Saved' : 'Removed from Saved');
          savedChanged({ key: k, on });
        })
        .catch((err: unknown) => {
          if (on) savedTiles.delete(k);
          else savedTiles.add(k);
          drawFeedSave();
          drawTileSaves(k);
          toast(errText(err), true);
        });
      return;
    }
    if (t.closest('[data-fmute]')) {
      muted = !muted;
      localStorage.setItem(FEED_MUTE_KEY, muted ? '1' : '0');
      drawMute();
      return;
    }
    const retry = t.closest<HTMLElement>('[data-sretry]');
    if (retry) {
      const i = Number(retry.dataset.sretry);
      streams.delete(i);
      askFresh.add(i);
      lookupRetried.delete(i);
      const x = posts[i];
      if (x) resolved.delete(`${srcOf(x).id}|${x.id}|${x.videoIndex ?? 0}`);
      unload(i);
      void play(i);
      return;
    }
    // A download whose file is gone: removed from Downloads, and the feed moves on.
    const rm = t.closest<HTMLElement>('[data-sremove]');
    if (rm) {
      const i = Number(rm.dataset.sremove);
      const id = posts[i]?.downloadId;
      if (!id) return;
      void (async () => {
        await TachiNative.deleteDownload({ id }).catch(() => undefined);
        await callCore('media.downloadRemove', { id }).catch(() => undefined);
        for (const w of downloadWatchers) w();
        toast('Download removed');
        goTo(i + 1, true);
      })();
      return;
    }
    const tapPlay = t.closest<HTMLElement>('[data-stap]');
    if (tapPlay) {
      const v = slideOf(Number(tapPlay.dataset.stap))?.querySelector('video');
      void v?.play().catch(() => undefined);
      return;
    }
    const nat = t.closest<HTMLElement>('[data-snative]');
    if (nat) {
      const i = Number(nat.dataset.snative);
      void Promise.all([streamOf(i), upscaleOn()])
        .then(([s, upscale]) => playNative({ ...nativeSrc(s), headers: s.headers ?? {}, startAt: 0, upscale, ...(s.retag ? { retag: true } : {}) }, { sourceId: srcOf(posts[i]).id, postId: posts[i]?.id ?? '', index: posts[i]?.videoIndex ?? 0, stream: s }))
        .catch((err: unknown) => toast(errText(err), true));
      return;
    }
    if (t.closest('button, a, [data-scrub]')) return;
    const sv = t.closest<HTMLElement>('[data-slide]')?.querySelector('video');
    if (!sv || sv.error) {
      // Nothing playing yet (loading, or an error card): a tap still shows/hides the controls.
      if (!t.closest('.tn-m-sstate > *')) p.root.classList.toggle('is-bare');
      return;
    }
    slideTaps(ev);
  });
  // A tap on the video: pause / play; double tap left/right: back/forward 15 s.
  const slideTaps = seekTaps(
    (target, x, y) => {
      const slide = target.closest<HTMLElement>('[data-slide]');
      const v = slide?.querySelector('video');
      if (!slide || !v || v.error) return;
      if (!inMiddle(slide, x, y)) {
        p.root.classList.toggle('is-bare');
        return;
      }
      if (v.paused) {
        void v.play().catch(() => undefined);
        slide.classList.remove('is-paused');
      } else {
        v.pause();
        slide.classList.add('is-paused');
      }
    },
    (target) => {
      const v = target.closest<HTMLElement>('[data-slide]')?.querySelector('video');
      return v && !v.error ? v : null;
    },
  );
  // The timeline: touch the bottom strip and drag (the video pauses, a frame preview follows the finger, the
  // time shows); let go to jump there.
  let scrub: { strip: HTMLElement; slide: HTMLElement; v: HTMLVideoElement; wasPlaying: boolean; t: number } | null = null;
  const moveScrub = (x: number): void => {
    if (!scrub) return;
    const { strip, slide, v } = scrub;
    const r = strip.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (x - r.left) / r.width));
    scrub.t = f * v.duration;
    const fill = slide.querySelector<HTMLElement>('.tn-m-sprog i');
    if (fill) fill.style.width = `${f * 100}%`;
    const label = slide.querySelector<HTMLElement>('.tn-m-scrubt');
    if (label) setText(label, `${formatDuration(scrub.t)} / ${formatDuration(v.duration)}`);
    framePreview(strip, v).show(scrub.t, x);
  };
  const endScrub = (commit: boolean): void => {
    if (!scrub) return;
    const { strip, slide, v, wasPlaying, t } = scrub;
    scrub = null;
    slide.classList.remove('is-scrubbing');
    framePreview(strip, v).hide();
    if (commit) seekTo(v, Math.min(t, Math.max(0, v.duration - 0.25)));
    if (wasPlaying) void v.play().catch(() => undefined);
  };
  feed.addEventListener('pointerdown', (ev) => {
    const strip = (ev.target as Element).closest<HTMLElement>('[data-scrub]');
    const slide = strip?.closest<HTMLElement>('[data-slide]');
    const v = slide?.querySelector('video');
    if (!strip || !slide || !v || v.error || !Number.isFinite(v.duration) || v.duration <= 0) return;
    ev.preventDefault();
    strip.setPointerCapture(ev.pointerId);
    scrub = { strip, slide, v, wasPlaying: !v.paused, t: v.currentTime };
    v.pause();
    slide.classList.add('is-scrubbing');
    moveScrub(ev.clientX);
  });
  feed.addEventListener('pointermove', (ev) => {
    if (scrub) moveScrub(ev.clientX);
  });
  feed.addEventListener('pointerup', () => endScrub(true));
  feed.addEventListener('pointercancel', () => endScrub(false));

  // Backgrounded or another screen on top: stop the sound.
  const onHide = (): void => {
    if (document.hidden) slideOf(active)?.querySelector('video')?.pause();
  };
  document.addEventListener('visibilitychange', onHide);
  p.onClose(() => {
    closed = true;
    unwatch?.();
    cancelAnimationFrame(raf);
    document.removeEventListener('visibilitychange', onHide);
    const here = posts[active];
    if (here) rememberFeedPlace(placeKey, keyOf(here));
    // The list underneath lands on the reel the feed closed on (while the feed still covers it: no jump seen).
    if (here) start?.onLand?.(here);
    for (const j of [...mounted.keys()]) unload(j);
    streams.clear();
    if (progressed) flushProgress();
  });
  if (start && start.posts.length) {
    // Opened from a tapped video: the list's videos so far, scrolled to that one; then the list's next pages.
    for (const x of start.posts) seenFeed.add(keyOf(x));
    page = start.nextPage;
    hasNext = start.hasNext;
    const at = Math.min(Math.max(0, start.index), start.posts.length - 1);
    posts.push(...start.posts.slice(0, Math.max(FEED_PAGE, at + FEED_WINDOW + 1)));
    pending.push(...start.posts.slice(posts.length));
    sizeFeed();
    ensureWindow(at);
    requestAnimationFrame(() => goTo(at));
  } else void more();
  return p;
}

/** Where each feed was left (one key, the 50 most recent feeds; a week), for "continue where I was". */
const FEED_PLACES_KEY = 'tachinovel.v2.feedPlaces';
function feedPlaces(): Record<string, { id: string; at: number }> {
  try {
    const v = JSON.parse(localStorage.getItem(FEED_PLACES_KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, { id: string; at: number }>) : {};
  } catch {
    return {};
  }
}
function feedPlace(key: string): string | null {
  const hit = feedPlaces()[key];
  if (hit?.id && hit.at && Date.now() - hit.at < 7 * 86_400_000) return hit.id;
  // An older build kept one key per feed: read it once, then it goes.
  const oldKey = `tachinovel.v2.feedPlace:${key}`;
  try {
    const old = JSON.parse(localStorage.getItem(oldKey) ?? 'null') as { id?: string; at?: number } | null;
    localStorage.removeItem(oldKey);
    if (old?.id && old.at && Date.now() - old.at < 7 * 86_400_000) return old.id;
  } catch {
    // nothing saved
  }
  return null;
}
/**
 * Looks up ahead the reel a feed will open on (where it was left, else `fallback`: the list's newest video), so Play
 * starts on a kept post page and video address (core media.warmVideo: background work, skipped in Low Data / Low
 * Power Mode). Once per reel per launch.
 */
export function warmFeedStart(source: MediaSourceInfo, title: string, fallback?: { sourceId: string; postId: string }): void {
  const place = feedPlace(`${source.id}:${title}`);
  const bar = place?.indexOf('|') ?? -1;
  const target = place && bar > 0 ? { sourceId: place.slice(0, bar), postId: place.slice(bar + 1) } : fallback;
  if (!target) return;
  const k = `${target.sourceId}|${target.postId}`;
  if (warmed.has(k) || resolvedGet(`${k}|0`)) return;
  warmed.add(k);
  void callCore('media.warmVideo', target).catch(() => warmed.delete(k));
}
const warmed = new Set<string>();
function rememberFeedPlace(key: string, id: string): void {
  try {
    const all = feedPlaces();
    all[key] = { id, at: Date.now() };
    const keep = Object.entries(all)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, 50);
    localStorage.setItem(FEED_PLACES_KEY, JSON.stringify(Object.fromEntries(keep)));
  } catch {
    // storage full: no place memory
  }
}

/** Text of an element that only ever holds text: the text node changes in place (no child-list change per tick). */
function setText(el: HTMLElement, txt: string): void {
  const n = el.firstChild;
  if (n && n.nodeType === Node.TEXT_NODE && !n.nextSibling) {
    if (n.nodeValue !== txt) n.nodeValue = txt;
  } else if (el.textContent !== txt) el.textContent = txt;
}

/** A jump in a video: to the nearest keyframe where the engine can (an instant picture), else exact. */
function seekTo(v: HTMLVideoElement, t: number): void {
  if (typeof v.fastSeek === 'function') v.fastSeek(t);
  else v.currentTime = t;
}

/** 1234 → 1.2K, 3400000 → 3.4M. */
function compact(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1).replace(/\.0$/, '')}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}


// ---------------------------------------------------------------------------------------------------------------
// Universal search: one query across every gallery source (results stream in, one row per source)

const RECENT_KEY = 'tachinovel.v2.gallerySearches';

function recentSearches(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 12) : [];
  } catch {
    return [];
  }
}

function rememberSearch(q: string): void {
  try {
    const next = [q, ...recentSearches().filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 12);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // storage blocked: no history
  }
}

/** What the filter sheet offers across every source: anything at least one source can do. */
function allSections(list: MediaSourceInfo[]): FilterSections {
  const per = list.map((s) => sectionsFor(s.filters, seenOf(s.id), true));
  // The core sorts any row it can't have the site sort (media.list), so every sort is offered there.
  const sorts: MediaSort[] = [...MEDIA_SORT_ORDER.filter((k) => k !== 'views' && k !== 'rating' ? true : per.some((x) => x.sorts.includes(k))), ...(tasteReady() ? (['foryou'] as const) : [])];
  return { sorts, length: per.some((x) => x.length), quality: per.some((x) => x.quality), within: per.some((x) => x.within), type: true };
}
const MEDIA_SORT_ORDER = ['relevance', 'newest', 'views', 'rating', 'longest', 'shortest', 'quality'] as const;

/** Genres + categories for search (fetched once per app run; media.genres caches on the core side too). */
let genreIndex: { from: Promise<GenrePayload>; list: Promise<GenreIndex> } | null = null;
/** Genres (categories first) with their names normalised once, for matching on every search. */
interface GenreIndex {
  list: GenreEntry[];
  names: string[][];
}
function genresForSearch(): Promise<GenreIndex> {
  const from = genrePayload();
  if (genreIndex?.from !== from) {
    genreIndex = {
      from,
      list: from
        .then(async (r) => {
          const list = [...(r.categories ?? []), ...r.genres];
          // Normalised in slices so a 15,000-genre list never blocks a frame for long.
          const names: string[][] = [];
          for (let i = 0; i < list.length; i += 1500) {
            for (const g of list.slice(i, i + 1500)) names.push([g.name, ...(g.aka ?? [])].map(norm));
            if (i + 1500 < list.length) await new Promise<void>((res) => setTimeout(res, 0));
          }
          return { list, names };
        })
        .catch(() => ({ list: [], names: [] })),
    };
  }
  return genreIndex.list;
}

// Half-written leftovers in the download folders go, and once, what the removed Enhance feature left (download-measure.ts).
if (Capacitor.isNativePlatform()) startDownloadsCleanup();

/** Whether the native player can upscale here (iOS 26+), asked once; false on the PC and older builds. */
let capsAsk: Promise<{ upscale: boolean }> | null = null;
export function videoCaps(): Promise<{ upscale: boolean }> {
  capsAsk ??= TachiNative.videoCaps().catch(() => ({ upscale: false }));
  return capsAsk;
}

/**
 * The native full-screen player (GalleryVideo.swift) with the app-wide Fill / Fit choice; a pinch there comes back in
 * the answer and is remembered here too.
 */
function playNative(opts: Parameters<typeof TachiNative.playVideo>[0], of?: { sourceId: string; postId: string; index: number; stream?: MediaStream }): ReturnType<typeof TachiNative.playVideo> {
  return TachiNative.playVideo({ ...opts, fill: videoFit() === 'fill' }).then((r) => {
    adoptNativeFit(r.fill);
    // The native player's picture when it closed (builds after 434): the top version or a single file is the truth.
    const st = of?.stream;
    const proven = opts.quality ? opts.quality.top : st ? st.type === 'mp4' || !st.variants : /^file:/i.test(opts.url);
    if (of && proven && r.width && r.height && r.width > 0 && r.height > 0) {
      const q = opts.quality;
      void reportMeasured({ sourceId: of.sourceId, postId: of.postId, index: of.index, how: 'play', width: r.width, height: r.height, ...(q?.top && q.bitrate ? { bitrate: q.bitrate } : {}), ...(q?.top && q.codecs ? { codecs: q.codecs } : {}) }).then((f) => f && adoptFacts(of.sourceId, of.postId, f));
    }
    return r;
  });
}

/** The page players' quality watches, by element (the full-screen button passes the info line to the native player). */
const watches = new WeakMap<HTMLVideoElement, { watch: QualityWatch; stream: MediaStream }>();
function currentQuality(el: HTMLVideoElement): Parameters<typeof TachiNative.playVideo>[0]['quality'] | undefined {
  const w = watches.get(el);
  if (!w) return undefined;
  const q = nativeSrc(w.stream).quality;
  return q ? { ...q, top: w.watch.onTop() } : undefined;
}

/** A proven size came back from the core: the drawn post and its tiles on screen show it (play-quality.ts). */
function adoptFacts(sourceId: string, postId: string, f: QualityFacts): void {
  const p = tilePosts.get(`${sourceId}|${postId}`);
  if (p) {
    p.height = f.height;
    if (f.soft !== undefined) p.soft = f.soft;
    else delete p.soft;
  }
  const text = qualityBadge(f.height, f.soft);
  if (!text) return;
  for (const t of document.querySelectorAll<HTMLElement>(`.tn-m-tile[data-post="${window.CSS.escape(postId)}"] .tn-m-meta b`)) t.textContent = text;
  for (const t of document.querySelectorAll<HTMLElement>(`[data-slide-post="${window.CSS.escape(`${sourceId}|${postId}`)}"] [data-squality]`)) t.textContent = text + (t.hasAttribute('data-sep') ? ' · ' : '');
}

/** True when full screen should go to the native player to sharpen the video (setting on + phone can). */
async function upscaleOn(): Promise<boolean> {
  const [caps, prefs] = await Promise.all([videoCaps(), callCore<{ upscale: boolean }>('media.prefs').catch(() => ({ upscale: false }))]);
  return caps.upscale && prefs.upscale;
}

export function openGallerySearch(initial = ''): Panel {
  ensureStyle();
  const screen = { t: 'search' as const, query: initial };
  const p = mediaPanel('Search Galleries', 'media-search', screen);
  let query = '';
  let filters: MediaFilters = loadFilters('*');
  let gen = 0;
  const run = limiter4();
  p.onClose(() => (gen = -1));

  const list = (): MediaSourceInfo[] => sources ?? [];
  void genresForSearch();
  p.body.innerHTML = `<div class="tn-m-search"><div class="search tn-m-sfield" role="search"><div class="search-box">${icon('magnifyingglass', 16, 'search-icon')}<input type="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="Search all galleries" placeholder="Search all galleries" data-search></div></div>${filterButton(filters)}<button type="button" class="tn-m-wbtn" data-swatch aria-label="Watch the videos found, swipe feed">${icon('play.fill', 14)}Watch</button></div>${filterSummary(filters)}<div data-results></div>`;
  const input = p.body.querySelector<HTMLInputElement>('[data-search]') as HTMLInputElement;
  const results = p.body.querySelector<HTMLElement>('[data-results]') as HTMLElement;

  const idle = (): void => {
    const recent = recentSearches();
    results.innerHTML = recent.length
      ? `<div class="sec" style="display:flex;justify-content:space-between;align-items:center;padding-left:0;padding-right:0">Recent<button type="button" class="link" data-clear-recent>Clear</button></div><div class="tn-m-chips tn-m-fchips">${recent.map((q) => `<button type="button" class="tn-m-chip" data-recent="${esc(q)}">${esc(q)}</button>`).join('')}</div>`
      : emptyHtml('Search Everything', `One search across ${list().length} gallery source${list().length === 1 ? '' : 's'}: people, posts and videos. Filters apply to all of them.`);
  };

  const search = (): void => {
    const mine = ++gen;
    const srcs = list();
    if (!query) {
      idle();
      return;
    }
    rememberSearch(query);
    const sec = allSections(srcs);
    const f = fitTo(filters, sec);
    const people = srcs.filter((s) => s.kinds?.includes('person'));
    results.innerHTML = `<section data-ctx></section>${people.length ? '<section data-people hidden><div class="sec" style="padding-left:0">People</div><div class="tn-m-shelf" data-pshelf></div></section>' : ''}${srcs
      .map(
        (s, i) =>
          `<section data-row="${i}"><div class="sec" style="display:flex;justify-content:space-between;align-items:center;padding-left:0;padding-right:0"><span class="ellipsis">${esc(s.name)}</span><button type="button" class="link" data-all="${i}">See All</button></div><div class="tn-m-shelf">${'<span class="tn-m-tile skel"></span>'.repeat(3)}</div></section>`,
      )
      .join('')}<p class="note" data-none hidden style="padding-left:0;margin-top:18px"></p>`;
    const none: string[] = [];
    const noteNone = (name: string): void => {
      none.push(name);
      const el = results.querySelector<HTMLElement>('[data-none]');
      if (!el) return;
      el.hidden = false;
      el.textContent = `No results on ${none.join(', ')}.`;
    };
    void context(mine, srcs);
    const cards = new Map<string, { source: MediaSourceInfo; g: GroupCard }>();
    // People: names that match across sources (each card opens that source's gallery for them). Asked after the
    // post rows (queued below first), so the rows land after one round trip.
    const askPeople = (): void => {
    for (const s of people) {
      void run(() => callCore<MediaPage<GroupCard>>('media.groups', { sourceId: s.id, kind: 'person', page: 1, query }))
        .then((res) => {
          if (gen !== mine) return;
          for (const g of res.items.slice(0, 8)) cards.set(`${s.id}|${g.kind}|${g.id}`, { source: s, g });
          const box = results.querySelector<HTMLElement>('[data-people]');
          const shelf = results.querySelector<HTMLElement>('[data-pshelf]');
          if (!box || !shelf || cards.size === 0) return;
          box.hidden = false;
          shelf.innerHTML = rankByMatch([...cards.entries()], query, ([, c]) => c.g.name)
            .map(
              ([k, { source, g }]) =>
                `<button type="button" class="tn-m-gcard" data-k="${esc(g.kind)}" data-pcard="${esc(k)}" aria-label="${esc(g.name)} on ${esc(source.name)}"><span class="tn-m-av">${img(g.cover, '', relayOf(source))}</span><span class="tn-m-gname">${esc(g.name)}</span><span class="tn-m-gcount">${esc(source.name)}</span></button>`,
            )
            .join('');
          fadeIn(shelf);
        })
        .catch(() => undefined); // people are extras: the post rows show the source's error
    }
    };
    results.onclick = (ev) => {
      const t = ev.target as Element;
      const gk = t.closest<HTMLElement>('[data-gkey]');
      if (gk) {
        const g = ctxGenres.get(gk.dataset.gkey ?? '');
        if (g && tapOk()) openGenre(g);
        return;
      }
      const fc = t.closest<HTMLElement>('[data-fcard]');
      if (fc) {
        const hit = ctxFollows[Number(fc.dataset.fcard)];
        if (hit && tapOk()) openGroup(hit.source, hit.g);
        return;
      }
      const hp = t.closest<HTMLElement>('[data-hpost]');
      if (hp) {
        const hit = ctxSeen[Number(hp.dataset.hpost)];
        if (hit && tapOk()) openPost(hit.source, hit.post);
        return;
      }
      const sq = t.closest<HTMLElement>('[data-suggest]');
      if (sq) {
        input.value = sq.dataset.suggest ?? '';
        submit();
        return;
      }
      const card = t.closest<HTMLElement>('[data-pcard]');
      if (!card) return;
      const hit = cards.get(card.dataset.pcard ?? '');
      if (hit && tapOk()) openGroup(hit.source, hit.g);
    };
    srcs.forEach((s, i) => {
      const section = results.querySelector(`[data-row="${i}"]`) as HTMLElement;
      const shelf = section.querySelector('.tn-m-shelf') as HTMLElement;
      const posts = new Map<string, MediaPost>();
      const mineSec = sectionsFor(s.filters, seenOf(s.id), true);
      const rowFilters = (): MediaFilters => ({ ...fitTo(f, { ...mineSec, type: true }), ...(f.minMinutes !== undefined ? { minMinutes: f.minMinutes } : {}), ...(f.maxMinutes !== undefined ? { maxMinutes: f.maxMinutes } : {}), ...(f.minHeight !== undefined ? { minHeight: f.minHeight } : {}) });
      const rowLane = `search-all:${s.id}`;
      const plainRow: FeedLoader = (page) => callCore<MediaPage<MediaPost>>('media.search', { sourceId: s.id, query, page, filters: rowFilters() });
      // A filter or sort: the core's deep list (one order across many pages; no sorting or filtering of a page here).
      const deepRow = (): Deep | null =>
        !deepMissing && wantsDeep('all', rowFilters()) ? deepList({ list: 'search', sourceId: s.id, query, filters: rowFilters(), lane: rowLane }, plainRow, () => gen === mine && section.isConnected, 2) : null;
      let rowDeep: Deep | null = null;
      wireGrid(
        section,
        { source: s, posts, feed: () => ({ title: `“${query}” · ${s.name}`, load: rowDeep?.load ?? plainRow, nextPage: 2, hasNext: true, chip: rowFilters().type ?? 'all' }) },
        new Map(),
      );
      section.querySelector('[data-all]')?.addEventListener('click', () => {
        if (tapOk()) openSource(s, { query });
      });
      const load = (): void => {
        const deep = deepRow();
        rowDeep = deep;
        if (deep?.opts.progress) {
          // The row's skeleton shows how far the gathering got.
          deep.opts.progress.set = (t) => {
            if (gen !== mine || !t || shelf.querySelector('.tn-m-tile[data-post]')) return;
            let note = section.querySelector<HTMLElement>('[data-rowprog]');
            if (!note) {
              shelf.insertAdjacentHTML('afterend', '<p class="note" data-rowprog style="padding-left:0"></p>');
              note = section.querySelector<HTMLElement>('[data-rowprog]');
            }
            if (note) note.textContent = t;
          };
        }
        void run(() => (deep ? deep.load(1) : plainRow(1)))
          .then((res) => {
            section.querySelector('[data-rowprog]')?.remove();
            if (gen !== mine) return;
            noteMeta(s.id, res.items);
            // A filter or sort: the core's list comes filtered and in one order (nothing re-sorted here). No filter:
            // the site's results, best matches first unless the most popular come first.
            const items = deep || listOrder === 'popular' ? res.items : rankByMatch(res.items, query, (x) => `${x.title} ${(x.groups ?? []).map((g) => g.name).join(' ')}`);
            if (!items.length) {
              section.remove();
              noteNone(s.name);
              return;
            }
            shelf.innerHTML = items.map((post) => (posts.set(post.id, post), postTile(post, undefined, s))).join('');
            fadeIn(shelf);
          })
          .catch((err: unknown) => {
            if (gen !== mine) return;
            shelf.innerHTML = errBox(err, s.id, true);
            shelf.querySelector('[data-retry]')?.addEventListener('click', load);
          });
      };
      load();
    });
    askPeople();
  };

  /**
   * Matches on this phone, shown above the source rows the moment the search runs: genres and categories whose
   * name or alias fits (one tap = that genre across every source, usually more exact than a site's text search),
   * people you follow, and posts you've opened; a "did you mean" when the words look like a typo of a genre.
   */
  const ctxGenres = new Map<string, GenreEntry>();
  let ctxFollows: { source: MediaSourceInfo; g: GroupCard }[] = [];
  let ctxSeen: { source: MediaSourceInfo; post: MediaPost }[] = [];
  const context = async (mine: number, srcs: MediaSourceInfo[]): Promise<void> => {
    const byId = new Map(srcs.map((s) => [s.id, s]));
    // The rows paint first; this runs once the main thread is free.
    await new Promise<void>((res) => setTimeout(res, 0));
    const [gidx, follows, hist] = await Promise.all([
      genresForSearch(),
      callCore<FollowEntry[]>('media.follows').catch(() => [] as FollowEntry[]),
      callCore<HistoryEntry[]>('media.history').catch(() => [] as HistoryEntry[]),
    ]);
    const box = results.querySelector<HTMLElement>('[data-ctx]');
    if (gen !== mine || !box) return;
    const gHits = bestMatchesNorm(gidx.list, gidx.names, query, 2, 8);
    ctxGenres.clear();
    for (const g of gHits) ctxGenres.set(g.key, g);
    ctxFollows = bestMatches(
      follows.filter((x) => byId.has(x.sourceId)),
      query,
      (x) => [x.group.name],
      2,
      12,
    ).map((x) => ({ source: byId.get(x.sourceId) as MediaSourceInfo, g: { ...x.group, ...(x.cover ? { cover: x.cover } : {}) } }));
    const seenIds = new Set<string>();
    ctxSeen = bestMatches(
      hist.filter((h) => byId.has(h.sourceId) && !seenIds.has(`${h.sourceId}|${h.post.id}`) && seenIds.add(`${h.sourceId}|${h.post.id}`)),
      query,
      (h) => [h.post.title],
      2,
      12,
    ).map((h) => ({ source: byId.get(h.sourceId) as MediaSourceInfo, post: { ...h.post } }));
    const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;
    let html = '';
    if (gHits.length) {
      html += `<div class="sec" style="padding-left:0">Genres</div><div class="tn-m-genrow" data-search-genres>${gHits
        .map((g) => genreCard(g, { attrs: `data-gkey="${esc(g.key)}"`, sub: g.members ? plural(g.members.length, 'genre') : plural(g.sources.length, 'source') }))
        .join('')}</div>`;
    } else {
      const guess = didYouMean(query, [...gidx.list.map((g) => g.name), ...follows.map((x) => x.group.name)], gidx.names.map((n) => n[0] ?? ''));
      if (guess) html += `<p class="note" style="padding-left:0;margin-top:12px">Did you mean <button type="button" class="link" data-suggest="${esc(guess)}">${esc(guess)}</button>?</p>`;
    }
    if (ctxFollows.length) {
      html += `<div class="sec" style="padding-left:0">Following</div><div class="tn-m-shelf">${ctxFollows
        .map(({ source, g }, i) => `<button type="button" class="tn-m-gcard" data-k="${esc(g.kind)}" data-fcard="${i}" aria-label="${esc(g.name)} on ${esc(source.name)}"><span class="tn-m-av">${img(g.cover, '', relayOf(source))}</span><span class="tn-m-gname">${esc(g.name)}</span><span class="tn-m-gcount">${esc(source.name)}</span></button>`)
        .join('')}</div>`;
    }
    if (ctxSeen.length) {
      html += `<div class="sec" style="padding-left:0">You Opened</div><div class="tn-m-shelf">${ctxSeen
        .map(({ source, post }, i) => postTile(post, undefined, source).replace('data-post=', `data-hpost="${i}" data-x=`))
        .join('')}</div>`;
    }
    box.innerHTML = html;
    if (html) fadeIn(box);
    genreArt(box);
  };

  let debounce = 0;
  const submit = (): void => {
    clearTimeout(debounce);
    const q = input.value.trim();
    if (q === query) return;
    query = q;
    screen.query = query;
    saveGalleryStack();
    search();
  };
  input.addEventListener('input', (ev) => {
    clearTimeout(debounce);
    if ((ev).isComposing) return;
    debounce = window.setTimeout(submit, 700);
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || ev.isComposing) return;
    submit();
    input.blur();
  });
  p.body.addEventListener('click', (ev) => {
    const t = ev.target as Element;
    const r = t.closest<HTMLElement>('[data-recent]');
    if (r) {
      input.value = r.dataset.recent ?? '';
      submit();
      return;
    }
    if (t.closest('[data-clear-recent]')) {
      localStorage.removeItem(RECENT_KEY);
      idle();
      return;
    }
    if (t.closest('[data-filters]')) {
      if (!tapOk()) return;
      const sec = allSections(list());
      void openFilterSheet(fitTo(filters, sec), sec, defaultOrderLabel()).then((next) => {
        if (!next || !p.body.isConnected) return;
        setFilters(next);
      });
      return;
    }
    if (t.closest('[data-fclear]')) setFilters({});
    if (t.closest('[data-swatch]')) {
      const q = input.value.trim();
      if (!q) {
        toast('Search for something first');
        return;
      }
      if (!tapOk()) return;
      const f = fitTo(filters, allSections(list()));
      openMixedFeed(
        `“${q}”`,
        list().map((s) => ({
          source: s,
          load: (page: number) => callCore<MediaPage<MediaPost>>('media.search', { sourceId: s.id, query: q, page, filters: { ...fitTo(f, { ...sectionsFor(s.filters, seenOf(s.id), true), type: true }), type: 'video' } }),
        })),
      );
    }
  });
  const setFilters = (next: MediaFilters): void => {
    if (JSON.stringify(next) === JSON.stringify(filters)) return;
    filters = next;
    saveFilters('*', filters);
    p.body.querySelector('[data-filters]')?.replaceWith(htmlNode(filterButton(filters)));
    p.body.querySelector('[data-fsum]')?.replaceWith(htmlNode(filterSummary(filters)));
    if (query) search();
  };

  if (initial) {
    input.value = initial;
    submit();
  } else {
    idle();
    window.setTimeout(() => input.focus(), 380);
  }
  return p;
}

/** At most 4 searches in flight (a dozen sources answer as they come, without flooding the phone's connection). */
function limiter4(): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const queue: (() => void)[] = [];
  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const go = (): void => {
        active++;
        task()
          .then(resolve, reject)
          .finally(() => {
            active--;
            queue.shift()?.();
          });
      };
      if (active < 4) go();
      else queue.push(go);
    });
}

/** Opens the source's sign-in page (the user signs in there), then refreshes the source list; true when signed in. */
async function signIn(sourceId: string): Promise<boolean> {
  try {
    const r = await callCore<{ signedIn: boolean }>('media.signIn', { sourceId });
    await refreshMediaSources();
    if (r.signedIn) toast('Signed in');
    else toast('Not signed in yet. Finish signing in on the site, then tap Done.', true);
    return r.signedIn;
  } catch (err) {
    toast(errText(err), true);
    return false;
  }
}

function htmlNode(html: string): Element {
  const t = document.createElement('template');
  t.innerHTML = html;
  return t.content.firstElementChild ?? document.createElement('span');
}

/** Install: Browse rows (v1-hooks calls addGalleriesBlock), and refresh the list when sources change. */
export function installGalleries(): void {
  void refreshMediaSources();
  // Back in the app: new account bookmarks come over (at most once a minute).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && sources?.some((x) => x.accountSave)) syncAccountSaves(false);
  });
  // Back online: every error box still on screen tries again by itself.
  window.addEventListener('online', () => {
    for (const b of document.querySelectorAll<HTMLElement>('[data-err] [data-retry], [data-err] [data-again]')) b.click();
  });
  // After iOS restarted the web view (recovery.ts), reopen the gallery screens that were open.
  window.addEventListener('tn-web-recovered', () => void restoreGalleries());
  // "Sign In": the site's own sign-in page in the visible browser sheet, then the error box's retry.
  document.addEventListener('click', (ev) => {
    const b = (ev.target as Element).closest<HTMLButtonElement>('[data-signin]');
    if (!b || b.disabled || !b.dataset.signin) return;
    b.disabled = true;
    void signIn(b.dataset.signin)
      .then((ok) => {
        if (ok) b.closest('[data-err]')?.querySelector<HTMLElement>('[data-retry],[data-again]')?.click();
      })
      .finally(() => (b.disabled = false));
  });
  // "Verify Site": the visible check screen, then the error box's own retry.
  document.addEventListener('click', (ev) => {
    const b = (ev.target as Element).closest<HTMLButtonElement>('[data-verify]');
    if (!b || b.disabled) return;
    b.disabled = true;
    void callCore<{ passed: boolean }>('media.verify', { sourceId: b.dataset.verify })
      .then((r) => {
        if (!r.passed) toast('The site check is still showing. Try again in a moment.', true);
        b.closest('[data-err]')?.querySelector<HTMLElement>('[data-retry],[data-again]')?.click();
      })
      .catch((err: unknown) => toast(errText(err), true))
      .finally(() => (b.disabled = false));
  });
}

// ---------------------------------------------------------------------------------------------------------------
// ERO › Home (ero-home.ts) reuses these.

/** A source (or a followed group) was opened: the core keeps the visit mark; ERO Home redraws its "new" counts. */
export const MEDIA_SEEN = 'tn-media-seen';
function markSeen(sourceId: string, group?: MediaGroupRef): void {
  void callCore<{ at: number | null }>('media.markSeen', { sourceId, ...(group ? { group } : {}) })
    .then((r) => {
      if (r.at !== null) window.dispatchEvent(new CustomEvent(MEDIA_SEEN, { detail: { sourceId, ...(group ? { group } : {}) } }));
    })
    .catch(() => undefined);
}
/** The source list couldn't be read (and nothing was listed before). */
export function gallerySourcesFailed(): boolean {
  return sourcesFailed;
}
/** Is the post (sourceId|postId) in Saved, as last known? */
export function isSavedKey(key: string): boolean {
  return savedTiles.has(key);
}
/** Saved changed anywhere (one post, or undefined = re-read): returns the unsubscribe. */
export function watchSaved(fn: () => void): () => void {
  const w = (): void => fn();
  savedWatchers.add(w);
  return () => savedWatchers.delete(w);
}
export { addSource, emptyHtml, errBox, errText, fadeIn, genrePayload, haptic, img, openMixedFeed, openPeek, openWatchAll, pager, postTile, relayOf, tapOk };
export { ensureStyle as ensureGalleryStyle };
/** ERO screens built elsewhere (ERO Home's See All lists, src/ui/ero-home/see-all.ts) slide in like these. */
export { mediaPanel as galleryPanel };
export type { FeedPost, FollowEntry, GenreEntry, HistoryEntry };
