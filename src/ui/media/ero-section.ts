/**
 * The ERO section (personal build): everything gallery (photo & video sources), apart from the novel side. Its bottom
 * bar (shell/section-bar.tsx) has its own tabs:
 *   Home       the source list and shortcuts (renderGalleries: Search All, Watch, Cosplay, Genres; Library rows;
 *              sources; Add Gallery Source), search and back to top in its bar;
 *   Saved      openSaved, Downloads openDownloads, Recent openHistory: the same screens, as tabs (embedGalleryView);
 *   Watch      the swipe feed of every video (opens when the tab is tapped), with Cosplay / Genres / Search tiles.
 * The gallery settings (Hide AI, Sharpen, reels, Enhance, Hidden, Video Problems) live in Settings › ERO
 * (buildEroSettings). While the section shows, the app switcher's snapshot is covered (privacy cover), as it is
 * while any gallery screen is open.
 *
 * DOM-built like the rest of media-ui; the shell's Preact host (ero-host.tsx) owns the panes.
 */
import { symbols } from '@v1/ui/state/store.ts';
import { callCore } from '../capacitor-client.ts';
import { icon } from '../native/panel.ts';
import { TachiNative } from '../native/prelude.ts';
import { wireBackToTop } from './back-to-top.ts';
import { enhanceCaps } from './enhance-queue.ts';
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
  openVideoDiagnostics,
  openWatch,
  reelsFitSetting,
  renderGalleries,
  setListOrder,
  setReelsFit,
  videoCaps,
} from './media-ui.ts';

/** SF Symbols v1's fixed list doesn't have (the gallery screens' icons): asked for once. */
const SYMBOLS = ['flame.fill', 'play.fill', 'photo.on.rectangle', 'magnifyingglass', 'tag', 'plus', 'xmark', 'info.circle', 'arrow.clockwise', 'ellipsis.circle', 'line.3.horizontal.decrease', 'exclamationmark.triangle', 'speaker.wave.2.fill', 'speaker.slash.fill', 'person.2', 'play.rectangle.fill', 'square.grid.2x2.fill', 'arrow.up.left.and.arrow.down.right', 'checkmark', 'checkmark.circle.fill', 'chevron.right', 'heart', 'heart.fill', 'bookmark', 'bookmark.fill', 'clock.fill', 'arrow.down.circle.fill', 'arrow.down.circle', 'trash', 'eye.slash', 'film.stack', 'chevron.up.chevron.down', 'line.3.horizontal.decrease.circle', 'square.grid.2x2', 'clock', 'play.rectangle', 'photo.on.rectangle', 'person.fill', 'arrow.up.circle', 'sparkles.tv.fill', 'gearshape'];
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
const ENHANCE_LABELS = { '4k': '4K', '1440p': '1440p', off: 'Off' } as const;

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

/** ERO › Home: the source list and shortcuts, a link to Settings › ERO at the bottom. */
export function buildEroHome(openSettings: () => void): HTMLElement {
  const el = document.createElement('section');
  el.className = 'screen is-root';
  el.dataset.testid = 'screen-ero';
  el.innerHTML = `${navbar(
    'ERO',
    `<button type="button" class="bar-btn tap tap-dim tn-ero-top" data-ero-top aria-label="Back to top">${icon('arrow.up.circle', 22)}</button><button type="button" class="bar-btn tap tap-dim" data-ero-search aria-label="Search all galleries">${icon('magnifyingglass', 22)}</button>`,
  )}<div class="scroll screen-scroll"><div class="scroll-content"><div class="src-list" data-ero-list></div><div class="src-list tn-ero-more"><div class="src-row"><button type="button" class="src-main tap tap-row" data-ero-settings data-testid="ero-settings-link"><span class="tn-m-srcicon" aria-hidden="true">${icon('gearshape', 20)}</span><span class="src-text"><span class="src-name ellipsis">Gallery Settings</span><span class="src-sub ellipsis">AI posts, reels, Enhance, Hidden</span></span></button></div></div></div></div>`;
  const scroller = wireNavbar(el);
  el.querySelector('[data-ero-search]')?.addEventListener('click', () => openGallerySearch());
  el.querySelector('[data-ero-settings]')?.addEventListener('click', openSettings);
  // Back to top (button + a tap on the title) once the list has scrolled 1.5 screens.
  wireBackToTop(scroller, el.querySelector('[data-ero-top]') as HTMLElement, el.querySelector<HTMLElement>('.navbar-title'));
  const list = el.querySelector('[data-ero-list]') as HTMLElement;
  renderGalleries(list);
  window.addEventListener(MEDIA_SOURCES_CHANGED, () => renderGalleries(list));
  return el;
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

/** Settings › ERO: the gallery settings group (v1's grouped-list markup), wired to media.prefs. */
export function buildEroSettings(): HTMLElement {
  ensureEroSymbols();
  const el = document.createElement('div');
  el.className = 'grouped';
  el.dataset.testid = 'ero-settings';
  el.innerHTML = `<section class="group"><h3 class="group-header">Galleries</h3><div class="group-body"><label class="row row-switch" data-testid="ero-hide-ai"><span class="row-main"><span class="row-title">Hide AI-Made Posts</span><span class="row-subtitle">Posts tagged or titled as AI-generated</span></span><input type="checkbox" class="switch${SWITCH_OK ? ' is-native' : ''}" switch data-hide-ai aria-label="Hide AI-made posts"></label><div class="row row-select tap tap-row" data-testid="ero-search-order"><span class="row-main"><span class="row-title">Show First</span></span><span class="row-value" data-search-order-label>Most Popular</span>${icon('chevron.up.chevron.down', 13, 'row-chevron')}<select class="row-select-native" data-search-order aria-label="Order of lists and search results"><option value="popular">Most Popular</option><option value="match">Site Order</option></select></div><button type="button" class="row tap tap-row" data-ero-hidden data-testid="ero-hidden"><span class="row-main"><span class="row-title">Hidden</span></span><span class="row-value" data-hidden-count></span>${icon('chevron.right', 13, 'row-chevron')}</button></div></section><section class="group"><h3 class="group-header">Videos</h3><div class="group-body"><label class="row row-switch" data-testid="ero-upscale" data-upscale-row hidden><span class="row-main"><span class="row-title">Sharpen Low-Res Videos</span><span class="row-subtitle">Upscales 720p and lower in reels and full screen</span></span><input type="checkbox" class="switch${SWITCH_OK ? ' is-native' : ''}" switch data-upscale aria-label="Sharpen low-res videos"></label><div class="row row-select tap tap-row" data-testid="ero-feed-end"><span class="row-main"><span class="row-title">When a Reel Ends</span></span><span class="row-value" data-feed-end-label>Next Video</span>${icon('chevron.up.chevron.down', 13, 'row-chevron')}<select class="row-select-native" data-feed-end aria-label="When a reel ends"><option value="loop">Loop</option><option value="next">Next Video</option><option value="shuffle">Shuffle</option></select></div><div class="row row-select tap tap-row" data-testid="ero-reels-fit"><span class="row-main"><span class="row-title">Reels</span><span class="row-subtitle">Pinch a reel to switch for now</span></span><span class="row-value" data-reels-fit-label>Fit Whole Video</span>${icon('chevron.up.chevron.down', 13, 'row-chevron')}<select class="row-select-native" data-reels-fit aria-label="Reels: fit whole video or fill screen"><option value="fit">Fit Whole Video</option><option value="fill">Fill Screen</option></select></div><button type="button" class="row tap tap-row" data-ero-vdiag data-testid="ero-vdiag"><span class="row-main"><span class="row-title">Video Problems</span></span>${icon('chevron.right', 13, 'row-chevron')}</button></div></section><section class="group"><h3 class="group-header">Enhance</h3><div class="group-body"><div class="row row-select tap tap-row" data-testid="ero-enhance"><span class="row-main"><span class="row-title">Enhance Downloads To</span><span class="row-subtitle">Downloaded videos are upscaled on this phone</span></span><span class="row-value" data-enhance-label>1440p</span>${icon('chevron.up.chevron.down', 13, 'row-chevron')}<select class="row-select-native" data-enhance aria-label="Enhance downloaded videos to"><option value="1440p">1440p</option><option value="4k">4K (for TV, slower)</option><option value="off">Off (keep original)</option></select></div><div class="row row-select tap tap-row" data-testid="ero-smooth" data-smooth-row hidden><span class="row-main"><span class="row-title">Smoothness</span><span class="row-subtitle">Enhanced videos play this smooth</span></span><span class="row-value" data-smooth-label>60 fps</span>${icon('chevron.up.chevron.down', 13, 'row-chevron')}<select class="row-select-native" data-smooth aria-label="Smoothness of enhanced videos"><option value="60">60 fps</option><option value="120">120 fps (slower, hotter)</option></select></div></div></section>`;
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
  const enhance = q<HTMLSelectElement>('[data-enhance]');
  const enhanceLabel = q<HTMLElement>('[data-enhance-label]');
  const smooth = q<HTMLSelectElement>('[data-smooth]');
  const smoothLabel = q<HTMLElement>('[data-smooth-label]');
  enhance.addEventListener('change', () => {
    enhanceLabel.textContent = ENHANCE_LABELS[enhance.value as keyof typeof ENHANCE_LABELS] ?? '1440p';
    void callCore('media.setPrefs', { enhanceTarget: enhance.value }).catch(() => undefined);
  });
  smooth.addEventListener('change', () => {
    smoothLabel.textContent = `${smooth.value} fps`;
    void callCore('media.setPrefs', { enhanceFps: Number(smooth.value) === 120 ? 120 : 60 }).catch(() => undefined);
  });
  // 120 fps only where the screen shows 120 (ProMotion); elsewhere enhanced videos are 60.
  void enhanceCaps().then((c) => {
    const row = el.querySelector<HTMLElement>('[data-smooth-row]');
    if (row) row.hidden = c.maxFps < 120;
  });
  const loadPrefs = (): void => {
    void callCore<{ hideAi: boolean; upscale: boolean; feedEnd: 'loop' | 'next' | 'shuffle'; searchOrder: 'popular' | 'match'; hidden: unknown[]; enhanceTarget?: '4k' | '1440p' | 'off'; enhanceFps?: 60 | 120 }>('media.prefs')
      .then((p) => {
        const target = p.enhanceTarget ?? '1440p';
        enhance.value = target;
        enhanceLabel.textContent = ENHANCE_LABELS[target];
        smooth.value = String(p.enhanceFps ?? 60);
        smoothLabel.textContent = `${p.enhanceFps ?? 60} fps`;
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
  // Reels: fit the whole video (default; fills only when that crops 8 % or less) or fill the screen. Kept on the phone.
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
  feedEnd.addEventListener('change', () => {
    feedEndLabel.textContent = FEED_END_LABELS[feedEnd.value as keyof typeof FEED_END_LABELS] ?? 'Next Video';
    void callCore('media.setPrefs', { feedEnd: feedEnd.value }).catch(() => undefined);
  });
  el.querySelector('[data-ero-hidden]')?.addEventListener('click', () => openHidden());
  el.querySelector('[data-ero-vdiag]')?.addEventListener('click', () => openVideoDiagnostics());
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
