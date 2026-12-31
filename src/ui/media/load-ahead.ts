/**
 * ERO's pictures start loading before they scroll in (docs/perf/2026-12-31/loading.md). WebKit's own lazy loading
 * (loading="lazy") starts a tile's cover about a screen before it scrolls in: a fast flick down a gallery (3000 pt/s)
 * outruns that and the site's 200-600 ms per picture, so half the tiles came in blank. An IntersectionObserver on the
 * window is worse inside a scrolling panel: the panel clips its margin away (the core's relayed pictures started only
 * once on screen). Here every gallery tile's picture (and img[data-fade], the gallery's image helper) is watched by one
 * IntersectionObserver per scrolling panel, rooted on that panel: within half a screen above and a few screens below
 * the panel's view (BELOW: 3 on Wi-Fi, 1.5 on cellular; in Low Data / Low Power Mode the browser's own lazy loading),
 * once the panel has been scrolled, it switches to loading="eager" (or runs the caller's start, for pictures that wait
 * for the core's relay). Pictures in a sideways row still wait until the row brings them into its view (the row clips
 * them), as before.
 */
import { prefetchLevel } from '../net-policy.ts';

/** How far below the view (% of it) a picture starts: Wi-Fi 3 screens (about 0.7 s of a hard flick), cellular 1.5. */
const BELOW = { full: 300, light: 150, none: 50 } as const;
const SEL = '.tn-m-tile img[loading="lazy"], .tn-eh-tile img[loading="lazy"], img[data-fade][loading="lazy"]';

interface Watch {
  io: IntersectionObserver;
  fns: WeakMap<Element, () => void>;
  /** The panel was scrolled: pictures below its view start too (before, only those in view, as before). */
  moved: boolean;
  /** Pictures within the look-ahead but out of view, waiting for the panel's first scroll. */
  held: Set<Element>;
  /** Lazy pictures to watch once the panel is first scrolled (until then the browser's own lazy loading). */
  later: Set<HTMLImageElement>;
}
const byScroller = new WeakMap<Element, Watch>();
let fallback: Watch | null = null;

/**
 * The nearest panel that scrolls up and down: a gallery page's .body (src/ui/native/panel.ts), a tab's .screen-scroll
 * (ERO Home), or null. Known by its class, never by its computed style (that would recalculate styles mid-render).
 */
function scrollerOf(el: Element): Element | null {
  return el.parentElement?.closest('.tn-v .body, .screen-scroll') ?? null;
}

/**
 * One observer per panel. Until the panel is first scrolled nothing changes for a lazy picture (the browser loads what
 * is on screen, as before) and a relayed one starts only in view: a screen just opened gets every connection for what
 * it shows, never a queue of pictures below it (measured: 3 screens loaded eagerly at once delayed ERO Home's first
 * pictures by ~80 ms; watching them from the start, by ~20 ms).
 */
function observer(root: Element | null): Watch {
  const had = root ? byScroller.get(root) : fallback;
  if (had) return had;
  const fns = new WeakMap<Element, () => void>();
  const run = (el: Element): void => {
    const fn = fns.get(el);
    fns.delete(el);
    fn?.();
  };
  const w: Watch = {
    fns,
    moved: !root,
    held: new Set(),
    later: new Set(),
    io: new IntersectionObserver(
      (entries) => {
        const view = root && !w.moved ? root.getBoundingClientRect() : null;
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          w.io.unobserve(e.target);
          const r = e.boundingClientRect;
          if (view && (r.bottom <= view.top || r.top >= view.bottom)) w.held.add(e.target);
          else run(e.target);
        }
      },
      // Without a panel (the window scrolls): the old window margin.
      root ? { root, rootMargin: `50% 0px ${BELOW[prefetchLevel()]}% 0px` } : { rootMargin: '400px' },
    ),
  };
  if (root) {
    root.addEventListener(
      'scroll',
      () => {
        w.moved = true;
        for (const el of w.held) if (el.isConnected) run(el);
        w.held.clear();
        for (const im of w.later) if (im.isConnected) watchLazy(im, root);
        w.later.clear();
      },
      { passive: true, once: true },
    );
    byScroller.set(root, w);
  } else fallback = w;
  return w;
}

/** Runs `fn` once `el` comes within the look-ahead of its scrolling panel (or 400 px of the screen without one). */
export function whenNear(el: Element, fn: () => void, scroller: Element | null = scrollerOf(el)): void {
  const o = observer(scroller);
  o.fns.set(el, fn);
  o.io.observe(el);
}

/** Lazy ERO pictures under `root` (or `root` itself) load ahead of their panel's view. */
export function loadAhead(root: Element): void {
  if (prefetchLevel() === 'none') return;
  const imgs = root.matches(SEL) ? [root] : [...root.querySelectorAll(SEL)];
  if (!imgs.length) return;
  // One panel per added subtree (a page of tiles shares its grid's panel).
  const sc = scrollerOf(imgs[0] as Element);
  if (!sc) return;
  const w = observer(sc);
  // A screen redrawn many times before its first scroll: the pictures it dropped aren't kept.
  if (w.later.size > 300) for (const x of w.later) if (!x.isConnected) w.later.delete(x);
  for (const im of imgs) {
    if (!(im instanceof HTMLImageElement)) continue;
    if (w.moved) watchLazy(im, sc);
    else w.later.add(im);
  }
}

function watchLazy(im: HTMLImageElement, sc: Element): void {
  whenNear(
    im,
    () => {
      if (im.loading === 'lazy') im.loading = 'eager';
    },
    sc,
  );
}

let installed = false;
/**
 * Once: every ERO picture added to the page from now on loads ahead. Only the nodes added are looked at, after the
 * frame they were drawn in has painted (never before a paint: the pictures on screen are already on their way).
 */
export function installLoadAhead(): void {
  if (installed || typeof MutationObserver === 'undefined' || typeof IntersectionObserver === 'undefined') return;
  installed = true;
  let added: Element[] = [];
  let raf = 0;
  const flush = (): void => {
    raf = 0;
    const batch = added;
    added = [];
    for (const n of batch) if (n.isConnected) loadAhead(n);
  };
  new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) if (n instanceof HTMLImageElement || (n instanceof Element && n.firstElementChild !== null)) added.push(n);
    if (added.length && !raf) raf = requestAnimationFrame(() => setTimeout(flush, 0));
  }).observe(document.documentElement, { childList: true, subtree: true });
}
