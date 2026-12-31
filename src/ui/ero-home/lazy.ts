/**
 * The ERO Home script's loader (main bundle side of www/ui-ero-home.js, tools/ui-chunk.ts). ero-section.ts shows a
 * spinner in the pane until it has run and an error with Try Again if it can't load.
 */
import { lazyScript } from '../shell/lazy-script.tsx';
import type { EroHomeUi } from './entry.ts';

export const ERO_HOME_SCRIPT = 'ui-ero-home.js';
export const eroHomeScript = lazyScript<EroHomeUi>(ERO_HOME_SCRIPT, '__tnEroHomeUi', 'Couldn’t load the Spicy Home.');
