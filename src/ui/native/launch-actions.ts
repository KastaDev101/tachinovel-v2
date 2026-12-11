/**
 * Launch actions from native (DeveloperOptions.swift / LaunchActions, kept until the page listens):
 *   - the app icon's long-press menu: "Voice Speed Test" opens the Voice Speed Test, once the library shows on a cold
 *     start (offered while Developer options are on);
 *   - a tapped update notification (BackgroundRefresh.swift / UpdateNotices): "updates.novels" | "updates.manga" |
 *     "updates.anime" opens that section's Library with its New Chapters filter on (no Updates tabs since 2026-12-10;
 *     Anime's new episodes are the row at the top of its Library).
 */
import { popToRoot, stack } from '@v1/ui/state/nav.ts';
import { requestNewFilter } from '../shell/new-chapters.ts';
import { openSection } from '../shell/sections.ts';
import { whenLibraryVisible } from './boot-timing.ts';
import { TachiNative } from './prelude.ts';
import { openVoiceSpeedTest } from './voice-speed.ts';

/** The first screen is in the page (any section), or the timeout passed. */
function whenShellReady(timeoutMs: number): Promise<void> {
  const ready = (): boolean => !!document.querySelector('[data-testid^="screen-"]');
  if (ready()) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = (): void => {
      mo.disconnect();
      clearTimeout(timer);
      resolve();
    };
    const mo = new MutationObserver(() => {
      if (ready()) finish();
    });
    mo.observe(document.documentElement, { childList: true, subtree: true });
    const timer = setTimeout(finish, timeoutMs);
  });
}

const SECTION_OF = { 'updates.novels': ['novels', 'novels'], 'updates.manga': ['manhwa', 'manga'], 'updates.anime': ['anime', 'anime'] } as const;

/** A tapped update notification: the section's Library on screen (whatever was pushed over it), New Chapters on. */
export function openUpdatesFor(action: string): boolean {
  if (!(action in SECTION_OF)) return false;
  const [section, filter] = SECTION_OF[action as keyof typeof SECTION_OF];
  if (stack.peek().length > 1) popToRoot();
  openSection(section, 'library');
  requestNewFilter(filter);
  return true;
}

export function installLaunchActions(): void {
  void TachiNative.addListener('launchAction', (e) => {
    const action = e.action ?? '';
    if (action.startsWith('updates.')) {
      const cold = performance.now() < 5000;
      void (cold ? whenShellReady(8000) : Promise.resolve()).then(() => openUpdatesFor(action));
      return;
    }
    if (e.action !== 'voiceSpeedTest') return;
    // A cold start waits for the library to paint; a running app (any tab) opens it at once.
    const ready = performance.now() > 5000 ? Promise.resolve(null) : whenLibraryVisible(20_000);
    void ready.then(() => {
      // Already open (a second tap on the quick action): leave it.
      if (!document.querySelector('[data-testid="voice-speed"]:not([inert])')) openVoiceSpeedTest();
    });
  }).catch(() => undefined);
}
