/**
 * App signing (personal flavor; core src/core/signing.ts): a free AltStore signing lasts 7 days, then the app won't open.
 * - A small banner above the bar from 2 days left ("TachiNovel needs a refresh in AltStore within 2 days", Open AltStore,
 *   ×), stronger under 12 hours or past the date. × hides it for the rest of the day (a stronger level shows again).
 *   Never without a date, never over a reader; asked at launch and on every return to the app.
 * - Settings › About › App Signing (the row comes from tools/v1-signing.ts): "Expires Jan 6, 2:14 AM · renews
 *   automatically" (the last part when the home server renews it on its own).
 */
import { signal } from '@preact/signals';
import { stack } from '@v1/ui/state/nav.ts';
import { signingLevel, type SigningInfo, type SigningLevel } from '../../core/signing.ts';
import { callCore } from '../capacitor-client.ts';
import { aboutLabel, bannerText, DISMISS_KEY, dismissMark, isDismissed } from './signing-text.ts';

declare global {
  /** Read by v1's About screen, patched at build time (tools/v1-signing.ts). */
  var __TN_SIGNING__: { label: ReturnType<typeof signal<string>> } | undefined;
}

const ID = 'tn-signing-banner';
const READERS = new Set(['reader', 'mangaReader']);

function stored(): string | null {
  try {
    return localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, style: Partial<CSSStyleDeclaration>, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e.style, style);
  if (text !== undefined) e.textContent = text;
  return e;
}

function show(level: SigningLevel, info: SigningInfo, now: number): void {
  document.getElementById(ID)?.remove();
  if (level === 'none' || info.expiresAt === null || isDismissed(stored(), level, now)) return;
  const strong = level !== 'soon';
  const bar = el('div', {
    position: 'fixed',
    left: '12px',
    right: '12px',
    bottom: `calc(env(safe-area-inset-bottom, 0px) + ${document.getElementById('tn-ota-banner') ? 148 : 84}px)`,
    zIndex: '8999',
    display: READERS.has(stack.peek().at(-1)?.route.name ?? '') ? 'none' : 'flex',
    alignItems: 'center',
    gap: '10px',
    padding: '10px 10px 10px 14px',
    borderRadius: '14px',
    background: strong ? 'rgba(178, 34, 42, 0.96)' : 'rgba(28, 28, 32, 0.94)',
    color: '#fff',
    font: `${strong ? 600 : 500} 14px -apple-system, system-ui, sans-serif`,
    boxShadow: '0 6px 24px rgba(0, 0, 0, 0.35)',
  });
  bar.style.setProperty('-webkit-backdrop-filter', 'blur(12px)'); // iOS 17 knows only the prefixed name
  bar.id = ID;
  bar.setAttribute('role', strong ? 'alert' : 'status');
  bar.dataset.testid = 'signing-banner';
  bar.dataset.level = level;
  bar.append(el('span', { flex: '1' }, bannerText(level, info.expiresAt, now)));
  if (info.canOpenAltStore) {
    const open = el('button', { border: '0', borderRadius: '10px', padding: '8px 12px', background: strong ? '#fff' : '#a8b4ff', color: strong ? '#8a1219' : '#111', font: 'inherit', whiteSpace: 'nowrap' }, 'Open AltStore');
    open.type = 'button';
    open.dataset.testid = 'signing-banner-open';
    open.addEventListener('click', () => void callCore('app.openAltStore').catch(() => undefined));
    bar.append(open);
  }
  const close = el('button', { border: '0', background: 'transparent', color: strong ? '#fff' : '#bbb', font: '400 22px -apple-system, system-ui', padding: '0 6px' }, '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Hide for today');
  close.dataset.testid = 'signing-banner-close';
  close.addEventListener('click', () => {
    try {
      localStorage.setItem(DISMISS_KEY, dismissMark(level, Date.now()));
    } catch {
      // private storage off: it just closes
    }
    bar.remove();
  });
  bar.append(close);
  document.body.append(bar);
}

export function installSigningUi(): void {
  const label = signal('');
  globalThis.__TN_SIGNING__ = { label };
  const refresh = (): void =>
    void callCore<SigningInfo>('app.signing')
      .then((info) => {
        const now = Date.now();
        label.value = aboutLabel(info, now);
        show(signingLevel(info, now), info, now);
      })
      .catch(() => undefined);
  refresh();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh();
  });
  // Out of the way while reading; back when the reader closes.
  stack.subscribe((s) => {
    const bar = document.getElementById(ID);
    if (bar) bar.style.display = READERS.has(s.at(-1)?.route.name ?? '') ? 'none' : 'flex';
  });
}
