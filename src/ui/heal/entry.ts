/**
 * Self-healing sources as their own script (www/ui-heal.js, tools/ui-chunk.ts HEAL_CHUNK, both flavors): the engine
 * and Settings › Fixed for You, so index.html keeps its budget. heal/state.ts loads it a few seconds after launch;
 * what it imports from the main bundle comes through shared-registry.ts.
 */
import { startHeal } from './run.ts';
import { HealNotesScreen } from './screen.tsx';

export const healUi = { start: startHeal, HealNotesScreen };
export type HealUi = typeof healUi;

(globalThis as { __tnHealUi?: HealUi }).__tnHealUi = healUi;
