/** The ero-lists script's loader (main bundle side of www/ui-ero-lists.js): See All lists and Home Feed settings. */
import { lazyScript } from '../shell/lazy-script.tsx';
import type { EroListsUi } from './entry.ts';

export const eroListsScript = lazyScript<EroListsUi>('ui-ero-lists.js', '__tnEroListsUi', 'Couldn’t open this list.');
