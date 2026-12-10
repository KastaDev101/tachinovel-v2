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
import type { GroupKind, MediaFilterSupport, MediaFilters, MediaGroupRef, MediaPage, MediaPhoto, MediaPost, MediaPostDetail, MediaStream, PostFilter } from '../../core/media/contract.ts';
import { openFilterSheet } from './filter-sheet.tsx';
import { activeCount, fitTo, type FilterSections, formatDuration, loadFilters, qualityLabel, saveFilters, sectionsFor, summary } from './media-filters.ts';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { callCore } from '../capacitor-client.ts';
import { TachiNative } from '../native/prelude.ts';
import { confirmStep, esc, icon, panel, type Panel, toast } from '../native/panel.ts';
import { peekStart, resumeAt, shortDate } from './media-time.ts';
import { bestMatches, didYouMean, rankByMatch } from './search-rank.ts';
import { type Sharpener, sharpenVideo } from './sharpen.ts';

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
type PostDetail = MediaPostDetail & { position?: number; duration?: number; following: string[]; saved?: boolean };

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
  files: { name: string; kind: 'photo' | 'video'; bytes: number }[];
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
  if (s.retag === true) return null;
  const h = s.headers ?? {};
  if (Object.keys(h).length === 0) return s.url;
  if (s.type !== 'mp4' || !/^https:/i.test(s.url) || !Capacitor.isNativePlatform()) return null;
  return `tnvid://v?u=${encodeURIComponent(s.url)}&h=${encodeURIComponent(btoa(JSON.stringify(h)))}`;
}

/**
 * The in-feed sharpener needs CORS-clean frames: a low-res (or unknown size) whole-file video goes through the
 * native relay (tnvid://, which allows any origin) with crossOrigin set. Null = play it the normal way.
 */
function sharpUrl(s: MediaStream, height: number | undefined): string | null {
  if (!Capacitor.isNativePlatform() || s.type !== 'mp4' || s.retag === true || !/^https:/i.test(s.url)) return null;
  if (height !== undefined && height > 720) return null;
  return `tnvid://v?u=${encodeURIComponent(s.url)}&h=${encodeURIComponent(btoa(JSON.stringify(s.headers ?? {})))}`;
}
const sharpeners = new WeakMap<HTMLVideoElement, Sharpener>();

/** The download id of a post (folder name of its files). */
function downloadIdOf(sourceId: string, postId: string): string {
  return `${sourceId}_${postId}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100);
}

/**
 * Downloads a post's videos (whole files, and streams in pieces saved natively as one MP4), photos and cover into the
 * app's private Downloads, and records it. A stream the app refuses (protected/DRM, live, unreadable) is left out and
 * counted in `skipped` (`reason`: the first one's message). Throws when nothing but the cover could be saved. Used by
 * the post page, tiles and Saved › Download All.
 */
async function downloadPost(source: MediaSourceInfo, post: MediaPost, d: MediaPostDetail, dlId: string, onFraction: (f: number) => void): Promise<{ skipped: number; reason?: string }> {
  const headers: Record<string, string> = source.imageHeaders ?? {};
  const files: { url: string; headers: Record<string, string>; name: string; kind: 'photo' | 'video'; retag?: boolean; hls?: boolean }[] = [];
  for (let i = 0; i < d.videos.length; i++) {
    const v = d.videos[i];
    if (!v) continue;
    const s = await callCore<MediaStream>('media.video', { sourceId: source.id, ref: v.ref });
    if (s.type === 'hls') {
      // A stream in pieces: the native side fetches every piece and saves one MP4 (GalleryHLS.swift).
      files.push({ url: s.url, headers: s.headers ?? {}, name: `v${String(i + 1).padStart(2, '0')}.mp4`, kind: 'video', hls: true });
      continue;
    }
    files.push({ url: s.url, headers: s.headers ?? {}, name: `v${String(i + 1).padStart(2, '0')}.${fileExt(s.url, 'mp4')}`, kind: 'video', ...(s.retag ? { retag: true } : {}) });
  }
  d.photos.forEach((ph, i) => files.push({ url: ph.url, headers, name: `p${String(i + 1).padStart(3, '0')}.${fileExt(ph.url, 'jpg')}`, kind: 'photo' }));
  // The cover too (named cover.*), so the Downloads tile has a picture offline even for a video-only post.
  const coverUrl = post.cover ?? d.cover;
  if (files.length && coverUrl && /^https:/i.test(coverUrl)) files.push({ url: coverUrl, headers, name: `cover.${fileExt(coverUrl, 'jpg')}`, kind: 'photo' });
  if (!files.length) throw new Error('Nothing to download in this post.');
  const sub = TachiNative.addListener('galleryDownloadProgress', (e) => {
    if (e.id === dlId) onFraction(e.fraction);
  }).catch(() => null);
  let res: { files: { name: string; bytes: number }[]; skipped?: { name: string; message: string }[] };
  try {
    res = await TachiNative.downloadFiles({ id: dlId, files: files.map(({ url, headers: h, name, retag, hls }) => ({ url, headers: h, name, ...(retag ? { retag } : {}), ...(hls ? { hls } : {}) })) });
  } finally {
    void sub.then((h) => h?.remove());
  }
  const skipped = res.skipped ?? [];
  // Every video and photo was left out (at most the cover saved): keep nothing and say why.
  if (skipped.length && !res.files.some((f) => !f.name.startsWith('cover.'))) {
    await TachiNative.deleteDownload({ id: dlId }).catch(() => undefined);
    throw new Error(skipped[0]?.message ?? 'This video can’t be downloaded.');
  }
  const kinds = new Map(files.map((f) => [f.name, f.kind]));
  // The length for the Downloads tile: the post page's, else the one read from the video (remembered by the core).
  const len = d.durationSec ?? post.durationSec ?? (d.videos.length ? (await callCore<Record<string, number>>('media.lengths', { sourceId: source.id, ids: [post.id] }).catch((): Record<string, number> => ({})))[post.id] : undefined);
  const keep: MediaPost = { ...post, ...(len !== undefined ? { durationSec: len } : {}), ...(post.cover || !d.cover ? {} : { cover: d.cover }), ...(d.photos.length ? { photoCount: d.photos.length } : {}) };
  await callCore('media.downloadAdd', { sourceId: source.id, post: keep, id: dlId, files: res.files.map((f) => ({ name: f.name, bytes: f.bytes, kind: kinds.get(f.name) ?? 'photo' })) });
  const reason = skipped[0]?.message;
  return { skipped: skipped.length, ...(reason ? { reason } : {}) };
}

/** The toast after a download: how many videos were left out, and why (the first one's reason). */
function downloadedToast(r: { skipped: number; reason?: string }): string {
  if (!r.skipped) return 'Downloaded';
  return `Downloaded · ${r.skipped} video${r.skipped === 1 ? '' : 's'} skipped${r.reason ? ` (${r.reason.replace(/\.$/, '')})` : ''}`;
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
  const path = `${await downloadsDir()}/${id}/${name}`;
  return { path, src: Capacitor.convertFileSrc(`file://${path}`) };
}

function fileExt(url: string, fallback: string): string {
  const m = /\.([a-z0-9]{2,4})(?:[?#]|$)/i.exec(new URL(url, 'https://x/').pathname);
  const e = m?.[1]?.toLowerCase();
  return e && ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'mp4', 'm4v', 'mov'].includes(e) ? e : fallback;
}

function bytesLabel(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}

/** Screens showing the Saved list redraw when a post is saved or unsaved anywhere. */
const savedWatchers = new Set<() => void>();

/** ERO home's Saved row: "N saved posts" (kept current as posts are saved and unsaved). */
let savedRowHost: HTMLElement | null = null;
function countSaved(block: HTMLElement): void {
  if (!savedRowHost) savedWatchers.add(() => savedRowHost && countSaved(savedRowHost));
  savedRowHost = block;
  void callCore<SavedEntry[]>('media.saved')
    .then((l) => {
      const el = block.querySelector('[data-saved-count]');
      if (el) el.textContent = l.length ? `${l.length} saved post${l.length === 1 ? '' : 's'}` : 'Your bookmarks from every source';
    })
    .catch(() => undefined);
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

const CSS = `
/* Button classes are written twice (.x.x) so they outrank panel.ts's .tn-v button reset (0,1,1). */
.tn-m-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:12px}
.tn-m-grid.g3{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.tn-m-tile.tn-m-tile{position:relative;display:block;width:100%;border-radius:14px;overflow:hidden;background:var(--fill-3);aspect-ratio:3/4;
  -webkit-touch-callout:none;touch-action:manipulation;transition:transform .15s var(--ease-ios)}
.tn-m-tile.tn-m-tile:active,.tn-m-tile.tn-m-tile.is-held{transform:scale(.96)}
.tn-m-tile.tn-m-tile img,.tn-m-av img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .25s;-webkit-user-drag:none;pointer-events:none}
.tn-m-tile.tn-m-tile img.is-in,.tn-m-av img.is-in,.tn-m-ph.tn-m-ph img.is-in{opacity:1}
.tn-m-cap{position:absolute;left:0;right:0;bottom:0;padding:28px 10px 0;border-bottom:9px solid transparent;background:linear-gradient(transparent,rgba(0,0,0,.78));background-origin:border-box;color:#fff;
  font-size:var(--fs-footnote);line-height:1.25;text-align:left;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.tn-m-badge{position:absolute;top:8px;left:8px;display:flex;align-items:center;gap:4px;padding:3px 8px;border-radius:10px;
  background:rgba(0,0,0,.55);color:#fff;font-size:12px;font-weight:600;-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}
.tn-m-resume{position:absolute;left:0;bottom:0;height:3px;background:var(--tint)}
/* Bookmark in each post tile's bottom-right corner: save without opening the post. */
.tn-m-tsave{position:absolute;right:2px;bottom:2px;z-index:2;display:flex;width:36px;height:36px;align-items:center;justify-content:center;color:#fff;filter:drop-shadow(0 1px 2px rgba(0,0,0,.7))}
.tn-m-tsave.on{color:var(--tint)}
.tn-m-tsave:active{transform:scale(.85)}
.tn-m-tile:has(.tn-m-tsave) .tn-m-cap{padding-right:34px}
.tn-m-tsave.tn-m-xsave{right:36px}
.tn-m-tdl{position:absolute;left:2px;bottom:2px;z-index:2;display:flex;width:36px;height:36px;align-items:center;justify-content:center;color:#fff;filter:drop-shadow(0 1px 2px rgba(0,0,0,.7))}
.tn-m-tdl.on{color:var(--tint)}
.tn-m-tdl:active{transform:scale(.85)}
.tn-m-tdl.run i{position:absolute;width:22px;height:22px;border-radius:50%;background:conic-gradient(var(--tint) var(--p,0%),rgba(255,255,255,.3) 0);-webkit-mask:radial-gradient(circle,transparent 8px,#000 8.5px);mask:radial-gradient(circle,transparent 8px,#000 8.5px)}
.tn-m-tile:has(.tn-m-tdl) .tn-m-cap{padding-left:36px}
.tn-m-chipsep{flex:none;width:1px;align-self:stretch;margin:6px 2px;background:var(--separator,rgba(128,128,128,.4))}
.tn-m-dlall{display:flex;align-items:center;gap:10px;margin-top:10px}
.tn-v .tn-m-dlall .btn{flex:none;width:auto;margin:0;min-height:36px;padding:0 16px;display:flex;align-items:center;gap:6px}
.tn-m-dlall span{flex:1;min-width:0;font-size:var(--fs-footnote,13px);color:var(--label-2)}
.tn-m-tile:has(.tn-m-xsave) .tn-m-cap{padding-right:70px}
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
.tn-m-chip.tn-m-chip{flex:none;min-height:34px;padding:0 14px;border-radius:17px;background:var(--bg-grouped-2);color:var(--label);font-size:var(--fs-subhead,15px);white-space:nowrap}
.tn-m-chip.tn-m-chip{transition:opacity .15s,transform .15s var(--ease-ios)}
.tn-m-chip.tn-m-chip:active{opacity:.6;transform:scale(.96)}
.tn-m-chipn{margin-left:6px;color:var(--label-2);font-size:var(--fs-footnote,13px)}
.tn-m-chip.tn-m-chip.on{background:var(--tint);color:var(--on-tint);font-weight:600}
.tn-m-shelf{display:flex;gap:10px;overflow-x:auto;margin:0 -16px;padding:4px 16px 2px;scroll-padding-inline:16px;scrollbar-width:none;scroll-snap-type:x proximity}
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
.tn-m-fnote{margin:18px 0 0;font-size:var(--fs-footnote,13px);color:var(--label-3)}
.tn-v.tn-m-feedv{background:#000}
.tn-v.tn-m-feedv>.hd{display:none}
.tn-v.tn-m-feedv>.body{padding:0!important;overflow:hidden;position:relative;height:100%}
.tn-m-feed{position:absolute;inset:0;overflow-y:scroll;scroll-snap-type:y mandatory;overscroll-behavior:contain;background:#000;scrollbar-width:none}
.tn-m-feed::-webkit-scrollbar{display:none}
.tn-m-slide{position:relative;height:100%;scroll-snap-align:start;scroll-snap-stop:always;overflow:hidden;background:#000;color:#fff}
.tn-m-slide>img,.tn-m-slide>video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000}
.tn-m-slide>img{opacity:.55;transition:opacity .2s}
.tn-m-slide>img.is-hidden{opacity:0}
.tn-m-sstate{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;pointer-events:none}
.tn-m-sstate>*{pointer-events:auto}
.tn-m-sstate[hidden]{display:none}
.tn-m-slide.is-paused::after{content:'';position:absolute;left:50%;top:50%;width:64px;height:64px;margin:-32px;border-radius:32px;background:rgba(0,0,0,.45) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='white'%3E%3Cpath d='M8 5v14l11-7z'/%3E%3C/svg%3E") center/30px no-repeat;pointer-events:none}
.tn-m-scap{position:absolute;left:0;right:72px;bottom:0;padding:60px 16px calc(32px + env(safe-area-inset-bottom));background:linear-gradient(transparent,rgba(0,0,0,.75));pointer-events:none}
.tn-m-scap>*{pointer-events:auto}
.tn-m-scap p{margin:6px 0 4px;font-size:15px;line-height:1.3;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.tn-m-sgroup.tn-m-sgroup{font-weight:700;font-size:15px;color:#fff}
.tn-m-smeta{font-size:12px;opacity:.8;font-variant-numeric:tabular-nums}
.tn-m-sside{position:absolute;right:10px;bottom:calc(28px + env(safe-area-inset-bottom));display:flex;flex-direction:column;gap:18px}
.tn-m-sside button{display:flex;flex-direction:column;align-items:center;gap:4px;color:#fff;font-size:11px;font-weight:600;text-shadow:0 1px 3px rgba(0,0,0,.6)}
.tn-m-sside button:active{opacity:.6}
.tn-m-sprog{position:absolute;left:0;right:0;bottom:0;height:2px;background:rgba(255,255,255,.2);transition:height .15s,opacity .2s}
.tn-m-sprog i{display:block;height:100%;width:0;background:#fff}
/* The timeline: an invisible strip over the thin progress line; touch it and drag to move through the video. */
.tn-m-scrub{position:absolute;left:0;right:0;bottom:env(safe-area-inset-bottom);height:30px;z-index:2;touch-action:none}
.tn-m-scrubt{position:absolute;left:0;right:0;bottom:16px;text-align:center;font-size:15px;font-weight:600;font-variant-numeric:tabular-nums;color:#fff;text-shadow:0 1px 6px rgba(0,0,0,.7);opacity:0;pointer-events:none;transition:opacity .15s}
.tn-m-slide.is-scrubbing .tn-m-sprog{height:6px;opacity:1}
.tn-m-slide.is-scrubbing .tn-m-scrubt{opacity:1}
.tn-m-slide.is-scrubbing .tn-m-scap{opacity:0}
/* Frame preview while dragging a timeline (a muted copy of the video, seeked to the drag point). */
.tn-m-fprev{position:absolute;bottom:calc(100% + 34px);width:34vw;max-width:240px;aspect-ratio:9/16;border-radius:10px;overflow:hidden;background:#111;border:2px solid #fff;box-shadow:0 8px 30px rgba(0,0,0,.5);pointer-events:none;z-index:4}
.tn-m-fprev.is-wide{width:46vw;max-width:320px}
.tn-m-fprev[hidden]{display:none}
.tn-m-fprev video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.tn-m-fprev span{position:absolute;left:0;right:0;bottom:0;padding:14px 0 5px;text-align:center;font-size:13px;font-weight:600;font-variant-numeric:tabular-nums;color:#fff;background:linear-gradient(transparent,rgba(0,0,0,.7))}
/* Tap away from the middle: every control hides (truly full screen); tap again to bring them back. */
.tn-m-fbar,.tn-m-scap,.tn-m-sside,.tn-m-frail{transition:opacity .2s}
/* Bookmarks in the feed: bottom right, like reels (account bookmark above the app's own). */
.tn-m-frail{position:absolute;right:8px;bottom:calc(44px + env(safe-area-inset-bottom));z-index:3;display:flex;flex-direction:column;gap:14px}
.tn-m-frail.tn-m-frail button{width:48px;height:48px;border-radius:24px;display:flex;align-items:center;justify-content:center;color:#fff;background:rgba(0,0,0,.32);filter:drop-shadow(0 1px 3px rgba(0,0,0,.5))}
.tn-m-frail.tn-m-frail button[hidden]{display:none}
.tn-m-frail.tn-m-frail button[aria-pressed="true"]{color:var(--tint)}
.tn-m-frail.tn-m-frail button:active{transform:scale(.88)}
.tn-m-feedv:has(.tn-m-slide.is-scrubbing) .tn-m-frail{opacity:0;pointer-events:none}
.tn-m-feedv.is-bare .tn-m-frail,.tn-m-feedv.is-bare .tn-m-fbar,.tn-m-feedv.is-bare .tn-m-scap,.tn-m-feedv.is-bare .tn-m-sside,.tn-m-feedv.is-bare .tn-m-slide:not(.is-scrubbing) .tn-m-sprog{opacity:0;pointer-events:none}
.tn-m-feedv.is-bare .tn-m-scap>*{pointer-events:none}
/* Tall videos fill the screen top to bottom (the sides crop a little, like reels); wide ones keep their bars. */
.tn-m-bsep{display:inline-block;width:1px;height:10px;margin:0 4px;background:rgba(255,255,255,.5)}
@media (orientation:portrait){.tn-m-slide.is-tall>img,.tn-m-slide.is-tall>video,.tn-m-player.is-full.is-tall video,.tn-m-player.is-full.is-tall img{object-fit:cover}}
.tn-m-fbar{position:absolute;left:0;right:0;top:0;z-index:2;display:flex;align-items:center;gap:10px;padding:calc(8px + env(safe-area-inset-top)) 12px 10px;background:linear-gradient(rgba(0,0,0,.55),transparent);color:#fff;pointer-events:none}
.tn-m-fbar>*{pointer-events:auto}
.tn-m-fbar span{flex:1;min-width:0;text-align:center;font-weight:600;font-size:15px}
.tn-m-fbar button{width:38px;height:38px;border-radius:19px;display:flex;align-items:center;justify-content:center;color:#fff;background:rgba(0,0,0,.35)}
.tn-m-sempty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:24px;color:#fff}
.tn-m-wbtn.tn-m-wbtn{flex:none;display:flex;align-items:center;justify-content:center;gap:6px;height:34px;padding:0 14px;border-radius:17px;background:var(--tint);color:var(--on-tint);font-weight:600;font-size:15px}
.tn-m-wbtn.tn-m-wbtn:active{opacity:.6}
.tn-m-more{display:flex;justify-content:center;padding:18px 0 4px;color:var(--label-2);font-size:var(--fs-footnote);min-height:24px}
.tn-m-empty{padding:64px 28px 48px;text-align:center;color:var(--label-2);font-size:var(--fs-subhead,15px);line-height:1.35;text-wrap:balance}
.tn-m-empty .tn-m-eic{display:flex;justify-content:center;margin-bottom:14px;color:var(--label-3)}
.tn-m-empty b{display:block;color:var(--label);font-size:22px;font-weight:700;margin-bottom:8px}
.tn-m-cats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:8px}
.tn-m-cat.tn-m-cat{display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:12px;border-radius:12px;background:var(--fill-secondary,rgba(120,120,128,.16));color:var(--label);text-align:left}
.tn-m-cat b{font-size:15px;font-weight:600}
.tn-m-cat span{font-size:12px;color:var(--label-secondary)}
.tn-m-player{position:relative;margin:4px -16px 0;background:#000;aspect-ratio:16/9;overflow:hidden}
.tn-m-player.is-full{position:fixed;inset:0;margin:0;aspect-ratio:auto;z-index:130}
.tn-m-pctl{position:absolute;left:0;right:0;bottom:0;display:flex;align-items:center;gap:8px;padding:18px 8px calc(6px + var(--pad-b,0px));background:linear-gradient(transparent,rgba(0,0,0,.6));color:#fff;transition:opacity .2s}
.tn-m-player.is-full .tn-m-pctl{--pad-b:env(safe-area-inset-bottom)}
.tn-m-player.is-bare .tn-m-pctl{opacity:0;pointer-events:none}
.tn-m-pctl .tn-m-fprev{bottom:calc(100% + 6px)}
.tn-m-pctl.tn-m-pctl button{width:36px;height:36px;flex:none;border-radius:18px;display:flex;align-items:center;justify-content:center;color:#fff;background:rgba(0,0,0,.35)}
.tn-m-pctl input{flex:1;min-width:0;accent-color:#fff;height:28px}
.tn-m-pctl .t{font-size:12px;font-variant-numeric:tabular-nums;white-space:nowrap}
.tn-m-seek{position:absolute;top:50%;transform:translateY(-50%);padding:8px 14px;border-radius:20px;background:rgba(0,0,0,.55);color:#fff;font-weight:600;font-size:15px;pointer-events:none;z-index:3;animation:tn-m-fade .65s ease-out forwards}
.tn-m-seek.l{left:12%}
.tn-m-seek.r{right:12%}
@keyframes tn-m-fade{0%{opacity:0}15%{opacity:1}70%{opacity:1}100%{opacity:0}}
.tn-m-player video,.tn-m-player img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000}
.tn-m-player .msg{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;color:#fff;font-size:var(--fs-footnote);text-align:center;padding:16px}
.tn-m-player .spin{width:28px;height:28px;border-radius:50%;border:3px solid rgba(255,255,255,.25);border-top-color:#fff;animation:tn-m-spin .8s linear infinite}
@keyframes tn-m-spin{to{transform:rotate(360deg)}}
.tn-m-title{margin:14px 0 0;font-size:var(--fs-title3,20px);font-weight:600;line-height:1.25;-webkit-user-select:text;user-select:text}
.tn-m-pmeta{margin-top:4px;color:var(--label-2);font-size:var(--fs-footnote)}
.tn-m-vids{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.tn-m-ph.tn-m-ph{position:relative;display:block;width:100%;aspect-ratio:2/3;border-radius:8px;overflow:hidden;background:var(--fill-3);-webkit-touch-callout:none}
.tn-m-ph.tn-m-ph{transition:opacity .15s}
.tn-m-ph.tn-m-ph:active{opacity:.7}
.tn-m-ph.tn-m-ph img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .25s;pointer-events:none}
.tn-m-viewer{position:fixed;inset:0;z-index:120;background:#000;color:#fff;opacity:0;transition:opacity .2s}
.tn-m-vlist{position:absolute;inset:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;scrollbar-width:none}
.tn-m-vlist::-webkit-scrollbar{display:none}
.tn-m-vcol{width:100%;padding:calc(var(--safe-top) + 52px) 0 calc(var(--safe-bottom) + 24px)}
.tn-m-vcol.is-zoomed{width:200%}
.tn-m-vph{position:relative;width:100%;background:#0b0b0d}
.tn-m-vph+.tn-m-vph{margin-top:2px}
.tn-m-vph img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;opacity:0;transition:opacity .2s;-webkit-user-drag:none;user-select:none;-webkit-touch-callout:none}
.tn-m-vph img.is-in{opacity:1}
.tn-m-viewer.is-open{opacity:1}
.tn-m-vbar{position:absolute;left:0;right:0;top:0;display:flex;align-items:center;justify-content:space-between;padding:calc(var(--safe-top) + 4px) max(8px,var(--safe-right)) 10px max(8px,var(--safe-left));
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
  s.textContent = CSS;
  document.head.append(s);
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
  refreshTileSaves();
  downloadWatchers.add(refreshTileDownloads);
  refreshTileDownloads();
}

// Tile downloads (bottom left of a tile): downloaded posts, runs in progress (fraction), and the sources tiles show.
const downloadedTiles = new Set<string>();
const tileRuns = new Map<string, number>();
const tileSources = new Map<string, MediaSourceInfo>();
function drawTileDl(el: HTMLElement): void {
  const key = el.dataset.tdl ?? '';
  const cut = key.indexOf('|');
  const id = downloadIdOf(key.slice(0, cut), key.slice(cut + 1));
  const run = tileRuns.get(id);
  const done = downloadedTiles.has(id);
  el.classList.toggle('on', done);
  el.classList.toggle('run', run !== undefined);
  el.style.setProperty('--p', `${Math.round((run ?? 0) * 100)}%`);
  el.innerHTML = run !== undefined ? `<i></i>${icon('stop.fill', 9)}` : icon(done ? 'arrow.down.circle.fill' : 'arrow.down.circle', 18);
  el.setAttribute('aria-label', run !== undefined ? 'Stop download' : done ? 'Downloaded' : 'Download');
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
  const post = tilePosts.get(key);
  if (cut < 1 || !source || !post) return;
  const id = downloadIdOf(source.id, post.id);
  haptic();
  if (tileRuns.has(id)) {
    void TachiNative.cancelDownload({ id }).catch(() => undefined);
    return;
  }
  if (downloadedTiles.has(id)) {
    toast('Already downloaded · in ERO › Downloads');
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
      toast(downloadedToast(done));
      tileRuns.delete(id);
      for (const w of downloadWatchers) w();
    } catch (err) {
      if (!/cancel/i.test(errText(err))) toast(/not implemented|unimplemented/i.test(errText(err)) ? 'Update the app to download.' : errText(err), true);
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
/** The account-bookmark control's look; `el` keeps its size in data-xsize. */
function drawAccount(el: HTMLElement): void {
  const key = el.dataset.xsave ?? '';
  const on = accountState.get(key) === true;
  const name = sourceNames.get(key.slice(0, key.indexOf('|'))) ?? 'the site';
  el.innerHTML = icon(on ? 'bookmark.circle.fill' : 'bookmark.circle', Number(el.dataset.xsize) || 17);
  el.classList.toggle('on', on);
  el.setAttribute('aria-label', on ? `Remove ${name} bookmark` : `Bookmark on ${name}`);
  el.setAttribute('aria-pressed', String(on));
}
function accountHtml(key: string, size: number, cls: string): string {
  return `<span class="${cls}" role="button" tabindex="0" data-xsave="${esc(key)}" data-xsize="${size}"></span>`;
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
const tilePosts = new Map<string, MediaPost>();
const TILE_POSTS_MAX = 3000;
function drawTileSave(el: HTMLElement): void {
  const on = savedTiles.has(el.dataset.tsave ?? '');
  el.innerHTML = icon(on ? 'bookmark.fill' : 'bookmark', 17);
  el.classList.toggle('on', on);
  el.setAttribute('aria-label', on ? 'Remove from Saved' : 'Save');
  el.setAttribute('aria-pressed', String(on));
}
function refreshTileSaves(): void {
  void callCore<SavedEntry[]>('media.saved')
    .then((list) => {
      savedTiles.clear();
      for (const x of list) savedTiles.add(`${x.sourceId}|${x.post.id}`);
      for (const el of document.querySelectorAll<HTMLElement>('[data-tsave]')) drawTileSave(el);
    })
    .catch(() => undefined);
}
function toggleTileSave(b: HTMLElement): void {
  const key = b.dataset.tsave ?? '';
  const cut = key.indexOf('|');
  const post = tilePosts.get(key);
  if (cut < 1 || !post) return;
  const on = !savedTiles.has(key);
  if (on) savedTiles.add(key);
  else savedTiles.delete(key);
  for (const el of document.querySelectorAll<HTMLElement>(`[data-tsave="${window.CSS.escape(key)}"]`)) drawTileSave(el);
  haptic();
  void callCore('media.save', { sourceId: key.slice(0, cut), post, on })
    .then(() => {
      toast(on ? 'Saved' : 'Removed from Saved');
      for (const w of savedWatchers) if (w !== refreshTileSaves) w();
    })
    .catch((err: unknown) => {
      if (on) savedTiles.delete(key);
      else savedTiles.add(key);
      for (const el of document.querySelectorAll<HTMLElement>(`[data-tsave="${window.CSS.escape(key)}"]`)) drawTileSave(el);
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
    const bin = atob(r.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const obj = URL.createObjectURL(new Blob([bytes], { type: r.type }));
    relayCache.set(url, obj);
    trimRelayCache();
    return obj;
  } finally {
    relayActive--;
    relayWaiting.shift()?.();
  }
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
function setImage(el: HTMLImageElement, url: string, sourceId: string | undefined): void {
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
const lengthQueue = new Map<string, Set<string>>();
const lengthBusy = new Set<string>();
let lengthIO: IntersectionObserver | null = null;
function lengthTiles(sourceId: string, id: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`.tn-m-tile[data-lsid="${window.CSS.escape(sourceId)}"][data-post="${window.CSS.escape(id)}"]`)];
}
function showLength(tile: HTMLElement, sec: number): void {
  tile.removeAttribute('data-lsid');
  let meta = tile.querySelector<HTMLElement>('.tn-m-meta');
  if (!meta) {
    meta = document.createElement('span');
    meta.className = 'tn-m-meta';
    tile.querySelector('img')?.after(meta);
  }
  if (!meta.textContent?.includes(':')) {
    const t = document.createElement('span');
    t.textContent = formatDuration(sec);
    meta.append(t);
  }
  // The length pill now says "video": drop the bare play pill (kept when it carries a photo count).
  const pill = tile.querySelector('.tn-m-badge');
  if (pill && !/\d/.test(pill.textContent ?? '')) pill.remove();
}
function pumpLengths(sourceId: string): void {
  const q = lengthQueue.get(sourceId);
  if (!q?.size || lengthBusy.has(sourceId) || noLengths.has(sourceId)) return;
  const ids = [...q].slice(0, 12);
  for (const id of ids) q.delete(id);
  lengthBusy.add(sourceId);
  void callCore<Record<string, number>>('media.lengths', { sourceId, ids })
    .then((got) => {
      const n = Object.keys(got).length;
      lengthMiss.set(sourceId, n ? 0 : (lengthMiss.get(sourceId) ?? 0) + 1);
      if ((lengthMiss.get(sourceId) ?? 0) >= 2) noLengths.add(sourceId);
      for (const [id, sec] of Object.entries(got)) for (const t of lengthTiles(sourceId, id)) showLength(t, sec);
      for (const id of ids) if (!(id in got)) for (const t of lengthTiles(sourceId, id)) t.removeAttribute('data-lsid');
    })
    .catch(() => noLengths.add(sourceId))
    .finally(() => {
      lengthBusy.delete(sourceId);
      setTimeout(() => pumpLengths(sourceId), 50);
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
        const sid = el.dataset.lsid;
        const id = el.dataset.post;
        if (!sid || !id) continue;
        let q = lengthQueue.get(sid);
        if (!q) lengthQueue.set(sid, (q = new Set()));
        q.add(id);
        touched.add(sid);
      }
      for (const sid of touched) pumpLengths(sid);
    },
    { rootMargin: '200px' },
  );
  for (const el of root.querySelectorAll<HTMLElement>('.tn-m-tile[data-lsid]')) lengthIO.observe(el);
}
// Every tile that appears anywhere (grids, shelves, pages loaded later) is watched.
new MutationObserver((records) => {
  for (const r of records) for (const n of r.addedNodes) if (n instanceof HTMLElement) watchLengths(n.matches('.tn-m-tile[data-lsid]') ? (n.parentElement ?? n) : n);
}).observe(document.documentElement, { childList: true, subtree: true });

let relayIO: IntersectionObserver | null = null;
function watchRelayed(root: HTMLElement): void {
  relayIO ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const el = e.target as HTMLImageElement;
        relayIO?.unobserve(el);
        const url = el.dataset.relay;
        const sid = el.dataset.sid;
        el.removeAttribute('data-relay');
        if (url && sid) setImage(el, url, sid);
      }
    },
    { rootMargin: '400px' },
  );
  for (const el of root.querySelectorAll<HTMLImageElement>('img[data-relay]')) relayIO.observe(el);
}

/** Gallery screens open: while any is, the app switcher shows a blur instead (PrivacyShield.swift). */
let openScreens = 0;
function mediaPanel(title: string, testId: string, screen?: SavedGallery): Panel {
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
  return p;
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
        else openPost(src, e.post);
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
function seenOf(sourceId: string): { length: boolean; height: boolean } {
  return seenMeta.get(sourceId) ?? { length: false, height: false };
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

/** Something was hidden or shown again: open lists reload so they match at once. */
const MEDIA_HIDDEN_CHANGED = 'tn-media-hidden-changed';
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
      for (const w of savedWatchers) w();
      toast(`${r.added} bookmark${r.added === 1 ? '' : 's'} added to Saved`);
    })
    .catch(() => undefined);
}

export function refreshMediaSources(): Promise<void> {
  loadingSources ??= callCore<MediaSourceInfo[]>('media.sources')
    .then((list) => {
      sources = Array.isArray(list) ? list : [];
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
  const key = sourcesFailed ? 'failed' : JSON.stringify(sources.map((s) => [s.id, s.name, s.icon, s.kinds]));
  if (block.dataset.key === key) return;
  block.dataset.key = key;
  if (sourcesFailed) {
    block.innerHTML = `<h3 class="list-header">Sources</h3><div class="src-row"><button type="button" class="src-main tap tap-row" data-media-reload><span class="tn-m-srcicon" aria-hidden="true">${icon('arrow.clockwise', 20)}</span><span class="src-text"><span class="src-name ellipsis">Couldn’t Load Gallery Sources</span><span class="src-sub ellipsis">Tap to try again</span></span></button></div>`;
  }
  const rows = sources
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
}

interface PostGridCtx {
  source: MediaSourceInfo;
  posts: Map<string, MediaPost>;
  /** A tapped video opens the full-screen swipe feed of its list (null for a tile that isn't in one: shelves). */
  feed?: (tile: HTMLElement) => FeedContext | null;
  /** Resume fractions by post id (Continue Watching bars). */
  resume?: Map<string, number>;
}

function postTile(p: MediaPost, resume?: number, source?: MediaSourceInfo): string {
  const relay = source ? relayOf(source) : undefined;
  let save = '';
  if (source) {
    const key = `${source.id}|${p.id}`;
    tilePosts.delete(key);
    tilePosts.set(key, p);
    tileSources.set(source.id, source);
    if (tilePosts.size > TILE_POSTS_MAX) tilePosts.delete(tilePosts.keys().next().value as string);
    const on = savedTiles.has(key);
    save = `<span class="tn-m-tsave${on ? ' on' : ''}" role="button" tabindex="0" data-tsave="${esc(key)}" aria-label="${on ? 'Remove from Saved' : 'Save'}" aria-pressed="${on}">${icon(on ? 'bookmark.fill' : 'bookmark', 17)}</span>`;
    if (source.accountSave) {
      const x = accountHtml(noteAccount(source, p), 17, 'tn-m-tsave tn-m-xsave');
      const tmp = document.createElement('div');
      tmp.innerHTML = x;
      drawAccount(tmp.firstElementChild as HTMLElement);
      save = tmp.innerHTML + save;
    }
    const dl = document.createElement('span');
    dl.className = 'tn-m-tdl';
    dl.setAttribute('role', 'button');
    dl.tabIndex = 0;
    dl.dataset.tdl = key;
    drawTileDl(dl);
    save += dl.outerHTML;
  }
  // A video the list shows no length for: the tile asks the core for it once it comes on screen (lengthWatch).
  const needLen = source && p.hasVideo && p.durationSec === undefined && !noLengths.has(source.id) ? ` data-lsid="${esc(source.id)}"` : '';
  const q = qualityLabel(p.height);
  // Videos: the length (and quality) pill says "video" already; the play pill shows only when neither is known.
  const meta = q || p.durationSec !== undefined ? `<span class="tn-m-meta">${q ? `<b>${q}</b>` : ''}${p.durationSec !== undefined ? `<span>${formatDuration(p.durationSec)}</span>` : ''}</span>` : '';
  // Photos (or a post with videos and photos): the photo pill with the count; a count beside a play icon read as "5 videos".
  const badge = isBoth(p)
    ? `<span class="tn-m-badge">${icon('play.fill', 10)}<span class="tn-m-bsep"></span>${icon('photo.on.rectangle', 12)} ${p.photoCount}</span>`
    : p.photoCount || !p.hasVideo
    ? `<span class="tn-m-badge">${icon('photo.on.rectangle', 12)}${p.photoCount ? ` ${p.photoCount}` : ''}</span>`
    : meta
      ? ''
      : `<span class="tn-m-badge">${icon('play.fill', 11)}</span>`;
  const spoken = `${p.durationSec !== undefined ? `, ${Math.max(1, Math.round(p.durationSec / 60))} minutes` : ''}${q ? `, ${q}` : ''}`;
  return `<button type="button" class="tn-m-tile" data-post="${esc(p.id)}"${needLen} aria-label="${esc(p.title)}${p.hasVideo ? ', video' : ''}${spoken}">${img(p.cover, '', relay)}${badge}${meta}<span class="tn-m-cap">${esc(p.title)}</span>${save}${resume ? `<span class="tn-m-resume" style="width:${Math.round(Math.min(1, resume) * 100)}%"></span>` : ''}</button>`;
}

function groupCard(g: GroupCard, relay?: string): string {
  return `<button type="button" class="tn-m-gcard" data-k="${esc(g.kind)}" data-group="${esc(g.kind)}|${esc(g.id)}" aria-label="${esc(g.name)}"><span class="tn-m-av">${img(g.cover, '', relay)}</span><span class="tn-m-gname">${esc(g.name)}</span>${g.count !== undefined ? `<span class="tn-m-gcount">${g.count} ${g.count === 1 ? 'post' : 'posts'}</span>` : ''}</button>`;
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
): { stop: () => void; state: () => { page: number; done: boolean } } {
  let page = 1;
  let busy = false;
  let done = false;
  let stopped = false;
  let first = true;
  let failed = false;
  let emptyRun = 0;
  let grid: HTMLElement;
  let more: HTMLElement;
  const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && void next(), { root: scroller, rootMargin: '0px 0px 1800px 0px' });
  const start = (): void => {
    page = 1;
    done = false;
    failed = false;
    first = true;
    emptyRun = 0;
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
    let skip = false;
    more.textContent = first ? '' : 'Loading…';
    try {
      const res = await load(page);
      if (stopped) return;
      if (first) {
        grid.innerHTML = '';
        grid.removeAttribute('aria-busy');
        first = false;
      }
      // A page the filters emptied: go on to the next one (a few in a row at most, then wait for a tap).
      if (res.items.length === 0 && res.hasNext && emptyRun < 6) {
        emptyRun++;
        page++;
        skip = true;
        return;
      }
      if (res.items.length === 0) {
        if (res.hasNext) {
          // Paused (like a failed page) until the tap: no requests while the sentinel just sits on screen.
          failed = true;
          more.innerHTML = '<button type="button" class="link" data-again>No matches yet. Look Further</button>';
          more.querySelector('[data-again]')?.addEventListener('click', () => {
            failed = false;
            emptyRun = 0;
            page++;
            void next();
          });
          return;
        }
        if (grid.childElementCount === 0) host.innerHTML = empty();
        else more.textContent = '';
        done = true;
        return;
      }
      emptyRun = 0;
      grid.insertAdjacentHTML('beforeend', render(res.items));
      fadeIn(grid);
      page++;
      done = !res.hasNext;
      more.textContent = '';
    } catch (err) {
      if (stopped) return;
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
      if (skip) window.setTimeout(() => void next(), 0);
    }
    // Short pages: keep filling until the sentinel is off screen. The observer only reports a change, and a
    // sentinel that stayed inside its 1800 px margin through a load (or was pushed around by shelves appearing
    // above the grid) never reported again, so the list stopped at page 1: observing it afresh makes the
    // observer report where it is now.
    if (!done && !stopped && !failed) {
      io.unobserve(more);
      io.observe(more);
    }
  };
  start();
  const stop = (): void => {
    stopped = true;
    io.disconnect();
  };
  return { stop, state: () => ({ page, done }) };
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
              av.innerHTML = img(r.cover, '', relayOf(source));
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
      // A post with videos AND photos opens its page (pick what to view), never straight into a video.
      const fc = post.hasVideo && !isBoth(post) ? (ctx.feed?.(tile) ?? null) : null;
      if (fc) {
        // The list's videos, in order, from the tapped one on; the feed keeps loading the list's next pages.
        const scope = tile.closest<HTMLElement>('.tn-m-grid, .tn-m-shelf') ?? root;
        const vids = [...scope.querySelectorAll<HTMLElement>('[data-post]')].flatMap((el) => {
          const x = ctx.posts.get(el.dataset.post ?? '');
          return x?.hasVideo && !isBoth(x) ? [x] : [];
        });
        openFeed(ctx.source, fc.title, fc.load, { posts: vids, index: Math.max(0, vids.findIndex((x) => x.id === post.id)), nextPage: fc.nextPage, hasNext: fc.hasNext });
        return;
      }
      openPost(ctx.source, post, { autoplay: post.hasVideo && !isBoth(post) });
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
        const s = await callCore<MediaStream>('media.video', { sourceId: source.id, ref: v.ref });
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
  const isPosts = (): boolean => tab === 'latest' || tab.startsWith('feed:');
  /** The plain list (no search, type chip or filter): only then the shelves sit above it. */
  const plainList = (): boolean => !query && filter === 'all' && activeCount(fitTo(filters, sections())) === 0;
  const feedId = (): string | null => (tab.startsWith('feed:') ? tab.slice(5) : null);
  const tabTitle = (): string => (tab === 'latest' ? (source.latestLabel ?? source.name) : (source.feeds?.find((x) => `feed:${x.id}` === tab)?.name ?? source.name));
  /** The posts list on screen (Latest/search or a feed), page by page: the grid and a tapped video's feed share it. */
  const listLoad = (): FeedLoader => {
    const f = fitTo(filters, sections());
    const q = query;
    const fid = feedId();
    const kind = filter;
    if (fid) return (page) => callCore<MediaPage<MediaPost>>('media.feed', { sourceId: source.id, feedId: fid, page, filter: kind, filters: { ...f, type: undefined } });
    return (page) =>
      q
        ? // A search keeps the picked Videos / Photos / Both chip.
          callCore<MediaPage<MediaPost>>('media.search', { sourceId: source.id, query: q, page, filters: { ...f, ...(kind !== 'all' ? { type: kind } : {}) } })
        : callCore<MediaPage<MediaPost>>('media.latest', { sourceId: source.id, page, filter: kind, filters: { ...f, type: undefined } });
  };
  ctx.feed = (tile) => {
    if (!tile.closest('[data-list]') || !isPosts()) return null;
    const st = pagerState?.() ?? { page: 1, done: false };
    return { title: query ? `“${query}”` : tabTitle(), load: listLoad(), nextPage: st.page, hasNext: !st.done };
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
      const first = plainList() && (fresh || !shelvesShown.get(shelves)) ? renderShelves(shelves) : Promise.resolve();
      void first.finally(() => {
        if (!list.isConnected) return;
        startLatest(list);
      });
    } else {
      startGroups(list);
    }
  };

  const startLatest = (list: HTMLElement): void => {
    stopPager?.();
    const load = listLoad();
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
      );
    stopPager = pg.stop;
    pagerState = pg.state;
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
      openFeed(source, q ? `“${q}”` : tabTitle(), (page) =>
        fid
          ? callCore<MediaPage<MediaPost>>('media.feed', { sourceId: source.id, feedId: fid, page, filter: 'video', filters: { ...f, type: undefined } })
          : q
            ? callCore<MediaPage<MediaPost>>('media.search', { sourceId: source.id, query: q, page, filters: { ...f, type: 'video' } })
            : callCore<MediaPage<MediaPost>>('media.latest', { sourceId: source.id, page, filter: 'video', filters: { ...f, type: undefined } }),
      );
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
  p.onClose(() => stopPager?.());
  const groupLoad = (): FeedLoader => {
    const f = fitTo(filters, sections());
    const kind = filter;
    return (page) => callCore<MediaPage<MediaPost>>('media.groupPosts', { sourceId: source.id, group: { kind: group.kind, id: group.id, name: group.name }, page, filter: kind, filters: f });
  };
  ctx.feed = (tile) => {
    if (!tile.closest('[data-list]')) return null;
    const st = pagerState?.() ?? { page: 1, done: false };
    return { title: group.name, load: groupLoad(), nextPage: st.page, hasNext: !st.done };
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
    const bar = `<div style="display:flex;align-items:flex-end;gap:8px"><div style="flex:1;min-width:0">${chips}</div>${canFilter ? filterButton(fitTo(filters, sec)) : ''}${watch}</div>${canFilter ? filterSummary(fitTo(filters, sec)) : ''}`;
    p.body.innerHTML = `${count}${bar}<div data-list></div>`;
    const pg = pager(
      p.body,
      p.body.querySelector('[data-list]') as HTMLElement,
      groupLoad(),
      (items) => (noteMeta(source.id, items), items.map((x) => (posts.set(x.id, x), postTile(x, undefined, source))).join('')),
      () =>
        activeCount(fitTo(filters, sections())) > 0
          ? emptyHtml('No Matches', `Nothing from ${group.name} fits these filters. Try fewer filters.`)
          : emptyHtml(filter === 'video' ? 'No Videos' : filter === 'photo' ? 'No Photo Sets' : filter === 'both' ? 'No Posts With Both' : 'Nothing Here', `${group.name} has none on ${source.name}.`),
      'tn-m-grid',
      source.id,
    );
    stopPager = pg.stop;
    pagerState = pg.state;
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
      openFeed(source, group.name, (page) => callCore<MediaPage<MediaPost>>('media.groupPosts', { sourceId: source.id, group: g, page, filter: 'video', filters: f }));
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
  p.right.append(dlBtn, saveBtn);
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
      toast(downloadedToast(done));
    } catch (err) {
      dlState = 'none';
      drawDl();
      if (!/cancel/i.test(errText(err))) toast(/not implemented|unimplemented/i.test(errText(err)) ? 'Update the app to download.' : errText(err), true);
    }
  };
  saveBtn.addEventListener('click', () => {
    const on = !isSaved;
    isSaved = on; // optimistic
    drawSave();
    haptic();
    const keep: MediaPost = { ...post, ...(detail?.durationSec !== undefined ? { durationSec: detail.durationSec } : {}), ...(post.cover || !detail?.cover ? {} : { cover: detail.cover }) };
    void callCore('media.save', { sourceId: source.id, post: keep, on })
      .then(() => {
        toast(on ? 'Saved' : 'Removed from Saved');
        for (const w of savedWatchers) w();
      })
      .catch((err: unknown) => {
        isSaved = !on;
        drawSave();
        toast(errText(err), true);
      });
  });
  let video: HTMLVideoElement | null = null;
  /** Which of the post's videos `video` is: only the first one's position is the post's resume point. */
  let videoIndex = -1;
  /** Where that video started: a few seconds must actually be watched before it counts as progress. */
  let videoFrom = 0;
  let lastSave = 0;
  let playToken = 0;
  let closed = false;
  let photoIO: IntersectionObserver | null = null;
  p.onClose(() => photoIO?.disconnect());
  /** Seconds that must be watched past the start before a position is saved (a preview or a stray tap isn't). */
  const WATCHED_S = 5;

  const saveAt = (position: number, duration: number): void => {
    void callCore('media.progress', { sourceId: source.id, postId: post.id, position, duration })
      .then(() => stateChanged())
      .catch(() => undefined);
  };
  const save = (force = false): void => {
    if (!video || videoIndex !== 0 || !detail || !Number.isFinite(video.duration) || video.currentTime <= 0) return;
    if (Math.abs(video.currentTime - videoFrom) < WATCHED_S) return;
    const now = Date.now();
    if (!force && now - lastSave < PROGRESS_EVERY_MS) return;
    lastSave = now;
    saveAt(video.currentTime, video.duration);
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

  const playerHtml = (cover?: string): string =>
    `<div class="tn-m-player" data-player>${cover ? (relayOf(source) ? img(cover, '', relayOf(source)) : `<img src="${esc(cover)}" alt="" referrerpolicy="no-referrer">`) : ''}<div class="msg"><span class="spin"></span></div></div>`;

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
      const s = await callCore<MediaStream>('media.video', { sourceId: source.id, ref: v.ref });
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
      el.addEventListener('error', () => {
        msg.innerHTML = `${icon('exclamationmark.triangle', 24)}<span>This video didn't load.</span><button type="button" class="btn alt" style="width:auto;margin:0" data-again>Try Again</button>`;
        box?.append(msg);
        msg.querySelector('[data-again]')?.addEventListener('click', () => void playVideo(index, true));
      });
      el.src = pageUrl(s) ?? s.url;
      box.querySelector('img')?.remove();
      box.prepend(el);
      wireControls(box, el);
      video = el;
      videoIndex = index;
      videoFrom = start;
      if (autoplay) void el.play().catch(() => msg.remove());
      else msg.remove();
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
    bar.innerHTML = `<button type="button" data-pmute aria-label="Sound"></button><input type="range" min="0" max="1000" value="0" step="1" aria-label="Position" data-pseek><span class="t" data-ptime>0:00</span>${source.accountSave ? `<button type="button" data-xsave="${esc(`${source.id}|${post.id}`)}" data-xsize="18"></button>` : ''}<button type="button" data-psave aria-label="Save"></button><button type="button" data-pfull aria-label="Full screen">${icon('arrow.up.left.and.arrow.down.right', 18)}</button>`;
    box.append(bar);
    const mute = bar.querySelector('[data-pmute]') as HTMLButtonElement;
    const full = bar.querySelector('[data-pfull]') as HTMLButtonElement;
    for (const xb of bar.querySelectorAll<HTMLElement>('[data-xsave]')) drawAccount(xb);
    bar.querySelector('[data-psave]')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      saveBtn.click();
    });
    drawSave();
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
    let dragging = false;
    el.addEventListener('timeupdate', () => {
      if (dragging || !Number.isFinite(el.duration) || el.duration <= 0) return;
      range.value = String(Math.round((el.currentTime / el.duration) * 1000));
      time.textContent = `${formatDuration(el.currentTime)} / ${formatDuration(el.duration)}`;
    });
    el.addEventListener('pause', () => box.classList.add('is-paused'));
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
      // Full screen in the native player when it can sharpen the video (720p and below, iOS 26+); it picks up
      // where the page player was and hands the position back.
      void upscaleOn().then((on) => {
        if (!on) {
          box.classList.toggle('is-full');
          drawFull();
          return;
        }
        const wasPlaying = !el.paused;
        el.pause();
        void TachiNative.playVideo({ url: el.currentSrc, headers: {}, startAt: el.currentTime, upscale: true })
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
      if ((ev.target as Element).closest('button, input, .msg')) return;
      taps(ev);
    });
    if (!box.dataset.wired) {
      box.dataset.wired = '1';
      const b = box;
      b.addEventListener('click', (ev) => playerTaps.get(b)?.(ev));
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
        .then((upscale) => TachiNative.playVideo({ url: s.url, headers: s.headers ?? {}, startAt: from, upscale, ...(s.retag ? { retag: true } : {}) }))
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
    const chips = d.groups.length
      ? `<div class="tn-m-chips">${d.groups.map((g) => `<button type="button" class="tn-m-chip${d.following.includes(`${g.kind}|${g.id}`) ? ' on' : ''}" data-group="${esc(g.kind)}|${esc(g.id)}">${esc(g.name)}</button>`).join('')}</div>`
      : '';
    // Several videos: one preview each (tap = watch it in the swipe feed, then swipe through the others).
    const vids =
      d.videos.length > 1
        ? `<div class="sec" style="padding-left:0">${d.videos.length} Videos</div><div class="tn-m-grid" data-vtiles>${d.videos
            .map(
              (v, i) =>
                `<button type="button" class="tn-m-tile" data-vtile="${i}" aria-label="${esc(v.title || `Video ${i + 1}`)}">${img(v.poster ?? d.cover, '', relayOf(source))}${v.durationSec !== undefined ? `<span class="tn-m-meta"><span>${formatDuration(v.durationSec)}</span></span>` : `<span class="tn-m-badge">${icon('play.fill', 11)}</span>`}<span class="tn-m-cap">${esc(v.title || `Video ${i + 1}`)}</span></button>`,
            )
            .join('')}</div>`
        : '';
    const photos = d.photos.length
      ? `<div class="sec" style="padding-left:0">${d.photos.length} ${d.photos.length === 1 ? 'Photo' : 'Photos'}</div><div class="tn-m-grid g3" data-photos></div><div class="tn-m-more" data-photos-more></div>`
      : d.videos.length
        ? ''
        : emptyHtml('Nothing to Show', 'This post has no photos or videos the app can open.');
    // Who and what (people, genres) right under the title, then the clips, then the photos.
    host.innerHTML = `${chips}${vids}${photos}`;
    // Big sets: the grid grows as you scroll (a 400-photo post must not load every photo at once).
    const grid = host.querySelector<HTMLElement>('[data-photos]');
    const more = host.querySelector<HTMLElement>('[data-photos-more]');
    if (grid && more) {
      let shown = 0;
      const addPhotos = (): void => {
        const next = d.photos.slice(shown, shown + PHOTO_PAGE);
        grid.insertAdjacentHTML('beforeend', next.map((ph, j) => `<button type="button" class="tn-m-ph" data-photo="${shown + j}" aria-label="Photo ${shown + j + 1}">${img(ph.url, '', relayOf(source))}</button>`).join(''));
        shown += next.length;
        fadeIn(grid);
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
      if (source.accountSave) {
        noteAccount(source, d);
        drawAccounts(`${source.id}|${post.id}`);
      }
      drawSave();
      if (!d.videos.length) p.body.querySelector('[data-player]')?.remove();
      draw(d);
      if (d.videos.length) void playVideo(0, opts.autoplay === true, opts.startAt);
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

export const MAX_ZOOM = 4;

export function openViewer(photos: MediaPhoto[], start: number, relay?: string): void {
  ensureStyle();
  const root = document.createElement('div');
  root.className = 'tn-m-viewer';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'Photos');
  // One full-width column at full quality: scroll down for the next photo (the post's 3-wide grid is the overview).
  root.innerHTML = `<div class="tn-m-vlist"><div class="tn-m-vcol">${photos
    .map((ph, i) => {
      const ar = ph.width && ph.height ? `aspect-ratio:${ph.width}/${ph.height}` : 'min-height:70vh';
      return `<div class="tn-m-vph" data-i="${i}" style="${ar}"><img data-src="${esc(ph.url)}" alt="Photo ${i + 1}" decoding="async" referrerpolicy="no-referrer"></div>`;
    })
    .join('')}</div></div><div class="tn-m-vbar"><button type="button" data-close aria-label="Close">${icon('xmark', 22)}</button><span class="n" aria-live="polite"></span><span style="width:44px"></span></div>`;
  document.body.append(root);
  const list = root.querySelector('.tn-m-vlist') as HTMLElement;
  const col = root.querySelector('.tn-m-vcol') as HTMLElement;
  const counter = root.querySelector('.n') as HTMLElement;
  const boxes = [...col.querySelectorAll<HTMLElement>('.tn-m-vph')];
  let index = Math.max(0, Math.min(start, photos.length - 1));
  let zoomed = false;
  /** Photos more than this far from the one on screen are unloaded again (a 400-photo set stays light). */
  const KEEP = 8;
  const loaded = new Set<number>();

  const load = (i: number): void => {
    const box = boxes[i];
    const im = box?.querySelector<HTMLImageElement>('img[data-src]');
    if (!box || !im || loaded.has(i)) return;
    loaded.add(i);
    const url = im.dataset.src as string;
    im.removeAttribute('data-src');
    im.addEventListener(
      'load',
      () => {
        im.classList.add('is-in');
        if (!im.naturalWidth || !im.naturalHeight || box.style.aspectRatio) return;
        // Height known only now: keep the photo on screen where it is when one above it grows.
        const before = box.offsetHeight;
        box.style.minHeight = '';
        box.style.aspectRatio = `${im.naturalWidth}/${im.naturalHeight}`;
        if (box.offsetTop + before <= list.scrollTop) list.scrollTop += box.offsetHeight - before;
      },
      { once: true },
    );
    setImage(im, url, relay);
  };
  const unloadFar = (): void => {
    for (const i of [...loaded]) {
      if (Math.abs(i - index) <= KEEP) continue;
      const im = boxes[i]?.querySelector('img');
      const ph = photos[i];
      if (im && ph) {
        im.removeAttribute('src');
        im.classList.remove('is-in');
        im.dataset.src = ph.url;
      }
      loaded.delete(i);
    }
  };
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) if (e.isIntersecting) load(Number((e.target as HTMLElement).dataset.i));
    },
    { root: list, rootMargin: '150% 0px 150% 0px' },
  );
  for (const b of boxes) io.observe(b);

  /** The photo crossing the middle of the screen. */
  const current = (): number => {
    const mid = list.scrollTop + list.clientHeight / 2;
    let lo = 0;
    let hi = boxes.length - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if ((boxes[m] as HTMLElement).offsetTop <= mid) lo = m;
      else hi = m - 1;
    }
    return lo;
  };
  const update = (): void => {
    const i = current();
    if (i !== index) {
      index = i;
      unloadFar();
    }
    counter.textContent = `${index + 1} / ${photos.length}`;
  };
  let raf = 0;
  list.addEventListener(
    'scroll',
    () => {
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          update();
        });
    },
    { passive: true },
  );
  requestAnimationFrame(() => {
    load(index);
    list.scrollTop = index === 0 ? 0 : (boxes[index] as HTMLElement).offsetTop - 52;
    update();
    root.classList.add('is-open');
    root.querySelector<HTMLElement>('[data-close]')?.focus({ preventScroll: true });
  });
  const onResize = (): void => {
    list.scrollTop = index === 0 ? 0 : (boxes[index] as HTMLElement).offsetTop - 52;
  };
  window.addEventListener('resize', onResize);

  const close = (): void => {
    io.disconnect();
    cancelAnimationFrame(raf);
    root.classList.remove('is-open');
    root.inert = true;
    setTimeout(() => root.remove(), 200);
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);
  root.querySelector('[data-close]')?.addEventListener('click', close);

  // Tap: show/hide the bar. Double tap: 2x zoom at the tapped point (pan with a finger), again to go back.
  let lastTap = 0;
  let tapTimer = 0;
  root.addEventListener('click', (ev) => {
    if ((ev.target as Element).closest('.tn-m-vbar')) return;
    const now = Date.now();
    if (now - lastTap < 300) {
      clearTimeout(tapTimer);
      lastTap = 0;
      const r = list.getBoundingClientRect();
      const fx = (list.scrollLeft + ev.clientX - r.left) / Math.max(1, col.offsetWidth);
      const fy = (list.scrollTop + ev.clientY - r.top) / Math.max(1, col.offsetHeight);
      zoomed = !zoomed;
      col.classList.toggle('is-zoomed', zoomed);
      list.scrollLeft = fx * col.offsetWidth - (ev.clientX - r.left);
      list.scrollTop = fy * col.offsetHeight - (ev.clientY - r.top);
      return;
    }
    lastTap = now;
    tapTimer = window.setTimeout(() => root.classList.toggle('chrome-off'), 300);
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Universal genre search: every gallery source's genres merged by name; one genre shows a row per source.

/** Genre lists changed (a merge or split): open Genres screens reload. */
const GENRES_CHANGED = 'tn-media-genres-changed';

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

  const chip = (g: GenreEntry): string =>
    `<button type="button" class="tn-m-chip" data-genre="${esc(g.key)}"${g.aka?.length ? ` aria-label="${esc(g.name)}, also ${esc(g.aka.join(', '))}"` : ''}>${esc(g.name)}${g.sources.length > 1 ? ` <span style="opacity:.6">· ${g.sources.length}</span>` : ''}</button>`;
  const block = (title: string, list: GenreEntry[]): string =>
    list.length ? `<div class="sec" style="padding-left:0;margin-top:14px">${esc(title)}</div><div class="tn-m-chips tn-m-fchips">${list.map(chip).join('')}</div>` : '';

  const draw = (): void => {
    const host = p.body.querySelector<HTMLElement>('[data-genres]');
    if (!host) return;
    const q = query.toLowerCase();
    const pool = pick ? all.filter((g) => g.key !== pick.key) : all;
    const shown = q ? pool.filter((g) => g.name.toLowerCase().includes(q) || (g.aka ?? []).some((a) => a.toLowerCase().includes(q))) : pool;
    // Shared genres first (they search the most sources at once), then the long tail A–Z.
    const everywhere = sourceCount > 1 ? shown.filter((g) => g.sources.length >= sourceCount) : [];
    const several = shown.filter((g) => g.sources.length > 1 && !everywhere.includes(g));
    const single = shown.filter((g) => g.sources.length <= 1).sort((a, b) => a.name.localeCompare(b.name));
    // Categories first (about 30 umbrella tags over every source); never offered as a merge target.
    const catShown = pick ? [] : q ? cats.filter((c) => c.name.toLowerCase().includes(q)) : cats;
    const catHtml = catShown.length
      ? `<div class="sec" style="padding-left:0;margin-top:14px">Categories (${catShown.length})</div><div class="tn-m-cats">${catShown
          .map((c) => `<button type="button" class="tn-m-cat" data-cat="${esc(c.key)}"><b>${esc(c.name)}</b><span>${c.members?.length ?? 0} genres · ${c.sources.length} ${c.sources.length === 1 ? 'source' : 'sources'}</span></button>`)
          .join('')}</div>`
      : '';
    host.innerHTML = shown.length || catShown.length
      ? `${catHtml}${block(`On Every Source (${everywhere.length})`, everywhere)}${block(`On Several Sources (${several.length})`, several)}${block(`On One Source (${single.length})`, single)}`
      : emptyHtml('No Genres', q ? `No genre matches "${query}".` : 'None of your gallery sources list genres yet.');
    const note = p.body.querySelector('[data-failed]') as HTMLElement;
    note.textContent = failedNames.length ? `Couldn't load genres from ${failedNames.join(', ')}.` : '';
  };

  const load = async (refresh: boolean): Promise<void> => {
    p.body.innerHTML = `<div class="tn-m-search"><div class="search tn-m-sfield" role="search"><div class="search-box">${icon('magnifyingglass', 16, 'search-icon')}<input type="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="Search genres" placeholder="Search genres" value="${esc(query)}" data-search></div></div></div><p class="note" style="padding-left:0" data-failed></p><div data-genres><div class="tn-m-chips" style="flex-wrap:wrap">${'<span class="tn-m-chip skel" style="width:90px"></span>'.repeat(12)}</div></div>`;
    try {
      if (sources === null) await refreshMediaSources();
      const r = await callCore<{ genres: GenreEntry[]; categories?: GenreEntry[]; sources: string[]; failed: string[] }>('media.genres', refresh ? { refresh: true } : undefined);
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
  p.body.addEventListener('input', (ev) => {
    const input = (ev.target as Element).closest<HTMLInputElement>('[data-search]');
    if (!input) return;
    query = input.value.trim();
    draw();
  });
  p.body.addEventListener('click', (ev) => {
    const cb = (ev.target as Element).closest<HTMLElement>('[data-cat]');
    const cat = cb && cats.find((x) => x.key === cb.dataset.cat);
    if (cat) {
      if (tapOk()) openGenre(cat);
      return;
    }
    const b = (ev.target as Element).closest<HTMLElement>('[data-genre]');
    const g = b && all.find((x) => x.key === b.dataset.genre);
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

export function openGenre(genre: GenreEntry): Panel {
  ensureStyle();
  // A category's genres aren't kept in the saved screen stack (hundreds of entries): it reopens without the chips.
  const { members: _m, ...savable } = genre;
  const p = mediaPanel(genre.name, 'media-genre', { t: 'genre', genre: savable });
  const isCat = genre.key.startsWith('cat:');
  let filter: PostFilter = 'all';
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
      ? `<div class="tn-m-chips" style="margin-top:10px">${members
          .slice(0, 40)
          .map((m) => `<button type="button" class="tn-m-chip" data-member="${esc(m.key)}">${esc(m.name)}${m.sources.length > 1 ? ` <span style="opacity:.6">· ${m.sources.length}</span>` : ''}</button>`)
          .join('')}</div>`
      : '';
    const gwatch = withIt.length ? `<button type="button" class="tn-m-wbtn" data-gwatch aria-label="Watch videos, swipe feed">${icon('play.fill', 14)}Watch</button>` : '';
    p.body.innerHTML = `<div style="display:flex;align-items:flex-end;gap:8px"><div style="flex:1;min-width:0">${chips}</div>${gwatch}</div>${memberHtml}${withIt
      .map(
        (x, i) =>
          `<section data-row="${i}"><div class="sec" style="display:flex;justify-content:space-between;align-items:center;padding-left:0;padding-right:0">${esc(x.source.name)}<button type="button" class="link" data-all="${i}">See All</button></div><div class="tn-m-shelf">${'<span class="tn-m-tile skel"></span>'.repeat(4)}</div></section>`,
      )
      .join('')}${without.length ? `<p class="note" style="padding-left:0;margin-top:18px">Not on ${esc(without.map((s) => s.name).join(', '))}.</p>` : ''}`;
    withIt.forEach((x, i) => {
      const section = p.body.querySelector(`[data-row="${i}"]`) as HTMLElement;
      const shelf = section.querySelector('.tn-m-shelf') as HTMLElement;
      const posts = new Map<string, MediaPost>();
      const rowFilter = filter;
      wireGrid(
        section,
        { source: x.source, posts, feed: () => ({ title: `${genre.name} · ${x.source.name}`, load: (page) => callCore<MediaPage<MediaPost>>('media.groupPosts', { sourceId: x.source.id, group: x.group, page, filter: rowFilter }), nextPage: 2, hasNext: true }) },
        new Map(),
      );
      section.querySelector('[data-all]')?.addEventListener('click', () => {
        if (tapOk()) openGroup(x.source, { ...x.group, ...(x.count !== undefined ? { count: x.count } : {}) });
      });
      void callCore<MediaPage<MediaPost>>('media.groupPosts', { sourceId: x.source.id, group: x.group, page: 1, filter })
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
/** Videos kept loaded around the one on screen (memory: a long session must not keep 50 players). */
const FEED_KEEP = 1;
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

/** Marks `box` is-tall when its video (or poster) is taller than 0.7:1, so it fills a portrait screen. */
function fitTall(media: HTMLVideoElement | HTMLImageElement, box: HTMLElement): void {
  const set = (w: number, h: number): void => {
    if (w > 0 && h > 0) box.classList.toggle('is-tall', w / h < 0.7);
  };
  if (media instanceof HTMLVideoElement) {
    media.addEventListener('loadedmetadata', () => set(media.videoWidth, media.videoHeight));
    return;
  }
  media.addEventListener('load', () => set(media.naturalWidth, media.naturalHeight));
  if (media.complete) set(media.naturalWidth, media.naturalHeight);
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
    v.src = main.currentSrc || main.src;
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
      v.currentTime = Math.max(0, Math.min(d - 0.25, v.currentTime + side * 15));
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
type FeedPost = MediaPost & { videoIndex?: number; src?: MediaSourceInfo; local?: string };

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
  if (!(await confirmStep(`Hide ${g.name}?`, g.kind === 'genre' ? 'Posts with this genre are left out on every source. Undo in ERO › Settings › Hidden.' : 'Their posts and page are left out on this source. Undo in ERO › Settings › Hidden.', 'Hide'))) return false;
  try {
    await callCore('media.hide', { sourceId, group: { kind: g.kind, id: g.id, name: g.name }, on: true });
    toast(`Hidden: ${g.name}`);
    // Its card goes at once; open lists then reload without its posts.
    for (const el of document.querySelectorAll(`.tn-m-gcard[data-group="${CSS_ESC(`${g.kind}|${g.id}`)}"]`)) el.remove();
    stateChanged();
    window.dispatchEvent(new Event(MEDIA_HIDDEN_CHANGED));
    return true;
  } catch (err) {
    toast(errText(err), true);
    return false;
  }
}

/** ERO › Settings › Hidden: what I've hidden, with Unhide. */
export function openHidden(): Panel {
  ensureStyle();
  const p = mediaPanel('Hidden', 'media-hidden');
  let list: { kind: GroupKind; name: string; sourceId?: string; id?: string }[] = [];
  const draw = async (): Promise<void> => {
    const prefs = await callCore<{ hidden: typeof list }>('media.prefs').catch(() => ({ hidden: [] as typeof list }));
    list = prefs.hidden;
    const names = new Map((sources ?? []).map((s) => [s.id, s.name]));
    p.body.innerHTML = list.length
      ? `<div class="sec" style="padding-left:0">${list.length} hidden</div><div class="card">${list
          .map(
            (h, i) =>
              `<div class="row"><span style="flex:1;min-width:0"><span style="display:block" class="ellipsis">${esc(h.name)}</span><span style="display:block;font-size:var(--fs-footnote,13px);color:var(--label-2)">${h.kind === 'genre' ? 'Genre · every source' : `${h.kind === 'person' ? 'Person' : 'Series'} · ${esc(names.get(h.sourceId ?? '') ?? 'removed source')}`}</span></span><button type="button" class="link" data-unhide="${i}">Unhide</button></div>`,
          )
          .join('')}</div>`
      : emptyHtml('Nothing Hidden', 'Hide a person or genre from its page (the ⋯ button). Their posts are left out of every list.');
  };
  p.body.addEventListener('click', (ev) => {
    const b = (ev.target as Element).closest<HTMLElement>('[data-unhide]');
    const h = b ? list[Number(b.dataset.unhide)] : undefined;
    if (!h) return;
    void callCore('media.hide', { sourceId: h.sourceId ?? '', group: { kind: h.kind, id: h.id ?? h.name, name: h.name }, on: false })
      .then(() => {
        toast(`Showing ${h.name} again`);
        stateChanged();
        window.dispatchEvent(new Event(MEDIA_HIDDEN_CHANGED));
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
  const p = mediaPanel('Downloads', 'media-downloads');
  let list: DownloadEntry[] = [];
  const draw = async (): Promise<void> => {
    try {
      list = await callCore<DownloadEntry[]>('media.downloads');
      const usage = await TachiNative.downloadsUsage().catch(() => ({ bytes: list.reduce((a, x) => a + x.files.reduce((b, f) => b + f.bytes, 0), 0) }));
      if (!list.length) {
        p.body.innerHTML = emptyHtml('No Downloads', 'Tap ↓ on a post to keep it for offline viewing. Downloads stay private to this app.');
        return;
      }
      const tiles = await Promise.all(
        list.map(async (x, i) => {
          const firstPhoto = x.files.find((f) => f.name.startsWith('cover.')) ?? x.files.find((f) => f.kind === 'photo');
          const cover = firstPhoto ? (await localFile(x.id, firstPhoto.name).catch(() => null))?.src : undefined;
          const post: MediaPost = { ...x.post, ...(cover ? { cover } : {}) };
          return postTile(post).replace('data-post=', `data-didx="${i}" data-x=`);
        }),
      );
      p.body.innerHTML = `<p class="note" style="padding-left:0">${list.length} post${list.length === 1 ? '' : 's'} · ${bytesLabel(usage.bytes)} on this phone</p><div class="tn-m-grid">${tiles.join('')}</div>`;
      for (const t of p.body.querySelectorAll<HTMLElement>('[data-didx]')) {
        // A saved cover that won't load (older downloads kept none) falls back to the post's own cover online.
        const im = t.querySelector('img');
        const remote = list[Number(t.dataset.didx)]?.post.cover;
        if (!remote || !/^https:/i.test(remote)) continue;
        if (im) {
          if (im.getAttribute('src') !== remote) im.dataset.fallback = remote;
        } else t.insertAdjacentHTML('afterbegin', img(remote));
      }
      fadeIn(p.body);
    } catch (err) {
      p.body.innerHTML = errBox(err, '', true);
      p.body.querySelector('[data-retry]')?.addEventListener('click', () => void draw());
    }
  };
  const watcher = (): void => void draw();
  downloadWatchers.add(watcher);
  p.onClose(() => downloadWatchers.delete(watcher));
  p.body.addEventListener('click', (ev) => {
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
      for (const d of list.filter(isVideoOnly)) {
        const src = byId.get(d.sourceId);
        if (!src) continue;
        const firstPhoto = d.files.find((f) => f.name.startsWith('cover.'));
        const cover = firstPhoto ? (await localFile(d.id, firstPhoto.name).catch(() => null))?.src : undefined;
        const vids = d.files.filter((f) => f.kind === 'video');
        for (let k = 0; k < vids.length; k++) {
          const f = vids[k] as DownloadEntry['files'][number];
          const local = (await localFile(d.id, f.name)).src;
          if (d === x && k === 0) index = slides.length;
          slides.push({ ...d.post, ...(cover ? { cover } : {}), ...(vids.length > 1 ? { videoIndex: k, title: `${d.post.title} · Video ${k + 1}` } : {}), src, local });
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
  p.body.innerHTML = `<div class="tn-m-grid">${'<span class="tn-m-tile skel"></span>'.repeat(4)}</div>`;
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
      void upscaleOn().then((upscale) => TachiNative.playVideo({ url: `file://${play.dataset.lplay ?? ''}`, headers: {}, startAt: 0, upscale })).catch((err: unknown) => toast(errText(err), true));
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

/** Saved › Download All: one run at a time, kept going if Saved is closed (its button shows progress again). */
let bulkDl: { n: number; i: number; ok: number; failed: number; frac: number; stop: boolean; id: string } | null = null;
const bulkWatchers = new Set<() => void>();
function bulkChanged(): void {
  for (const w of bulkWatchers) w();
}
async function downloadAll(list: { source: MediaSourceInfo; post: MediaPost }[]): Promise<void> {
  if (bulkDl) return;
  const have = new Set((await callCore<DownloadEntry[]>('media.downloads').catch((): DownloadEntry[] => [])).map((x) => x.id));
  const todo = list.filter((x) => !have.has(downloadIdOf(x.source.id, x.post.id)));
  if (!todo.length) {
    toast('Everything here is downloaded');
    return;
  }
  if (!(await confirmStep(`Download ${todo.length} Post${todo.length === 1 ? '' : 's'}?`, 'They are kept inside this app only (never in Photos or phone search). Protected videos are skipped.', 'Download', false))) return;
  const run = { n: todo.length, i: 0, ok: 0, failed: 0, frac: 0, stop: false, id: '' };
  bulkDl = run;
  bulkChanged();
  for (const x of todo) {
    if (run.stop) break;
    run.id = downloadIdOf(x.source.id, x.post.id);
    run.frac = 0;
    bulkChanged();
    try {
      const d = await callCore<MediaPostDetail>('media.post', { sourceId: x.source.id, postId: x.post.id, peek: true });
      if (run.stop) break;
      await downloadPost(x.source, x.post, d, run.id, (f) => {
        run.frac = f;
        bulkChanged();
      });
      run.ok++;
      for (const w of downloadWatchers) w();
    } catch {
      if (!run.stop) run.failed++;
    }
    run.i++;
  }
  bulkDl = null;
  bulkChanged();
  toast(`${run.stop ? 'Stopped. ' : ''}Downloaded ${run.ok} of ${run.n}${run.failed ? ` · ${run.failed} couldn’t be downloaded` : ''}`, run.failed > 0 && run.ok === 0);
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
    .join('')}${
    acctSources.length
      ? `<span class="tn-m-chipsep" aria-hidden="true"></span><button type="button" class="tn-m-chip" data-sacct="only" aria-pressed="false">${esc(acctName)}</button><button type="button" class="tn-m-chip" data-sacct="none" aria-pressed="false">No ${esc(acctName)}</button>`
      : ''
  }</div><div class="tn-m-dlall"><button type="button" class="btn alt" data-dlall></button><span data-dlall-note></span></div><div data-saved><div class="tn-m-grid">${'<span class="tn-m-tile skel"></span>'.repeat(6)}</div></div>`;
  const host = p.body.querySelector('[data-saved]') as HTMLElement;
  const dlBtn = p.body.querySelector('[data-dlall]') as HTMLButtonElement;
  const dlNote = p.body.querySelector('[data-dlall-note]') as HTMLElement;
  const drawBulk = (): void => {
    const b = bulkDl;
    dlBtn.innerHTML = b ? `${icon('stop.fill', 14)} Stop` : `${icon('arrow.down.circle', 16)} Download All`;
    dlBtn.setAttribute('aria-label', b ? 'Stop downloading' : 'Download all shown posts');
    dlNote.textContent = b ? `Downloading ${Math.min(b.i + 1, b.n)} of ${b.n}${b.frac > 0 ? ` · ${Math.round(b.frac * 100)}%` : ''}` : '';
    dlBtn.disabled = !b && shown.length === 0;
  };
  drawBulk();
  bulkWatchers.add(drawBulk);
  p.onClose(() => bulkWatchers.delete(drawBulk));
  const draw = async (): Promise<void> => {
    try {
      const list = await callCore<SavedEntry[]>('media.saved');
      const byId = new Map((sources ?? []).map((s) => [s.id, s]));
      shown = list
        .filter((x) => byId.has(x.sourceId) && (kind === 'all' || kindOf(x.post) === kind))
        .filter((x) => acct === 'any' || (acct === 'only') === (byId.get(x.sourceId)?.accountSave === true))
        .map((x) => ({ source: byId.get(x.sourceId) as MediaSourceInfo, post: x.post }));
      host.innerHTML = shown.length
        ? `<div class="tn-m-grid">${shown.map(({ source, post }, i) => postTile(post, undefined, source).replace('data-post=', `data-sidx="${i}" data-x=`)).join('')}</div>`
        : emptyHtml(kind === 'all' ? 'Nothing Saved Yet' : 'Nothing Here', 'Tap the bookmark on a post to keep it here. Saved posts stay inside this app only.');
      fadeIn(host);
      drawBulk();
    } catch (err) {
      host.innerHTML = errBox(err, '', true);
      host.querySelector('[data-retry]')?.addEventListener('click', () => void draw());
    }
  };
  const watcher = (): void => void draw();
  savedWatchers.add(watcher);
  p.onClose(() => savedWatchers.delete(watcher));
  p.body.addEventListener('click', (ev) => {
    const t = ev.target as Element;
    if (t.closest('[data-dlall]')) {
      if (bulkDl) {
        bulkDl.stop = true;
        void TachiNative.cancelDownload({ id: bulkDl.id }).catch(() => undefined);
      } else void downloadAll(shown);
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
    const chip = t.closest<HTMLElement>('[data-skind]');
    if (chip) {
      kind = chip.dataset.skind as typeof kind;
      for (const c of p.body.querySelectorAll<HTMLElement>('[data-skind]')) c.classList.toggle('on', c === chip);
      void draw();
      return;
    }
    const tile = t.closest<HTMLElement>('[data-sidx]');
    const hit = tile ? shown[Number(tile.dataset.sidx)] : undefined;
    if (!hit || !tapOk()) return;
    if (!hit.post.hasVideo || isBoth(hit.post)) {
      openPost(hit.source, hit.post);
      return;
    }
    const vids: FeedPost[] = shown.filter((x) => x.post.hasVideo && !isBoth(x.post)).map((x) => ({ ...x.post, src: x.source }));
    const index = Math.max(0, vids.findIndex((x) => x.id === hit.post.id && x.src === hit.source));
    openFeed(hit.source, 'Saved', () => Promise.resolve({ items: [], hasNext: false }), { posts: vids, index, nextPage: 2, hasNext: false });
  });
  void draw();
  return p;
}

/** ERO → Watch: the newest videos of every source, one swipe feed (sources interleaved, a failing source skipped). */
function openWatchAll(sources: MediaSourceInfo[]): Panel | null {
  return openMixedFeed('Watch', sources.map((s) => ({ source: s, load: (page) => callCore<MediaPage<MediaPost>>('media.latest', { sourceId: s.id, page, filter: 'video' }) })));
}

/**
 * ERO → Cosplay: one swipe feed of cos videos from every source. Each source's search for "cos" (which the core
 * widens to cos + cosplay, matches of either first); a source without search or results is skipped.
 */
function openCosFeed(sources: MediaSourceInfo[]): Panel | null {
  return openMixedFeed('Cosplay', sources.map((s) => ({ source: s, load: (page) => callCore<MediaPage<MediaPost>>('media.search', { sourceId: s.id, query: 'cos', page, filters: { type: 'video' } }) })));
}

/** One swipe feed over several sources' lists: their videos interleaved page by page; a failing source is skipped. */
function openMixedFeed(title: string, parts: { source: MediaSourceInfo; load: FeedLoader }[]): Panel | null {
  const first = parts[0]?.source;
  if (!first) return null;
  const done = new Set<string>();
  const sources = parts.map((x) => x.source);
  const loaders = new Map(parts.map((x) => [x.source.id, x.load]));
  return openFeed(first, title, async (page) => {
    const live = sources.filter((s) => !done.has(s.id));
    const pages = await Promise.all(
      live.map((s) =>
        (loaders.get(s.id) as FeedLoader)(page)
          .then((r) => ({ s, r }))
          .catch(() => ({ s, r: null as MediaPage<MediaPost> | null })),
      ),
    );
    for (const { s, r } of pages) if (!r || !r.hasNext) done.add(s.id);
    if (pages.every((x) => !x.r)) throw new Error('No gallery source answered. Check your connection and try again.');
    const lists = pages.map(({ s, r }) => (r?.items ?? []).filter((x) => x.hasVideo).map((x): FeedPost => ({ ...x, src: s })));
    const items: FeedPost[] = [];
    for (let k = 0; lists.some((l) => k < l.length); k++) for (const l of lists) if (l[k]) items.push(l[k] as FeedPost);
    return { items, hasNext: done.size < sources.length };
  });
}

export function openFeed(source: MediaSourceInfo, title: string, load: FeedLoader, start?: { posts: FeedPost[]; index: number; nextPage: number; hasNext: boolean }): Panel {
  ensureStyle();
  const p = mediaPanel(title, 'media-feed');
  p.root.classList.add('tn-m-feedv');
  const srcOf = (x: FeedPost | undefined): MediaSourceInfo => x?.src ?? source;
  p.body.innerHTML = `<div class="tn-m-feed" data-feed role="feed" aria-label="${esc(title)}"></div><div class="tn-m-fbar"><button type="button" data-fclose aria-label="Close">${icon('xmark', 20)}</button><span class="ellipsis">${esc(title)}</span><button type="button" data-fmute aria-label="Sound"></button></div><div class="tn-m-frail"><button type="button" data-fxsave data-xsize="24" hidden></button><button type="button" data-fsave aria-label="Save"></button></div>`;
  const feed = p.body.querySelector<HTMLElement>('[data-feed]') as HTMLElement;
  const muteBtn = p.body.querySelector<HTMLButtonElement>('[data-fmute]') as HTMLButtonElement;
  // Bookmark the video on screen (the owner's one extra control in the video view): saves its post to Saved.
  const saveBtnF = p.body.querySelector<HTMLButtonElement>('[data-fsave]') as HTMLButtonElement;
  const savedKeys = new Set<string>();
  const keyOf = (x: FeedPost | undefined): string => (x ? `${srcOf(x).id}|${x.id}` : '');
  const xBtnF = p.body.querySelector<HTMLButtonElement>('[data-fxsave]') as HTMLButtonElement;
  const drawFeedSave = (): void => {
    const cur = posts[active];
    const xs = cur ? srcOf(cur) : undefined;
    xBtnF.hidden = !(cur && xs?.accountSave);
    if (cur && xs?.accountSave) {
      xBtnF.dataset.xsave = noteAccount(xs, cur);
      drawAccount(xBtnF);
    } else delete xBtnF.dataset.xsave;
    const on = savedKeys.has(keyOf(posts[active]));
    saveBtnF.innerHTML = icon(on ? 'bookmark.fill' : 'bookmark', 24);
    saveBtnF.setAttribute('aria-label', on ? 'Remove from Saved' : 'Save');
    saveBtnF.setAttribute('aria-pressed', String(on));
  };
  void callCore<SavedEntry[]>('media.saved')
    .then((list) => {
      for (const x of list) savedKeys.add(`${x.sourceId}|${x.post.id}`);
      drawFeedSave();
    })
    .catch(() => undefined);
  const posts: FeedPost[] = [];
  const streams = new Map<number, Promise<MediaStream>>();
  let page = 1;
  let hasNext = true;
  let loading = false;
  let emptyRun = 0;
  let active = -1;
  let closed = false;
  let muted = localStorage.getItem(FEED_MUTE_KEY) === '1';
  // Where I was in this feed last time (same list = same source + title), for a week; restored as pages load.
  const placeKey = `tachinovel.v2.feedPlace:${source.id}:${title}`;
  let restoreId: string | null = null;
  if (!start) {
    try {
      const saved = JSON.parse(localStorage.getItem(placeKey) ?? 'null') as { id?: string; at?: number } | null;
      if (saved?.id && saved.at && Date.now() - saved.at < 7 * 86_400_000) restoreId = saved.id;
    } catch {
      // nothing saved
    }
  }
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
    for (const h of hist) {
      const at = resumeAt(h.position, h.duration);
      if (at > 0) resumeMap.set(`${h.sourceId}|${h.post.id}`, at);
    }
  });
  const drawMute = (): void => {
    muteBtn.innerHTML = icon(muted ? 'speaker.slash.fill' : 'speaker.wave.2.fill', 18);
    muteBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
    for (const v of feed.querySelectorAll('video')) v.muted = muted;
  };
  drawMute();

  const slideOf = (i: number): HTMLElement | null => feed.querySelector<HTMLElement>(`[data-slide="${i}"]`);

  const slideHtml = (x: MediaPost, i: number): string => {
    const q = qualityLabel(x.height);
    const meta = [q, x.durationSec !== undefined ? formatDuration(x.durationSec) : '', x.views !== undefined ? `${compact(x.views)} views` : ''].filter(Boolean).join(' · ');
    const g = x.groups?.[0];
    // Only close and sound are buttons while a video plays (owner's rule); the creator is plain text.
    return `<section class="tn-m-slide" data-slide="${i}" aria-label="${esc(x.title)}">${img(x.cover, '', relayOf(srcOf(x)))}<div class="tn-m-sstate"><span class="spin"></span></div><div class="tn-m-scap">${g ? `<span class="tn-m-sgroup">${esc(g.name)}</span>` : ''}<p>${esc(x.title)}</p>${meta ? `<span class="tn-m-smeta">${esc(meta)}</span>` : ''}</div><div class="tn-m-scrub" data-scrub aria-hidden="true"><b class="tn-m-scrubt"></b><div class="tn-m-sprog"><i></i></div></div></section>`;
  };

  const more = async (): Promise<void> => {
    if (loading || !hasNext || closed) return;
    loading = true;
    try {
      const res = await load(page);
      if (closed) return;
      page++;
      hasNext = res.hasNext;
      const vids = res.items.filter((x) => x.hasVideo && !posts.some((y) => y.id === x.id));
      for (const x of res.items as FeedPost[]) noteMeta(srcOf(x).id, [x]);
      if (vids.length === 0 && hasNext && emptyRun < 5) {
        emptyRun++;
        loading = false;
        void more();
        return;
      }
      emptyRun = 0;
      const start = posts.length;
      posts.push(...vids);
      feed.insertAdjacentHTML('beforeend', vids.map((x, k) => slideHtml(x, start + k)).join(''));
      watchRelayed(feed);
      for (let k = start; k < posts.length; k++) {
        const el = slideOf(k);
        if (el) io.observe(el);
      }
      if (restoreId) {
        const at = posts.findIndex((x) => x.id === restoreId);
        if (at >= 0) {
          restoreId = null;
          const to = at;
          requestAnimationFrame(() => (feed.scrollTop = to * feed.clientHeight));
        } else if (page > 6 || !hasNext) restoreId = null;
        else setTimeout(() => void more(), 0);
      }
      if (posts.length === 0) {
        feed.innerHTML = `<div class="tn-m-sempty">${emptyHtml('No Videos', `Nothing to watch here${hasNext ? ' yet' : ''}.`)}</div>`;
      }
    } catch (err) {
      if (closed) return;
      const box = `<div class="tn-m-sempty" data-err>${errBox(err, source.id)}</div>`;
      if (posts.length === 0) feed.innerHTML = box;
      else feed.insertAdjacentHTML('beforeend', box);
      feed.querySelector('[data-err] [data-retry]')?.addEventListener('click', () => {
        feed.querySelector('[data-err]')?.remove();
        void more();
      });
    } finally {
      loading = false;
    }
  };

  /** The stream for slide i (resolved once; the next slide's is fetched ahead). */
  const streamOf = (i: number): Promise<MediaStream> => {
    let s = streams.get(i);
    const x = posts[i];
    // A downloaded video: played from the phone (no site request).
    if (!s && x?.local) {
      s = Promise.resolve<MediaStream>({ url: x.local, type: 'mp4' });
      streams.set(i, s);
    }
    if (!s && x) {
      const sid = srcOf(x).id;
      s = callCore<MediaPostDetail>('media.post', { sourceId: sid, postId: x.id, peek: true }).then((d) => {
        const v = d.videos[x.videoIndex ?? 0];
        if (!v) throw new Error('This post has no video the app can play');
        // The list's cover can be a photo of the set: show this video's own first frame before it plays.
        const shot = v.poster;
        const el = slideOf(i);
        const im = el?.querySelector<HTMLImageElement>(':scope > img');
        if (shot && el && shot !== x.cover && !el.querySelector('video')) {
          const hidden = im?.classList.contains('is-hidden');
          im?.remove();
          el.insertAdjacentHTML('afterbegin', img(shot, '', relayOf(srcOf(x))));
          if (hidden) el.querySelector(':scope > img')?.classList.add('is-hidden');
          watchRelayed(el);
        }
        return callCore<MediaStream>('media.video', { sourceId: sid, ref: v.ref });
      });
      s.catch(() => streams.delete(i));
      streams.set(i, s);
    }
    return s ?? Promise.reject(new Error('No such video'));
  };

  /** Watch progress for Continue Watching: a few seconds in, then every 10 s and when leaving. */
  const progress = new Map<number, { from: number; at: number }>();
  const record = (i: number, v: HTMLVideoElement, force = false): void => {
    const x = posts[i];
    const pr = progress.get(i) ?? { from: v.currentTime, at: 0 };
    progress.set(i, pr);
    if (!x || !Number.isFinite(v.duration) || v.currentTime - pr.from < 5) return;
    const now = Date.now();
    if (!force && now - pr.at < 10_000) return;
    pr.at = now;
    void callCore('media.progress', { sourceId: srcOf(x).id, postId: x.id, position: v.currentTime, duration: v.duration })
      .then(() => stateChanged())
      .catch(() => undefined);
  };

  const unload = (i: number): void => {
    const el = slideOf(i);
    const v = el?.querySelector('video');
    if (!el || !v) return;
    record(i, v, true);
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

  const play = async (i: number): Promise<void> => {
    const el = slideOf(i);
    if (!el || closed) return;
    let v = el.querySelector('video');
    if (v) {
      void v.play().catch(() => undefined);
      return;
    }
    showState(el, '<span class="spin"></span>');
    try {
      const s = await streamOf(i);
      if (closed || active !== i || !el.isConnected) return;
      if (needsNative(s)) {
        // Needs request headers: only the native player can send them (one tap, full screen).
        showState(el, `<button type="button" class="btn" style="width:auto;margin:0" data-snative="${i}">${icon('play.fill', 16)} Play</button>`);
        return;
      }
      v = document.createElement('video');
      v.playsInline = true;
      v.setAttribute('playsinline', '');
      v.muted = muted;
      v.preload = 'auto';
      v.loop = endMode === 'loop';
      const resume = resumeMap.get(`${srcOf(posts[i]).id}|${posts[i]?.id ?? ''}`);
      if (resume) {
        const vv = v;
        vv.addEventListener('loadedmetadata', () => {
          if (vv.currentTime < 1 && Number.isFinite(vv.duration) && resume < vv.duration - 3) vv.currentTime = resume;
        }, { once: true });
      }
      v.addEventListener('playing', () => {
        showState(el, '');
        el.querySelector('img')?.classList.add('is-hidden');
        // Low-res video: sharpened on a canvas over it (the setting Sharpen Low-Res Videos; it turns itself off
        // when the phone can't keep up or the frames can't be read).
        const vv = v;
        if (vv && sharpOn && (vv.crossOrigin === 'anonymous' || vv.currentSrc.startsWith(location.origin)) && !sharpeners.has(vv)) {
          const sh = sharpenVideo(vv, el);
          if (sh) sharpeners.set(vv, sh);
        }
      });
      v.addEventListener('waiting', () => showState(el, '<span class="spin"></span>'));
      v.addEventListener('timeupdate', () => {
        const bar = el.querySelector<HTMLElement>('.tn-m-sprog i');
        if (bar && v && Number.isFinite(v.duration) && v.duration > 0) bar.style.width = `${(v.currentTime / v.duration) * 100}%`;
        if (v) record(i, v);
      });
      v.addEventListener('ended', () => {
        if (v) record(i, v, true);
        if (endMode === 'shuffle') {
          // A random reel not played yet in this feed (more are loaded when few are left); next if none.
          const left = posts.map((_, j) => j).filter((j) => j !== i && !played.has(j));
          if (left.length < 4 && hasNext) void more();
          const pick = left[Math.floor(Math.random() * left.length)];
          (slideOf(pick ?? i + 1) ?? slideOf(i + 1))?.scrollIntoView({ behavior: 'instant' });
          return;
        }
        slideOf(i + 1)?.scrollIntoView({ behavior: 'smooth' });
      });
      v.addEventListener('error', () => {
        // The sharpening route failed to load: play it the normal way instead (no sharpening).
        if (v && v.crossOrigin === 'anonymous') {
          v.removeAttribute('crossorigin');
          v.src = pageUrl(s) ?? s.url;
          void v.play().catch(() => undefined);
          return;
        }
        showState(el, `<span>${icon('exclamationmark.triangle', 22)} This video didn't load.</span><button type="button" class="btn alt" style="width:auto;margin:0" data-sretry="${i}">Try Again</button>`);
      });
      fitTall(v, el);
      const sharp = sharpOn ? sharpUrl(s, posts[i]?.height) : null;
      if (sharp) v.crossOrigin = 'anonymous';
      v.src = sharp ?? pageUrl(s) ?? s.url;
      el.prepend(v);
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
      showState(el, `<div data-err style="display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center"><b>${esc(errTitle(err))}</b><span>${esc(errText(err))}</span><div style="display:flex;gap:8px">${verifyHtml(err, source.id)}<button type="button" class="btn alt" style="width:auto;margin:0" data-retry data-sretry="${i}">Try Again</button></div></div>`);
    }
  };

  const setActive = (i: number): void => {
    if (i === active || closed) return;
    const prev = active;
    active = i;
    if (prev >= 0) {
      const pe = slideOf(prev);
      pe?.querySelector('video')?.pause();
      // iOS may drop a paused, off-screen video's picture: the preview goes back over it (no black slide on return).
      pe?.querySelector('img')?.classList.remove('is-hidden');
    }
    for (const el of feed.querySelectorAll<HTMLElement>('[data-slide]')) {
      const j = Number(el.dataset.slide);
      if (Math.abs(j - i) > FEED_KEEP) unload(j);
    }
    played.add(i);
    drawFeedSave();
    void play(i);
    void streamOf(i + 1).catch(() => undefined); // the next one is ready when the swipe lands
    if (i >= posts.length - 3) void more();
  };

  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) if (e.isIntersecting && e.intersectionRatio >= 0.6) setActive(Number((e.target as HTMLElement).dataset.slide));
    },
    { root: feed, threshold: [0.6] },
  );

  p.body.addEventListener('click', (ev) => {
    const t = ev.target as Element;
    if (t.closest('[data-fclose]')) return p.close();
    if (t.closest('[data-fsave]')) {
      const x = posts[active];
      if (!x) return;
      const k = keyOf(x);
      const on = !savedKeys.has(k);
      if (on) savedKeys.add(k);
      else savedKeys.delete(k);
      drawFeedSave();
      haptic();
      // The post as a list shows it (the feed's own fields stripped; a per-video slide saves its whole post).
      const { src: _src, videoIndex: vi, ...rest } = x;
      const post = vi === undefined ? rest : { ...rest, title: rest.title.replace(/ · Video \d+$/, '') };
      void callCore('media.save', { sourceId: srcOf(x).id, post, on })
        .then(() => {
          toast(on ? 'Saved' : 'Removed from Saved');
          for (const w of savedWatchers) w();
        })
        .catch((err: unknown) => {
          if (on) savedKeys.delete(k);
          else savedKeys.add(k);
          drawFeedSave();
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
      slideOf(i)?.querySelector('video')?.remove();
      void play(i);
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
      void Promise.all([streamOf(i), upscaleOn()]).then(([s, upscale]) => TachiNative.playVideo({ url: s.url, headers: s.headers ?? {}, startAt: 0, upscale, ...(s.retag ? { retag: true } : {}) })).catch((err: unknown) => toast(errText(err), true));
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
    const label = slide.querySelector('.tn-m-scrubt');
    if (label) label.textContent = `${formatDuration(scrub.t)} / ${formatDuration(v.duration)}`;
    framePreview(strip, v).show(scrub.t, x);
  };
  const endScrub = (commit: boolean): void => {
    if (!scrub) return;
    const { strip, slide, v, wasPlaying, t } = scrub;
    scrub = null;
    slide.classList.remove('is-scrubbing');
    framePreview(strip, v).hide();
    if (commit) v.currentTime = Math.min(t, Math.max(0, v.duration - 0.25));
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
    io.disconnect();
    document.removeEventListener('visibilitychange', onHide);
    const here = posts[active];
    if (here) {
      try {
        localStorage.setItem(placeKey, JSON.stringify({ id: here.id, at: Date.now() }));
      } catch {
        // storage full: no place memory
      }
    }
    for (const el of feed.querySelectorAll<HTMLElement>('[data-slide]')) unload(Number(el.dataset.slide));
  });
  if (start && start.posts.length) {
    // Opened from a tapped video: the list's videos so far, scrolled to that one; then the list's next pages.
    posts.push(...start.posts);
    page = start.nextPage;
    hasNext = start.hasNext;
    feed.innerHTML = posts.map((x, i) => slideHtml(x, i)).join('');
    watchRelayed(feed);
    requestAnimationFrame(() => {
      feed.scrollTop = Math.min(start.index, posts.length - 1) * feed.clientHeight;
      for (const el of feed.querySelectorAll<HTMLElement>('[data-slide]')) io.observe(el);
    });
  } else void more();
  return p;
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

/** Sorts a loaded row by what the app knows (unknown values last); relevance/views/rating keep the site's order. */
function sortLoaded(items: MediaPost[], sort: MediaFilters['sort']): MediaPost[] {
  const by = (v: (p: MediaPost) => number | undefined, desc: boolean): MediaPost[] =>
    [...items].sort((a, b) => {
      const x = v(a);
      const y = v(b);
      if (x === undefined || y === undefined) return x === undefined ? (y === undefined ? 0 : 1) : -1;
      return desc ? y - x : x - y;
    });
  if (sort === 'longest') return by((p) => p.durationSec, true);
  if (sort === 'shortest') return by((p) => p.durationSec, false);
  if (sort === 'quality') return by((p) => p.height, true);
  if (sort === 'newest') return by((p) => (p.date ? Date.parse(p.date) || undefined : undefined), true);
  return items;
}

/** What the filter sheet offers across every source: anything at least one source can do. */
function allSections(list: MediaSourceInfo[]): FilterSections {
  const per = list.map((s) => sectionsFor(s.filters, seenOf(s.id), true));
  // Search All sorts each row itself (lengths, qualities and dates it has), so every sort is offered there.
  const sorts = MEDIA_SORT_ORDER.filter((k) => k !== 'views' && k !== 'rating' ? true : per.some((x) => x.sorts.includes(k)));
  return { sorts, length: per.some((x) => x.length), quality: per.some((x) => x.quality), within: per.some((x) => x.within), type: true };
}
const MEDIA_SORT_ORDER = ['relevance', 'newest', 'views', 'rating', 'longest', 'shortest', 'quality'] as const;

/**
 * A length or quality filter on a source that can't apply it and whose post lacks the fact: hidden here, so a
 * "40+ min" search never shows posts of unknown length from sources that don't know.
 */
function strictPass(p: MediaPost, f: MediaFilters, s: FilterSections, support: MediaSourceInfo['filters']): boolean {
  if ((f.minMinutes !== undefined || f.maxMinutes !== undefined) && support?.duration !== true && p.durationSec === undefined && s.length) return false;
  if (f.minHeight !== undefined && support?.quality !== true && p.height === undefined && s.quality) return false;
  return true;
}

/** Genres + categories for search (fetched once per app run; media.genres caches on the core side too). */
let genreIndex: Promise<GenreEntry[]> | null = null;
function genresForSearch(): Promise<GenreEntry[]> {
  genreIndex ??= callCore<{ genres: GenreEntry[]; categories?: GenreEntry[] }>('media.genres')
    .then((r) => [...(r.categories ?? []), ...r.genres])
    .catch(() => {
      genreIndex = null;
      return [];
    });
  return genreIndex;
}

/** Whether the native player can upscale here (iOS 26+), asked once; false on the PC and older builds. */
let capsAsk: Promise<{ upscale: boolean }> | null = null;
export function videoCaps(): Promise<{ upscale: boolean }> {
  capsAsk ??= TachiNative.videoCaps().catch(() => ({ upscale: false }));
  return capsAsk;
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
    // People first: names that match across sources (each card opens that source's gallery for them).
    const cards = new Map<string, { source: MediaSourceInfo; g: GroupCard }>();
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
      wireGrid(
        section,
        { source: s, posts, feed: () => ({ title: `“${query}” · ${s.name}`, load: (page) => callCore<MediaPage<MediaPost>>('media.search', { sourceId: s.id, query, page, filters: rowFilters() }), nextPage: 2, hasNext: true }) },
        new Map(),
      );
      section.querySelector('[data-all]')?.addEventListener('click', () => {
        if (tapOk()) openSource(s, { query });
      });
      const load = (): void => {
        void run(() => callCore<MediaPage<MediaPost>>('media.search', { sourceId: s.id, query, page: 1, filters: rowFilters() }))
          .then((res) => {
            if (gen !== mine) return;
            noteMeta(s.id, res.items);
            const passed = res.items.filter((x) => strictPass(x, f, sec, s.filters));
            const items = sortLoaded(
              listOrder === 'popular' && !f.sort ? passed : rankByMatch(passed, query, (x) => `${x.title} ${(x.groups ?? []).map((g) => g.name).join(' ')}`),
              f.sort,
            );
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
    const [genres, follows, hist] = await Promise.all([
      genresForSearch(),
      callCore<FollowEntry[]>('media.follows').catch(() => [] as FollowEntry[]),
      callCore<HistoryEntry[]>('media.history').catch(() => [] as HistoryEntry[]),
    ]);
    const box = results.querySelector<HTMLElement>('[data-ctx]');
    if (gen !== mine || !box) return;
    const gHits = bestMatches(genres, query, (g) => [g.name, ...(g.aka ?? [])], 2, 8);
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
      html += `<div class="sec" style="padding-left:0">Genres</div><div class="tn-m-chips tn-m-fchips">${gHits
        .map((g) => `<button type="button" class="tn-m-chip" data-gkey="${esc(g.key)}">${esc(g.name)}<span class="tn-m-chipn">${g.members ? plural(g.members.length, 'genre') : plural(g.sources.length, 'source')}</span></button>`)
        .join('')}</div>`;
    } else {
      const guess = didYouMean(query, [...genres.map((g) => g.name), ...follows.map((x) => x.group.name)]);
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
