/**
 * The ERO section (personal build): everything gallery (photo & video sources), apart from the novel side. Its bottom
 * bar (shell/section-bar.tsx) has its own tabs:
 *   Home       Direction A (ero-home.ts): type pills, the Watch card, Continue Watching, Following, genres, source
 *              cards with their "new" counts, the endless merged grid; Search and ⋯ (Add Source, Gallery Settings,
 *              Hidden) in its bar;
 *   Saved      openSaved, Downloads openDownloads, Recent openHistory: the same screens, as tabs (embedGalleryView);
 *   Watch      the swipe feed of every video (opens when the tab is tapped), with Cosplay / Genres / Search tiles.
 * The gallery settings (Hide AI, Sharpen, Smooth Motion, reels, Hidden, Video Problems, Download Problems) live in Settings › ERO
 * (buildEroSettings). While the section shows, the app switcher's snapshot is covered (privacy cover), as it is
 * while any gallery screen is open.
 *
 * DOM-built like the rest of media-ui; the shell's Preact host (ero-host.tsx) owns the panes.
 */
import { symbols } from '@v1/ui/state/store.ts';
import { callCore } from '../capacitor-client.ts';
import { icon } from '../native/panel.ts';
import { TachiNative } from '../native/prelude.ts';
import { setSmoothMotion, smoothMotion } from '../native/smooth-motion.ts';
import { VIDEO_FIT_CHANGED } from '../native/video-fit.ts';
import { eroHomeScript } from '../ero-home/lazy.ts';
import { eroTasteScript } from '../ero-taste/lazy.ts';
import { eroListsScript } from '../ero-lists/lazy.ts';
import { loadLikeCount, onLikes } from './likes.ts';
import {
  embedGalleryView,
  gallerySources,
  MEDIA_PREFS_CHANGED,
  MEDIA_SOURCES_CHANGED,
  MEDIA_STATE_CHANGED,
  openCosplay,
  openDownloads,
  openGallerySearch,
  openGenres,
  openHidden,
  openHistory,
  openSaved,
  openDownloadProblems,
  openVideoDiagnostics,
  openWatch,
  reelsFitSetting,
  setListOrder,
  setReelsFit,
  videoCaps,
} from './media-ui.ts';
import { downloadProblems, PROBLEMS_CHANGED } from './download-problems.ts';
import { AUTO60_NOTE, autoUpgradeLine, fps60Status, watchFps60 } from './fps60-ui.ts';
import type { Fps60Status } from '../../core/media/fps60.ts';

/** SF Symbols v1's fixed list doesn't have (the gallery screens' icons): asked for once. */
const SYMBOLS = ['flame.fill', 'play.fill', 'photo.on.rectangle', 'magnifyingglass', 'tag', 'plus', 'xmark', 'info.circle', 'arrow.clockwise', 'ellipsis.circle', 'line.3.horizontal.decrease', 'exclamationmark.triangle', 'speaker.wave.2.fill', 'speaker.slash.fill', 'person.2', 'play.rectangle.fill', 'square.grid.2x2.fill', 'arrow.up.left.and.arrow.down.right', 'checkmark', 'checkmark.circle.fill', 'chevron.right', 'heart', 'heart.fill', 'bookmark', 'bookmark.fill', 'clock.fill', 'arrow.down.circle.fill', 'arrow.down.circle', 'trash', 'eye.slash', 'film.stack', 'chevron.up.chevron.down', 'line.3.horizontal.decrease.circle', 'square.grid.2x2', 'clock', 'play.rectangle', 'photo.on.rectangle', 'person.fill', 'arrow.up.circle', 'sparkles.tv.fill', 'gearshape', 'ellipsis', 'shuffle', 'square.on.square', 'person.crop.circle.badge.plus', 'person.crop.circle.badge.checkmark', 'minus.circle.fill'];
let symbolsAsked = false;
const SWITCH_OK = typeof HTMLInputElement !== 'undefined' && 'switch' in HTMLInputElement.prototype;

export function ensureEroSymbols(): void {
  if (symbolsAsked) return;
  symbolsAsked = true;
  const have = symbols.peek();
  const names = SYMBOLS.filter((n) => !(n in have));
  if (!names.length) return;
  void callCore<Record<string, string>>('native.symbols', { names, size: 64 })
    .then((got) => {
      if (Object.keys(got).length > 0) symbols.value = { ...symbols.peek(), ...got };
    })
    .catch(() => undefined);
}

const FEED_END_LABELS = { loop: 'Loop', next: 'Next Video', shuffle: 'Shuffle' } as const;

function navbar(title: string, right: string): string {
  return `<header class="navbar is-large"><div class="navbar-bg"></div><div class="navbar-row"><div class="navbar-side navbar-left"></div><div class="navbar-title ellipsis" role="heading" aria-level="2">${title}</div><div class="navbar-side navbar-right">${right}</div></div></header>`;
}

/** Collapses the large title into the bar on scroll (v1's Screen does the same). */
function wireNavbar(el: HTMLElement): HTMLElement {
  const bar = el.querySelector('.navbar') as HTMLElement;
  const scroller = el.querySelector('.screen-scroll') as HTMLElement;
  scroller.addEventListener('scroll', () => bar.classList.toggle('is-collapsed', scroller.scrollTop > 1), { passive: true });
  return scroller;
}

/**
 * ERO › Home (Direction A, src/ui/ero-home: pills, the Watch card, Continue Watching, Following, genres, sources, the
 * merged grid). Its own script (www/ui-ero-home.js): a spinner in place until it has run, an error with Try Again if
 * it can't load.
 */
export function buildEroHome(openSettings: () => void): HTMLElement {
  const el = document.createElement('section');
  el.className = 'screen is-root';
  el.dataset.testid = 'screen-ero';
  const ready = eroHomeScript.loaded();
  if (ready) {
    ready.mountEroHome(el, openSettings);
    return el;
  }
  const load = (): void => {
    el.innerHTML = `<div class="state" style="height:100%;justify-content:center" data-testid="ero-home-loading"><span class="spinner" style="width:28px;height:28px" role="progressbar" aria-label="Loading">${Array.from({ length: 8 }, (_, i) => `<i style="transform:rotate(${i * 45}deg);animation-delay:${(i - 8) * 0.125}s"></i>`).join('')}</span></div>`;
    eroHomeScript.load().then(
      (ui) => {
        el.replaceChildren();
        ui.mountEroHome(el, openSettings);
      },
      () => {
        el.innerHTML = `<div class="state" style="height:100%;justify-content:center" data-testid="error-state"><div class="state-title">Couldn’t Load the Home</div><div class="state-message">Something went wrong opening this screen.</div><button type="button" class="btn btn-primary tap" data-ero-home-retry>Try Again</button></div>`;
        el.querySelector('[data-ero-home-retry]')?.addEventListener('click', load);
      },
    );
  };
  load();
  return el;
}

/** The Home tab came back into view (ero-host.tsx): a no-op until its script has run. */
export function eroHomeShown(el: HTMLElement | null | undefined): void {
  eroHomeScript.loaded()?.eroHomeShown(el);
}

/** The Home's content leaves the page while another tab or section is in front, and comes back (ero-host.tsx). */
export function eroHomeParked(el: HTMLElement | null | undefined, on: boolean): void {
  eroHomeScript.loaded()?.eroHomeParked(el, on);
}

/** ERO › Watch: tiles for the feeds (the tab itself opens All Videos when tapped). */
export function buildEroWatch(): HTMLElement {
  const el = document.createElement('section');
  el.className = 'screen is-root';
  el.dataset.testid = 'screen-ero-watch';
  el.innerHTML = `${navbar('Watch', '')}<div class="scroll screen-scroll"><div class="scroll-content"><div class="src-list" data-watch-tiles></div></div></div>`;
  wireNavbar(el);
  const host = el.querySelector('[data-watch-tiles]') as HTMLElement;
  const draw = (): void => {
    const srcs = gallerySources();
    if (srcs === null) {
      host.innerHTML = '<div class="discover-grid is-2"><span class="discover-tile skel"></span><span class="discover-tile skel"></span></div>';
      return;
    }
    if (!srcs.length) {
      host.innerHTML = `<div class="state" data-testid="ero-watch-empty"><span class="state-icon">${icon('play.rectangle.fill', 44)}</span><h2 class="state-title">No Gallery Sources</h2><p class="state-message">Add a source on Home to watch its videos here.</p></div>`;
      return;
    }
    const tile = (act: string, ic: string, title: string, sub: string): string =>
      `<button type="button" class="discover-tile tap tap-scale" data-watch="${act}" data-testid="ero-watch-${act}"><span class="discover-icon">${icon(ic, 19)}</span><span class="discover-text"><span class="discover-title">${title}</span><span class="discover-sub">${sub}</span></span></button>`;
    const tiles = [
      tile('all', 'play.rectangle.fill', 'All Videos', 'Every source, one feed'),
      tile('cos', 'sparkles.tv.fill', 'Cosplay', 'Cos videos, every site'),
      ...(srcs.some((s) => s.kinds?.includes('genre')) ? [tile('genres', 'square.grid.2x2.fill', 'Genres', 'Browse by genre')] : []),
      ...(srcs.length > 1 ? [tile('search', 'magnifyingglass', 'Search All', 'Every source')] : []),
    ];
    host.innerHTML = `<div class="discover-grid is-${tiles.length}">${tiles.join('')}</div><p class="list-footnote">Swipe up and down in the feed. It plays where you stopped last time.</p>`;
  };
  draw();
  window.addEventListener(MEDIA_SOURCES_CHANGED, draw);
  host.addEventListener('click', (ev) => {
    const b = (ev.target as Element).closest<HTMLElement>('[data-watch]');
    if (!b) return;
    const act = b.dataset.watch;
    if (act === 'all') openWatch();
    else if (act === 'cos') openCosplay();
    else if (act === 'genres') openGenres();
    else if (act === 'search') openGallerySearch();
  });
  return el;
}

export type EmbeddedTab = 'saved' | 'downloads' | 'recent';

/** Saved / Downloads / Recent as a tab: the gallery screen built into `host` (replacing an older one). */
export function buildEmbedded(tab: EmbeddedTab, host: HTMLElement): void {
  host.replaceChildren();
  embedGalleryView(host, tab === 'saved' ? openSaved : tab === 'downloads' ? openDownloads : openHistory);
}

/** True when something a tab shows changed (saved, history, hidden): it rebuilds next time it shows. */
export function onGalleryStateChange(fn: () => void): void {
  window.addEventListener(MEDIA_STATE_CHANGED, fn);
  window.addEventListener(MEDIA_PREFS_CHANGED, fn);
}

let privacyOn = false;
/** The app switcher's snapshot is covered while the ERO section shows. */
export function setEroPrivacy(on: boolean): void {
  if (on === privacyOn) return;
  privacyOn = on;
  void TachiNative.setPrivacyCover({ on }).catch(() => undefined);
}

/** Settings › ERO › Save Videos at 60 fps: what the row says while the phone can do it. */
const SAVE60_NOTE = 'Downloads at 30 fps or less get the site’s 60 fps copy, or one made while charging with the app open';

/** Settings › ERO: the gallery settings group (v1's grouped-list markup), wired to media.prefs. */
export function buildEroSettings(): HTMLElement {
  ensureEroSymbols();
  const el = document.createElement('div');
  el.className = 'grouped';
  el.dataset.testid = 'ero-settings';
  el.innerHTML = `<section class="group"><h3 class="group-header">Galleries</h3><div class="group-body"><label class="row row-switch" data-testid="ero-hide-ai"><span class="row-main"><span class="row-title">Hide AI-Made Posts</span><span class="row-subtitle">Posts tagged or titled as AI-generated</span></span><input type="checkbox" class="switch${SWITCH_OK ? ' is-native' : ''}" switch data-hide-ai aria-label="Hide AI-made posts"></label><div class="row row-select tap tap-row" data-testid="ero-search-order"><span class="row-main"><span class="row-title">Show First</span></span><span class="row-value" data-search-order-label>Most Popular</span>${icon('chevron.up.chevron.down', 13, 'row-chevron')}<select class="row-select-native" data-search-order aria-label="Order of lists and search results"><option value="popular">Most Popular</option><option value="match">Site Order</option></select></div><button type="button" class="row tap tap-row" data-ero-hidden data-testid="ero-hidden"><span class="row-main"><span class="row-title">Hidden</span></span><span class="row-value" data-hidden-count></span>${icon('chevron.right', 13, 'row-chevron')}</button><button type="button" class="row tap tap-row" data-ero-homefeed data-testid="ero-home-feed"><span class="row-main"><span class="row-title">Home Feed</span><span class="row-subtitle">What each source adds to New Today</span></span>${icon('chevron.right', 13, 'row-chevron')}</button><button type="button" class="row tap tap-row" data-ero-taste data-testid="ero-your-taste"><span class="row-main"><span class="row-title">Your Taste</span><span class="row-subtitle">Likes and what For You learned</span></span><span class="row-value" data-taste-count></span>${icon('chevron.right', 13, 'row-chevron')}</button></div></section><section class="group"><h3 class="group-header">Videos</h3><div class="group-body"><div class="row row-select tap tap-row" data-testid="ero-video-quality"><span class="row-main"><span class="row-title">Video Quality</span><span class="row-subtitle">Streams start on their best version; long-press a video to see what plays</span></span><span class="row-value" data-vq-label>Highest on Wi-Fi</span>${icon('chevron.up.chevron.down', 13, 'row-chevron')}<select class="row-select-native" data-vq aria-label="Video quality"><option value="wifi">Highest on Wi-Fi</option><option value="always">Always Highest</option><option value="auto">Automatic</option></select></div><label class="row row-switch" data-testid="ero-upscale" data-upscale-row hidden><span class="row-main"><span class="row-title">Sharpen Low-Res Videos</span><span class="row-subtitle">Upscales 720p and lower in reels and full screen</span></span><input type="checkbox" class="switch${SWITCH_OK ? ' is-native' : ''}" switch data-upscale aria-label="Sharpen low-res videos"></label><label class="row row-switch" data-testid="ero-smooth-motion" data-smooth-row hidden><span class="row-main"><span class="row-title">Smooth Motion (60 fps)</span><span class="row-subtitle">30 fps and slower videos play at 60 in full screen (paused in Low Power Mode or when the phone is hot)</span></span><input type="checkbox" class="switch${SWITCH_OK ? ' is-native' : ''}" switch data-smooth-motion aria-label="Smooth motion, 60 fps"></label><label class="row row-switch" data-testid="ero-save60"><span class="row-main"><span class="row-title">Save Videos at 60 fps</span><span class="row-subtitle" data-save60-note>${SAVE60_NOTE}</span></span><input type="checkbox" class="switch${SWITCH_OK ? ' is-native' : ''}" switch data-save60 aria-label="Save videos at 60 fps"></label><label class="row row-switch" data-testid="ero-auto60" data-auto60-row hidden><span class="row-main"><span class="row-title">Upgrade Saved Videos to 60 fps Automatically</span><span class="row-subtitle" data-auto60-note>${AUTO60_NOTE}</span></span><input type="checkbox" class="switch${SWITCH_OK ? ' is-native' : ''}" switch data-auto60 aria-label="Upgrade saved videos to 60 fps automatically"></label><div class="row row-select tap tap-row" data-testid="ero-feed-end"><span class="row-main"><span class="row-title">When a Reel Ends</span></span><span class="row-value" data-feed-end-label>Next Video</span>${icon('chevron.up.chevron.down', 13, 'row-chevron')}<select class="row-select-native" data-feed-end aria-label="When a reel ends"><option value="loop">Loop</option><option value="next">Next Video</option><option value="shuffle">Shuffle</option></select></div><div class="row row-select tap tap-row" data-testid="ero-reels-fit"><span class="row-main"><span class="row-title">Full-Screen Videos</span><span class="row-subtitle">Every player; pinch a video to switch</span></span><span class="row-value" data-reels-fit-label>Fill Screen</span>${icon('chevron.up.chevron.down', 13, 'row-chevron')}<select class="row-select-native" data-reels-fit aria-label="Full-screen videos: fill screen or fit whole video"><option value="fill">Fill Screen</option><option value="fit">Fit Whole Video</option></select></div><button type="button" class="row tap tap-row" data-ero-vdiag data-testid="ero-vdiag"><span class="row-main"><span class="row-title">Video Problems</span></span>${icon('chevron.right', 13, 'row-chevron')}</button><button type="button" class="row tap tap-row" data-ero-dlprob data-testid="ero-dlprob"><span class="row-main"><span class="row-title">Download Problems</span><span class="row-subtitle">Failed downloads and saves, with what went wrong</span></span><span class="row-value" data-dlprob-count></span>${icon('chevron.right', 13, 'row-chevron')}</button></div></section>`;
  const q = <T extends Element>(sel: string): T => el.querySelector(sel) as T;
  const hideAi = q<HTMLInputElement>('[data-hide-ai]');
  const upscale = q<HTMLInputElement>('[data-upscale]');
  hideAi.checked = true;
  upscale.checked = true;
  const feedEnd = q<HTMLSelectElement>('[data-feed-end]');
  const feedEndLabel = q<HTMLElement>('[data-feed-end-label]');
  const hiddenCount = q<HTMLElement>('[data-hidden-count]');
  const searchOrder = q<HTMLSelectElement>('[data-search-order]');
  const searchOrderLabel = q<HTMLElement>('[data-search-order-label]');
  const orderName = (v: string): string => (v === 'match' ? 'Site Order' : 'Most Popular');
  searchOrder.addEventListener('change', () => {
    searchOrderLabel.textContent = orderName(searchOrder.value);
    setListOrder(searchOrder.value === 'match' ? 'match' : 'popular');
    void callCore('media.setPrefs', { searchOrder: searchOrder.value }).catch(() => undefined);
  });
  // Smooth Motion (60 fps): live frame smoothing in the native players, stored natively (shared with the anime
  // player's Picture menu); only shown where the phone can do it (iOS 26+).
  const smooth = q<HTMLInputElement>('[data-smooth-motion]');
  smooth.checked = true;
  void smoothMotion(true).then((s) => {
    smooth.checked = s.on;
    const row = el.querySelector<HTMLElement>('[data-smooth-row]');
    if (row) row.hidden = !s.supported;
  });
  smooth.addEventListener('change', () => {
    const want = smooth.checked;
    void setSmoothMotion(want)
      .then((s) => (smooth.checked = s.on))
      .catch(() => (smooth.checked = !want));
  });
  // Save Videos at 60 fps (core media/fps60.ts): a downloaded video at 30 fps or less is swapped for the site's own
  // 60 fps copy when there is one, otherwise the iPhone makes one while charging, with the app on screen. Stored in media.prefs (in backups).
  // Builds without the native copy maker, or iPhones that can't (iOS 26 + chip), say so and the switch is off.
  const save60 = q<HTMLInputElement>('[data-save60]');
  const save60Note = q<HTMLElement>('[data-save60-note]');
  save60.checked = true;
  const showSave60 = (on: boolean): void => {
    void callCore<{ available: boolean; supported: boolean; why?: string } | null>('media.fps60Status')
      .then((st) => {
        const can = !!st && st.available && st.supported;
        save60.disabled = !can;
        save60.checked = can && on;
        save60Note.textContent = can ? SAVE60_NOTE : (st?.why ?? 'Making 60 fps copies needs the next app build.');
      })
      .catch(() => (save60.checked = on));
  };
  save60.addEventListener('change', () => {
    const want = save60.checked;
    void callCore<{ saveAt60?: boolean }>('media.setPrefs', { saveAt60: want })
      .then((p) => (save60.checked = p.saveAt60 !== false))
      .catch(() => (save60.checked = !want));
  });
  // Upgrade Saved Videos to 60 fps Automatically (core media/fps60-auto.ts): saved videos under 50 fps rechecked on
  // Wi-Fi while the app is open and idle, replaced by the site's own 60 fps copy. Stored in media.prefs (in backups).
  // Shown only where the core runs it (its status has `auto`); the subtitle is its quiet summary, kept current.
  const auto60 = q<HTMLInputElement>('[data-auto60]');
  const auto60Row = q<HTMLElement>('[data-auto60-row]');
  const auto60Note = q<HTMLElement>('[data-auto60-note]');
  auto60.checked = true;
  const showAuto60 = (s: Fps60Status | null): void => {
    auto60Row.hidden = !s?.auto;
    if (s?.auto) auto60Note.textContent = autoUpgradeLine(s);
  };
  void fps60Status().then(showAuto60, () => undefined);
  const stopAuto60 = watchFps60((s) => {
    if (!el.isConnected && el.dataset.shown) return void stopAuto60();
    if (el.isConnected) el.dataset.shown = '1';
    showAuto60(s);
  });
  auto60.addEventListener('change', () => {
    const want = auto60.checked;
    void callCore<{ autoUpgrade60?: boolean }>('media.setPrefs', { autoUpgrade60: want })
      .then((p) => (auto60.checked = p.autoUpgrade60 !== false))
      .catch(() => (auto60.checked = !want));
  });
  // Video Quality (play-quality.ts, in the player chunk: told by the 'tn-video-quality' event, so this screen never
  // loads the player code): which version of a stream the players start on.
  const vq = q<HTMLSelectElement>('[data-vq]');
  const vqLabel = q<HTMLElement>('[data-vq-label]');
  const vqName = (v: string): string => vq.querySelector(`option[value="${v}"]`)?.textContent ?? 'Highest on Wi-Fi';
  vq.addEventListener('change', () => {
    const v = vq.value === 'always' || vq.value === 'auto' ? vq.value : 'wifi';
    vqLabel.textContent = vqName(v);
    window.dispatchEvent(new CustomEvent('tn-video-quality', { detail: v }));
    void callCore('media.setPrefs', { videoQuality: v }).catch(() => undefined);
  });
  const loadPrefs = (): void => {
    void callCore<{ hideAi: boolean; upscale: boolean; feedEnd: 'loop' | 'next' | 'shuffle'; searchOrder: 'popular' | 'match'; videoQuality?: string; saveAt60?: boolean; autoUpgrade60?: boolean; hidden: unknown[] }>('media.prefs')
      .then((p) => {
        showSave60(p.saveAt60 !== false);
        auto60.checked = p.autoUpgrade60 !== false;
        vq.value = p.videoQuality ?? 'wifi';
        vqLabel.textContent = vqName(vq.value);
        searchOrder.value = p.searchOrder;
        searchOrderLabel.textContent = orderName(p.searchOrder);
        hideAi.checked = p.hideAi;
        upscale.checked = p.upscale;
        feedEnd.value = p.feedEnd;
        feedEndLabel.textContent = FEED_END_LABELS[p.feedEnd];
        hiddenCount.textContent = p.hidden.length ? String(p.hidden.length) : '';
      })
      .catch(() => undefined);
  };
  loadPrefs();
  // Prefs only (the hidden list): progress ticks and follows never re-read the settings.
  window.addEventListener(MEDIA_PREFS_CHANGED, loadPrefs);
  // Full-screen videos (every player, app-wide; native/video-fit.ts): fill the screen (default) or fit the whole video
  // (fills only when that crops 8 % or less). A pinch in any player changes it too. Kept on the phone.
  const reelsFit = q<HTMLSelectElement>('[data-reels-fit]');
  const reelsFitLabel = q<HTMLElement>('[data-reels-fit-label]');
  const showFit = (): void => {
    reelsFitLabel.textContent = reelsFit.value === 'fill' ? 'Fill Screen' : 'Fit Whole Video';
  };
  reelsFit.value = reelsFitSetting();
  showFit();
  reelsFit.addEventListener('change', () => {
    setReelsFit(reelsFit.value === 'fill' ? 'fill' : 'fit');
    showFit();
  });
  // A pinch in a player changes it while this screen is in the stack.
  const syncFit = (): void => {
    if (!el.isConnected) return void window.removeEventListener(VIDEO_FIT_CHANGED, syncFit);
    reelsFit.value = reelsFitSetting();
    showFit();
  };
  window.addEventListener(VIDEO_FIT_CHANGED, syncFit);
  feedEnd.addEventListener('change', () => {
    feedEndLabel.textContent = FEED_END_LABELS[feedEnd.value as keyof typeof FEED_END_LABELS] ?? 'Next Video';
    void callCore('media.setPrefs', { feedEnd: feedEnd.value }).catch(() => undefined);
  });
  el.querySelector('[data-ero-hidden]')?.addEventListener('click', () => openHidden());
  // Settings › ERO › Home Feed (src/ui/ero-lists/home-feed.ts, its own script).
  el.querySelector('[data-ero-homefeed]')?.addEventListener('click', () => void eroListsScript.load().then((ui) => ui.openHomeFeed(), () => undefined));
  // Settings › ERO › Your Taste (src/ui/ero-taste): the like count beside it, kept current.
  el.querySelector('[data-ero-taste]')?.addEventListener('click', () => void eroTasteScript.load().then((ui) => ui.openYourTaste(), () => undefined));
  const tasteCount = q<HTMLElement>('[data-taste-count]');
  const drawTaste = (): void => void loadLikeCount().then((n) => (tasteCount.textContent = n > 0 ? String(n) : ''));
  drawTaste();
  onLikes((_k, learned) => void (learned || drawTaste()));
  el.querySelector('[data-ero-vdiag]')?.addEventListener('click', () => openVideoDiagnostics());
  el.querySelector('[data-ero-dlprob]')?.addEventListener('click', () => openDownloadProblems());
  // The count of failures kept (download-problems.ts), kept current while this screen shows.
  const dlCount = el.querySelector<HTMLElement>('[data-dlprob-count]');
  const drawDlCount = (): void => {
    const n = downloadProblems().length;
    if (dlCount) dlCount.textContent = n ? String(n) : '';
  };
  // (el is not in the page yet when this runs: the listener drops itself only once it was shown and then left.)
  const onDlProblems = (): void => {
    if (!el.isConnected) return void window.removeEventListener(PROBLEMS_CHANGED, onDlProblems);
    drawDlCount();
  };
  drawDlCount();
  window.addEventListener(PROBLEMS_CHANGED, onDlProblems);
  // Only on phones that can upscale (iOS 26+).
  void videoCaps().then((c) => {
    const row = el.querySelector<HTMLElement>('[data-upscale-row]');
    if (row) row.hidden = !c.upscale;
  });
  upscale.addEventListener('change', () => {
    void callCore('media.setPrefs', { upscale: upscale.checked }).catch(() => (upscale.checked = !upscale.checked));
  });
  hideAi.addEventListener('change', () => {
    void callCore('media.setPrefs', { hideAi: hideAi.checked }).catch(() => (hideAi.checked = !hideAi.checked));
  });
  return el;
}
