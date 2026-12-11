/**
 * ERO full screen (src/ui/native/immersive.ts: status bar hidden, home indicator auto-hiding), read from what is on
 * screen rather than from each of media-ui.ts's many toggles, so every way out (close, swipe back, a panel opened on
 * top, the node removed) brings the status bar back by itself:
 *  - the full-screen post player (.tn-m-player.is-full): hidden the whole time, controls up or not (owner, 2026-12-11:
 *    the home indicator stays faded while he grabs the timeline near the bottom edge);
 *  - the photo viewer (.tn-m-viewer.is-open): hidden while its bar is (chrome-off), like the readers;
 *  - the Watch feed (.tn-m-feedv as the top panel): hidden the whole time (a full-screen video wall; its own top row
 *    sits below the status bar area either way).
 * Only a change of this answer is sent, so it never overrides a reader's own call elsewhere in the app.
 */

const live = (el: Element | null | undefined): el is HTMLElement => !!el && el.isConnected && !(el as HTMLElement).closest('[inert]');

/** Whether the ERO screens want full screen now (pure DOM read; unit-tested). */
export function eroWantsImmersive(doc: Document): boolean {
  const player = doc.querySelector('.tn-m-player.is-full');
  if (live(player)) return true;
  const viewers = doc.querySelectorAll('.tn-m-viewer.is-open');
  const viewer = viewers[viewers.length - 1];
  if (live(viewer)) return viewer.classList.contains('chrome-off');
  const panels = [...doc.querySelectorAll<HTMLElement>('body > .tn-v.is-open')].filter((p) => live(p));
  return panels[panels.length - 1]?.classList.contains('tn-m-feedv') ?? false;
}

let watching = false;

/** Starts once (the ERO pages call it when they first draw). */
export function watchEroImmersive(doc: Document = document): void {
  if (watching) return;
  watching = true;
  let last = false;
  let queued = false;
  const check = (): void => {
    queued = false;
    const want = eroWantsImmersive(doc);
    if (want === last) return;
    last = want;
    // The one control (src/ui/native/immersive.ts), through its global: this chunk never carries a copy of it.
    globalThis.__TN_IMMERSIVE__?.(want);
  };
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(check);
  }).observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'inert'] });
}
