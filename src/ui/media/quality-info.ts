/**
 * The players' long-press info line (owner 2026-12-12: "sometimes this 1440p doesn't actually feel like 1440p"):
 * "Playing 2560×1440 · top of 4 versions · 9.6 Mb/s · H.264 · 0.087 bits/pixel". Lives in the lazy ERO player script
 * (www/ui-ero-player.js, tools/ui-chunk.ts) so index.html keeps its budget: play-quality.ts (main bundle) collects the
 * facts and loads this on the first long press. No buttons, nothing to share.
 */
import { codecName, detailCheck } from '../../core/media/detail.ts';
import { qualityLabel } from './media-filters.ts';

/** What the page's player knows (play-quality.ts QualityWatch.state()). */
export interface QualityState {
  /** The decoded picture (0 while unknown). */
  w: number;
  h: number;
  /** How the player got its source. */
  kind: 'top' | 'auto' | 'one' | 'sep' | 'unread' | 'file' | 'saved';
  /** The stream's versions, biggest first (width × height), when it has several. */
  sizes: [number, number][];
  /** The top version (size, its declared bitrate, fps, codecs). */
  top?: { width?: number; height?: number; bitrate?: number; fps?: number; codecs?: string };
  /** Why the player's own pick plays ('auto' only): the fallback reason, else 'mode' / 'net' / 'own'. */
  why?: string;
  /** The size the site claimed, and the core's "detail carried" side when the bitrate is too low. */
  claimed?: number;
  soft?: number;
}

const p = (n: number | undefined): string => (n ? (qualityLabel(n) ?? `${n}p`) : '?');

export function describeQuality(s: QualityState): string {
  const parts = [s.w > 0 && s.h > 0 ? `Playing ${s.w}×${s.h}` : 'Not playing yet'];
  const t = s.top;
  if (s.kind === 'top' && t) {
    parts.push(`top of ${s.sizes.length} versions`);
    if (t.bitrate) parts.push(`${(t.bitrate / 1e6).toFixed(1)} Mb/s`);
    const c = codecName(t.codecs);
    if (c) parts.push(c);
  } else if (s.kind === 'auto' && t) {
    const k = s.sizes.findIndex(([a, b]) => (a === s.w && b === s.h) || (a === s.h && b === s.w));
    parts.push(`automatic${k >= 0 ? `: version ${k + 1} of ${s.sizes.length}` : ''} (top ${t.width ?? '?'}×${t.height ?? '?'})`);
    parts.push(s.why === 'mode' ? 'Video Quality is Automatic' : s.why === 'net' ? 'cellular / Low Data Mode' : s.why === 'own' || !s.why ? 'player’s own pick' : `fell back: ${s.why}`);
  } else {
    const kinds: Record<string, string> = { one: 'one version', sep: 'top version has separate sound: player’s own pick', unread: 'versions not read: player’s own pick', file: 'single file (MP4)', saved: 'saved file' };
    parts.push(kinds[s.kind] ?? '');
  }
  const side = s.w > 0 && s.h > 0 ? Math.min(s.w, s.h) : undefined;
  if (s.claimed && side && Math.abs(s.claimed - side) > side * 0.05) parts.push(`site said ${p(s.claimed)}`);
  if (s.soft !== undefined) parts.push(`bitrate carries only ~${p(s.soft)} of detail`);
  else if (s.kind === 'top' && t?.bitrate && s.w > 0 && s.h > 0) {
    const chk = detailCheck({ width: s.w, height: s.h, bitrate: t.bitrate, ...(t.fps ? { fps: t.fps } : {}), ...(t.codecs ? { codecs: t.codecs } : {}) });
    if (chk) parts.push(`${chk.bpp.toFixed(3)} bits/pixel${chk.low ? ` (~${chk.detailSide}p of detail)` : ''}`);
  }
  return parts.filter(Boolean).join(' · ');
}

let styled = false;
const hides = new WeakMap<HTMLElement, number>();

/** Shows `text` over `box` for 6 s (a status line, no buttons). */
export function showQualityInfo(box: HTMLElement, text: string): void {
  if (!styled) {
    styled = true;
    const st = document.createElement('style');
    st.textContent =
      '.tn-m-qinfo{position:absolute;left:12px;right:12px;top:calc(env(safe-area-inset-top,0px) + 56px);z-index:30;padding:10px 12px;border-radius:12px;background:rgba(0,0,0,.72);color:#fff;font:500 13px/1.35 -apple-system,system-ui,sans-serif;-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);pointer-events:none;opacity:0;transition:opacity .18s}.tn-m-qinfo.is-on{opacity:1}';
    document.head.append(st);
  }
  let el = box.querySelector<HTMLElement>(':scope > .tn-m-qinfo');
  if (!el) {
    el = document.createElement('div');
    el.className = 'tn-m-qinfo';
    el.setAttribute('role', 'status');
    el.setAttribute('data-qinfo', '');
    box.append(el);
  }
  el.textContent = text;
  const shown = el;
  requestAnimationFrame(() => shown.classList.add('is-on'));
  clearTimeout(hides.get(shown));
  hides.set(
    shown,
    window.setTimeout(() => shown.classList.remove('is-on'), 6000),
  );
}
