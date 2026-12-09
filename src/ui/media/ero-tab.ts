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
import { openGallerySearch, renderGalleries, videoCaps } from './media-ui.ts';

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
.${ON_CLASS} .tn-ero-pane{visibility:visible;content-visibility:visible}
.${ON_CLASS} .tabbar-item.is-active:not([data-testid="tab-ero"]){color:var(--label)}
.${ON_CLASS} .tabbar-item.is-active:not([data-testid="tab-ero"])::before{opacity:0;transform:scale(.86)}
.${ON_CLASS} [data-testid="tab-ero"]{color:var(--tint)}
.${ON_CLASS} [data-testid="tab-ero"]::before{opacity:1;transform:none}
`;
}

/** SF Symbols v1's fixed list doesn't have (the tab's flame and the gallery screens' icons): asked for once. */
const SYMBOLS = [TAB_ICON, 'play.fill', 'photo.on.rectangle', 'magnifyingglass', 'tag', 'plus', 'xmark', 'info.circle', 'arrow.clockwise', 'ellipsis.circle', 'line.3.horizontal.decrease', 'exclamationmark.triangle', 'speaker.wave.2.fill', 'speaker.slash.fill', 'person.2', 'play.rectangle.fill', 'square.grid.2x2.fill', 'arrow.up.left.and.arrow.down.right', 'checkmark', 'checkmark.circle.fill', 'chevron.right', 'heart', 'heart.fill', 'bookmark', 'bookmark.fill'];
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

function buildPane(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'tab-pane tn-ero-pane';
  el.dataset.tab = 'ero';
  el.inert = true;
  el.innerHTML = `<section class="screen is-root" data-testid="screen-ero"><header class="navbar is-large"><div class="navbar-bg"></div><div class="navbar-row"><div class="navbar-side navbar-left"></div><div class="navbar-title ellipsis" role="heading" aria-level="2">ERO</div><div class="navbar-side navbar-right"><button type="button" class="bar-btn tap tap-dim" data-ero-search aria-label="Search all galleries">${icon('magnifyingglass', 22)}</button></div></div></header><div class="scroll screen-scroll"><div class="scroll-content"><div class="src-list" data-ero-list></div><section class="group" style="margin:24px 16px 0"><h3 class="group-header">Settings</h3><div class="group-body"><label class="row row-switch" data-testid="ero-hide-ai"><span class="row-main"><span class="row-title">Hide AI-Made Posts</span><span class="row-subtitle">Posts tagged or titled as AI-generated</span></span><input type="checkbox" class="switch${SWITCH_OK ? ' is-native' : ''}" switch data-hide-ai aria-label="Hide AI-made posts"></label><label class="row row-switch" data-testid="ero-upscale" data-upscale-row hidden><span class="row-main"><span class="row-title">Sharpen Low-Res Videos</span><span class="row-subtitle">Upscales 720p and lower in full screen</span></span><input type="checkbox" class="switch${SWITCH_OK ? ' is-native' : ''}" switch data-upscale aria-label="Sharpen low-res videos"></label></div></section></div></div></section>`;
  const bar = el.querySelector('.navbar') as HTMLElement;
  const scroller = el.querySelector('.screen-scroll') as HTMLElement;
  scroller.addEventListener('scroll', () => bar.classList.toggle('is-collapsed', scroller.scrollTop > 1), { passive: true });
  el.querySelector('[data-ero-search]')?.addEventListener('click', () => openGallerySearch());
  const hideAi = el.querySelector('[data-hide-ai]') as HTMLInputElement;
  const upscale = el.querySelector('[data-upscale]') as HTMLInputElement;
  hideAi.checked = true;
  upscale.checked = true;
  void callCore<{ hideAi: boolean; upscale: boolean }>('media.prefs')
    .then((p) => {
      hideAi.checked = p.hideAi;
      upscale.checked = p.upscale;
    })
    .catch(() => undefined);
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
