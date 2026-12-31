/** Settings › Fixed for You's loader (main bundle side of www/ui-heal.js): a spinner until it has run, Try Again if not. */
import type { VNode } from 'preact';
import { lazyScreens } from '../shell/lazy-script.tsx';
import type { HealUi } from './entry.ts';
import { healScript } from './state.ts';

// The script's screens (it also exports the engine's start, which isn't one).
const Lazy = lazyScreens<Pick<HealUi, 'HealNotesScreen'>>(healScript, { testId: 'heal-loading', message: 'Fixed for You didn’t load.' });

export const HealNotesLazy = (): VNode => <Lazy name="HealNotesScreen" props={{}} />;
