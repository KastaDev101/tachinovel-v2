/**
 * Full-screen reading: while a reader's bars are hidden, the iOS status bar hides (fades) and the home indicator
 * auto-hides; when the bars show (or the reader closes), both come back. The pages themselves already draw edge to
 * edge (viewport-fit=cover, contentInset 'never', the readers' CSS), so this is only the system chrome.
 *  - Status bar: Capacitor's StatusBar plugin (in every build; CAPBridgeViewController answers prefersStatusBarHidden).
 *  - Home indicator: TachiNative.setImmersive (MainViewController.prefersHomeIndicatorAutoHidden). Builds before it
 *    reject the call (UNIMPLEMENTED), which is ignored: only the status bar hides there.
 * This is the ONE status-bar control. Callers go through globalThis.__TN_IMMERSIVE__ (so a lazy chunk never needs
 * its own copy of this module), mostly via src/ui/native/use-immersive.ts:
 *  - the Manhwa reader (src/ui/manga/reader.tsx) and v1's novel reader (tools/v1-immersive.ts): while the bars hide;
 *  - the anime web player (src/ui/anime/web-player.tsx): while its controls hide;
 *  - the ERO full-screen player, photo viewer and Watch feed (src/ui/media/ero-immersive.ts).
 * The native players (AnimePlayerViewController, GalleryVideoController) are presented view controllers that answer
 * prefersStatusBarHidden / prefersHomeIndicatorAutoHidden themselves; when they close, MainViewController's state
 * (this control's) applies again.
 * Exits: the last call wins and every caller turns it off when it closes (unmount = back, swipe back, a replaced
 * screen). Back from the background the current state is sent again (iOS may have redrawn the bars). At boot it is
 * turned off once, so a page reload (Live Reload, a WebContent crash and its recovery) never leaves the status bar
 * hidden over the library.
 */
import { Animation, StatusBar } from '@capacitor/status-bar';

interface ImmersiveNative {
  setImmersive(opts: { on: boolean }): Promise<void>;
}

let native: ImmersiveNative | null = null;
let current: boolean | null = null;

/** Full screen on or off (no native call when nothing changes). */
export function setImmersive(on: boolean): void {
  if (on === current) return;
  current = on;
  void (on ? StatusBar.hide({ animation: Animation.Fade }) : StatusBar.show({ animation: Animation.Fade })).catch(() => undefined);
  void native?.setImmersive({ on }).catch(() => undefined);
}

declare global {
  /** Read by the patched v1 novel reader (tools/v1-immersive.ts). */
  var __TN_IMMERSIVE__: ((on: boolean) => void) | undefined;
}

export function installImmersive(plugin: ImmersiveNative): void {
  native = plugin;
  globalThis.__TN_IMMERSIVE__ = setImmersive;
  // A reload may have happened while a reader had them hidden.
  current = null;
  setImmersive(false);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || current === null) return;
    const on = current;
    current = null;
    setImmersive(on);
  });
}
