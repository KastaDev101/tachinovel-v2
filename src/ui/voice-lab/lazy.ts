/**
 * The voice-lab script's loader (main bundle side of www/ui-voice-lab.js, tools/ui-chunk.ts): More › Developer and
 * Voice Models open through it. Loaded when the page is idle after launch (preloadVoiceLab), so a tap finds it ready;
 * if a tap comes first it opens as soon as the script has run, and says so if it can't load.
 */
import { toast } from '../native/panel.ts';
import type { VoiceLabUi } from './entry.ts';

export const VOICE_LAB_SCRIPT = 'ui-voice-lab.js';

// The same loader as shell/lazy-script.tsx, without its components: expressive-lab.ts (plain DOM, unit-tested on its
// own) imports this file.
const g = globalThis as { __tnVoiceLabUi?: VoiceLabUi; requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
let pending: Promise<VoiceLabUi> | null = null;
export const voiceLabScript = {
  loaded: (): VoiceLabUi | undefined => g.__tnVoiceLabUi,
  load(): Promise<VoiceLabUi> {
    if (g.__tnVoiceLabUi) return Promise.resolve(g.__tnVoiceLabUi);
    pending ??= new Promise<VoiceLabUi>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = VOICE_LAB_SCRIPT;
      s.async = true;
      const fail = (): void => {
        pending = null;
        s.remove();
        reject(Object.assign(new Error('Couldn’t open this screen.'), { code: 'UNKNOWN' }));
      };
      s.onload = () => (g.__tnVoiceLabUi ? resolve(g.__tnVoiceLabUi) : fail());
      s.onerror = fail;
      document.head.appendChild(s);
    });
    return pending;
  },
  prefetch(delayMs = 0): void {
    if (g.__tnVoiceLabUi) return;
    setTimeout(() => {
      const run = (): void => void voiceLabScript.load().catch(() => undefined);
      if (g.requestIdleCallback) g.requestIdleCallback(run, { timeout: 2000 });
      else run();
    }, delayMs);
  },
};

function withLab(run: (ui: VoiceLabUi) => void): void {
  const ui = voiceLabScript.loaded();
  if (ui) {
    run(ui);
    return;
  }
  voiceLabScript.load().then(run, () => toast('Couldn’t open this screen. Try again.'));
}

/** More › Developer. */
export function openDeveloperScreenLazy(): void {
  withLab((ui) => ui.openDeveloperScreen());
}

/** More › Developer › Voice Models (also opened by a voice pack's "Open in TachiNovel" result). */
export function openExpressiveLabLazy(opts: { message?: string; error?: boolean } = {}): void {
  withLab((ui) => ui.openExpressiveLab(opts));
}

/** Fetch it when the page is idle, so the first tap opens the screen at once. */
export function preloadVoiceLab(delayMs = 4000): void {
  voiceLabScript.prefetch(delayMs);
}
