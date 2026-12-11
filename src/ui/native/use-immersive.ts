/**
 * Full screen (status bar hidden, home indicator auto-hiding) from a reader or player: the one control is
 * src/ui/native/immersive.ts, reached through `globalThis.__TN_IMMERSIVE__` so a lazy chunk (ui-manga.js, ui-anime.js,
 * the ERO pages) never carries its own copy of it. No imports beyond preact's hooks: cheap to include anywhere.
 */
import { useEffect } from 'preact/hooks';

/** Full screen on or off now (DOM-built screens; a no-op before the prelude installed the control). */
export function immersive(on: boolean): void {
  globalThis.__TN_IMMERSIVE__?.(on);
}

/** While mounted: full screen whenever `on`; always back to normal on unmount (back, swipe back, a replaced screen). */
export function useImmersive(on: boolean): void {
  useEffect(() => immersive(on), [on]);
  useEffect(() => () => immersive(false), []);
}
