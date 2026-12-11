/**
 * More › Developer and the screens behind it (Voice Models, Voice Test, voice packs, the scene and mood tests) as their
 * own script (www/ui-voice-lab.js, tools/ui-chunk.ts, both flavors), so index.html keeps headroom: lazy.ts loads it
 * when one of them opens, and when the page is idle a few seconds after launch, so they still open at once.
 * What it imports from the main bundle (the panel kit, Narration, voices-ui, the core client) comes through
 * shared-registry.ts.
 */
import { openDeveloperScreen } from '../native/developer-ui.ts';
import { openExpressiveLab } from '../native/expressive-lab-screen.ts';

export const voiceLabUi = { openDeveloperScreen, openExpressiveLab };
export type VoiceLabUi = typeof voiceLabUi;

(globalThis as { __tnVoiceLabUi?: VoiceLabUi }).__tnVoiceLabUi = voiceLabUi;
