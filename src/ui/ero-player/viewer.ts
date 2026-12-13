/**
 * The ERO photo viewer (moved out of media-ui.ts into ui-ero-player.js on 2026-12-12 so index.html keeps its budget;
 * a post page with photos loads this script as it opens, so the first tap on a photo doesn't wait): one full-width
 * column at full quality, scroll for the next photo; far photos unloaded again; double tap = 2x zoom at the point.
 */
import type { MediaPhoto } from '../../core/media/contract.ts';
import { esc, icon } from '../native/panel.ts';
import { trackStill, whenStill } from '../scroll-still.ts';
import { setImage } from '../media/media-ui.ts';

const CSS = `.tn-m-viewer{position:fixed;inset:0;z-index:120;background:#000;color:#fff;opacity:0;transition:opacity .2s}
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
.tn-m-vbar .n{font-size:15px;font-variant-numeric:tabular-nums}`;

function ensureViewerStyle(): void {
  if (document.getElementById('tn-m-viewer-css')) return;
  const st = document.createElement('style');
  st.id = 'tn-m-viewer-css';
  st.textContent = CSS;
  document.head.append(st);
}

export function openViewer(photos: MediaPhoto[], start: number, relay?: string): void {
  ensureViewerStyle();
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
  trackStill(list);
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
        // Height known only now: keep the photo on screen where it is when one above it grows. Above the screen it
        // waits until the list is still (scroll-still.ts: the scrollTop write would stop a fling).
        whenStill(list, box, () => {
          if (!root.isConnected || box.style.aspectRatio) return;
          const before = box.offsetHeight;
          box.style.minHeight = '';
          box.style.aspectRatio = `${im.naturalWidth}/${im.naturalHeight}`;
          if (box.offsetTop + before <= list.scrollTop) list.scrollTop += box.offsetHeight - before;
        });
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
