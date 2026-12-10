/**
 * The ERO tab (personal build): a 6th bottom tab, between Browse and History, that holds everything gallery
 * (photo & video sources), apart from the novel side. v1 (vendor/v1) owns the tab bar and is never edited, so
 * the tab is added to its DOM here: a button in the bar and a pane in the tabs root, shown with body.tn-ero-on.
 *
 * While ERO is on, v1's own active tab stays active underneath (its pane is only hidden); tapping any v1 tab turns
 * ERO off. Tapping the already-active v1 tab then must not count as a "reselect" (that scrolls it to the top), so
 * that tap is stopped before v1 sees it.
 */
import { symbols } from '@v1/ui/state/store.ts';
import { callCore } from '../capacitor-client.ts';
import { icon } from '../native/panel.ts';
import { wireBackToTop } from './back-to-top.ts';
import { enhanceCaps } from './enhance-queue.ts';
import { MEDIA_PREFS_CHANGED, openGallerySearch, openHidden, openVideoDiagnostics, reelsFitSetting, renderGalleries, setListOrder, setReelsFit, videoCaps } from './media-ui.ts';

const ON_KEY = 'tachinovel.v2.eroTab';
const ON_CLASS = 'tn-ero-on';
const TAB_ICON = 'flame.fill';

let pane: HTMLElement | null = null;
let style: HTMLStyleElement | null = null;

function ensureStyle(): void {
  if (style) return;
  style = document.head.appendChild(document.createElement('style'));
  style.textContent = `
.${ON_CLASS} .tabs-root>.tab-pane.is-active:not(.tn-ero-pane){visibility:hidden;content-visibility:hidden}
.tn-ero-pane{z-index:0}
.tn-ero-top{opacity:0;pointer-events:none;transition:opacity .2s}
.tn-ero-top.is-on{opacity:1;pointer-events:auto}
.${ON_CLASS} .tn-ero-pane{visibility:visible;content-visibility:visible}
.${ON_CLASS} .tabbar-item.is-active:not([data-testid="tab-ero"]){color:var(--label)}
.${ON_CLASS} .tabbar-item.is-active:not([data-testid="tab-ero"])::before{opacity:0;transform:scale(.86)}
.${ON_CLASS} [data-testid="tab-ero"]{color:var(--tint)}
.${ON_CLASS} [data-testid="tab-ero"]::before{opacity:1;transform:none}
`;
}

/** SF Symbols v1's fixed list doesn't have (the tab's flame and the gallery screens' icons): asked for once. */
const SYMBOLS = [TAB_ICON, 'play.fill', 'photo.on.rectangle', 'magnifyingglass', 'tag', 'plus', 'xmark', 'info.circle', 'arrow.clockwise', 'ellipsis.circle', 'line.3.horizontal.decrease', 'exclamationmark.triangle', 'speaker.wave.2.fill', 'speaker.slash.fill', 'person.2', 'play.rectangle.fill', 'square.grid.2x2.fill', 'arrow.up.left.and.arrow.down.right', 'checkmark', 'checkmark.circle.fill', 'chevron.right', 'heart', 'heart.fill', 'bookmark', 'bookmark.fill', 'clock.fill', 'arrow.down.circle.fill', 'arrow.down.circle', 'trash', 'eye.slash', 'film.stack', 'chevron.up.chevron.down', 'line.3.horizontal.decrease.circle', 'square.grid.2x2', 'clock', 'play.rectangle', 'bookmark', 'photo.on.rectangle', 'person.fill', 'arrow.up.circle'];
let symbolsAsked = false;
const SWITCH_OK = 'switch' in HTMLInputElement.prototype;

function ensureSymbols(): void {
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

function isOn(): boolean {
  return document.body.classList.contains(ON_CLASS);
}

function setOn(on: boolean): void {
  document.body.classList.toggle(ON_CLASS, on);
  const btn = document.querySelector<HTMLElement>('[data-testid="tab-ero"]');
  btn?.setAttribute('aria-selected', String(on));
  if (pane) pane.inert = !on;
  try {
    if (on) localStorage.setItem(ON_KEY, '1');
    else localStorage.removeItem(ON_KEY);
  } catch {
    // storage unavailable: the app opens on v1's tab
  }
  if (on && pane) {
    const list = pane.querySelector<HTMLElement>('[data-ero-list]');
    if (list) renderGalleries(list);
  }
}

const FEED_END_LABELS = { loop: 'Loop', next: 'Next Video', shuffle: 'Shuffle' } as const;
const ENHANCE_LABELS = { '4k': '4K', '1440p': '1440p', off: 'Off' } as const;

function buildPane(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'tab-pane tn-ero-pane';
  el.dataset.tab = 'ero';
  el.inert = true;
  el.innerHTML = `<section class="screen is-root" data-testid="screen-ero"><header class="navbar is-large"><div class="navbar-bg"></div><div class="navbar-row"><div class="navbar-side navbar-left"></div><div class="navbar-title ellipsis" role="heading" aria-level="2">ERO</div><div class="navbar-side navbar-right"><button type="button" class="bar-btn tap tap-dim tn-ero-top" data-ero-top aria-label="Back to top">${icon('arrow.up.circle', 22)}</button><button type="button" class="bar-btn tap tap-dim" data-ero-search aria-label="Search all galleries">${icon('magnifyingglass', 22)}</button></div></div></header><div class="scroll screen-scroll"><div class="scroll-content"><div class="src-list" data-ero-list></div><h3 class="list-header">Settings</h3><section class="group" style="margin:0 16px"><div class="group-body"><label class="row row-switch" data-testid="ero-hide-ai"><span class="row-main"><span class="row-title">Hide AI-Made Posts</span><span class="row-subtitle">Posts tagged or titled as AI-generated</span></span><input type="checkbox" class="switch${SWITCH_OK ? ' is-native' : ''}" switch data-hide-ai aria-label="Hide AI-made posts"></label><label class="row row-switch" data-testid="ero-upscale" data-upscale-row hidden><span class="row-main"><span class="row-title">Sharpen Low-Res Videos</span><span class="row-subtitle">Upscales 720p and lower in reels and full screen</span></span><input type="checkbox" class="switch${SWITCH_OK ? ' is-native' : ''}" switch data-upscale aria-label="Sharpen low-res videos"></label><div class="row row-select tap tap-row" data-testid="ero-feed-end"><span class="row-main"><span class="row-title">When a Reel Ends</span></span><span class="row-value" data-feed-end-label>Next Video</span>${icon('chevron.up.chevron.down', 13, 'row-chevron')}<select class="row-select-native" data-feed-end aria-label="When a reel ends"><option value="loop">Loop</option><option value="next">Next Video</option><option value="shuffle">Shuffle</option></select></div><div class="row row-select tap tap-row" data-testid="ero-reels-fit"><span class="row-main"><span class="row-title">Reels</span><span class="row-subtitle">Pinch a reel to switch for now</span></span><span class="row-value" data-reels-fit-label>Fit Whole Video</span>${icon('chevron.up.chevron.down', 13, 'row-chevron')}<select class="row-select-native" data-reels-fit aria-label="Reels: fit whole video or fill screen"><option value="fit">Fit Whole Video</option><option value="fill">Fill Screen</option></select></div><div class="row row-select tap tap-row" data-testid="ero-search-order"><span class="row-main"><span class="row-title">Show First</span></span><span class="row-value" data-search-order-label>Most Popular</span>${icon('chevron.up.chevron.down', 13, 'row-chevron')}<select class="row-select-native" data-search-order aria-label="Order of lists and search results"><option value="popular">Most Popular</option><option value="match">Site Order</option></select></div><div class="row row-select tap tap-row" data-testid="ero-enhance"><span class="row-main"><span class="row-title">Enhance Downloads To</span><span class="row-subtitle">Downloaded videos are upscaled on this phone</span></span><span class="row-value" data-enhance-label>1440p</span>${icon('chevron.up.chevron.down', 13, 'row-chevron')}<select class="row-select-native" data-enhance aria-label="Enhance downloaded videos to"><option value="1440p">1440p</option><option value="4k">4K (for TV, slower)</option><option value="off">Off (keep original)</option></select></div><div class="row row-select tap tap-row" data-testid="ero-smooth" data-smooth-row hidden><span class="row-main"><span class="row-title">Smoothness</span><span class="row-subtitle">Enhanced videos play this smooth</span></span><span class="row-value" data-smooth-label>60 fps</span>${icon('chevron.up.chevron.down', 13, 'row-chevron')}<select class="row-select-native" data-smooth aria-label="Smoothness of enhanced videos"><option value="60">60 fps</option><option value="120">120 fps (slower, hotter)</option></select></div><button type="button" class="row tap tap-row" data-ero-hidden data-testid="ero-hidden"><span class="row-main"><span class="row-title">Hidden</span></span><span class="row-value" data-hidden-count></span>${icon('chevron.right', 13, 'row-chevron')}</button><button type="button" class="row tap tap-row" data-ero-vdiag data-testid="ero-vdiag"><span class="row-main"><span class="row-title">Video Problems</span></span>${icon('chevron.right', 13, 'row-chevron')}</button></div></section></div></div></section>`;
  const bar = el.querySelector('.navbar') as HTMLElement;
  const scroller = el.querySelector('.screen-scroll') as HTMLElement;
  scroller.addEventListener('scroll', () => bar.classList.toggle('is-collapsed', scroller.scrollTop > 1), { passive: true });
  el.querySelector('[data-ero-search]')?.addEventListener('click', () => openGallerySearch());
  // Back to top (button + a tap on the title) once the list has scrolled 1.5 screens.
  wireBackToTop(scroller, el.querySelector('[data-ero-top]') as HTMLElement, el.querySelector<HTMLElement>('.navbar-title'));
  const hideAi = el.querySelector('[data-hide-ai]') as HTMLInputElement;
  const upscale = el.querySelector('[data-upscale]') as HTMLInputElement;
  hideAi.checked = true;
  upscale.checked = true;
  const feedEnd = el.querySelector('[data-feed-end]') as HTMLSelectElement;
  const feedEndLabel = el.querySelector('[data-feed-end-label]') as HTMLElement;
  const hiddenCount = el.querySelector('[data-hidden-count]') as HTMLElement;
  const searchOrder = el.querySelector('[data-search-order]') as HTMLSelectElement;
  const searchOrderLabel = el.querySelector('[data-search-order-label]') as HTMLElement;
  const orderName = (v: string): string => (v === 'match' ? 'Site Order' : 'Most Popular');
  searchOrder.addEventListener('change', () => {
    searchOrderLabel.textContent = orderName(searchOrder.value);
    setListOrder(searchOrder.value === 'match' ? 'match' : 'popular');
    void callCore('media.setPrefs', { searchOrder: searchOrder.value }).catch(() => undefined);
  });
  const enhance = el.querySelector('[data-enhance]') as HTMLSelectElement;
  const enhanceLabel = el.querySelector('[data-enhance-label]') as HTMLElement;
  const smooth = el.querySelector('[data-smooth]') as HTMLSelectElement;
  const smoothLabel = el.querySelector('[data-smooth-label]') as HTMLElement;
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
  const reelsFit = el.querySelector('[data-reels-fit]') as HTMLSelectElement;
  const reelsFitLabel = el.querySelector('[data-reels-fit-label]') as HTMLElement;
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

/** Called on every v1 DOM change (cheap when everything is in place). */
export function addEroTab(): void {
  const bar = document.querySelector<HTMLElement>('.tabbar');
  const root = bar?.parentElement;
  if (!bar || !root?.classList.contains('tabs-root')) return;
  ensureStyle();
  ensureSymbols();
  pane ??= buildPane();
  if (pane.parentElement !== root) root.insertBefore(pane, bar);
  let btn = bar.querySelector<HTMLElement>('[data-testid="tab-ero"]');
  const browse = bar.querySelector<HTMLElement>('[data-testid="tab-browse"]');
  if (!btn) {
    const b = document.createElement('button');
    b.type = 'button';
    btn = b;
    btn.setAttribute('role', 'tab');
    btn.className = 'tabbar-item tap';
    btn.dataset.testid = 'tab-ero';
    btn.innerHTML = `<span class="tabbar-icon">${icon(TAB_ICON, 26)}</span><span class="tabbar-label">ERO</span>`;
    btn.addEventListener('click', () => {
      if (isOn()) (pane?.querySelector('.screen-scroll') as HTMLElement | null)?.scrollTo({ top: 0, behavior: 'smooth' });
      else setOn(true);
    });
  }
  if (browse && browse.nextElementSibling !== btn) browse.after(btn);
  if (!bar.dataset.eroWired) {
    bar.dataset.eroWired = '1';
    bar.addEventListener(
      'click',
      (ev) => {
        const item = (ev.target as Element).closest<HTMLElement>('.tabbar-item');
        if (!item || item.dataset.testid === 'tab-ero' || !isOn()) return;
        const wasActive = item.classList.contains('is-active');
        setOn(false);
        if (wasActive) ev.stopPropagation();
      },
      true,
    );
    let saved: boolean;
    try {
      saved = localStorage.getItem(ON_KEY) === '1';
    } catch {
      saved = false;
    }
    if (saved) setOn(true);
  }
  btn.setAttribute('aria-selected', String(isOn()));
  if (isOn()) {
    const list = pane.querySelector<HTMLElement>('[data-ero-list]');
    if (list) renderGalleries(list);
  }
}
