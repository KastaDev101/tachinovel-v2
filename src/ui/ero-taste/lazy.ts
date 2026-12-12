/** The ero-taste script's loader (main bundle side of www/ui-ero-taste.js): For You, Your Taste, Liked. */
import { lazyScript } from '../shell/lazy-script.tsx';
import type { EroTasteUi } from './entry.ts';

export const eroTasteScript = lazyScript<EroTasteUi>('ui-ero-taste.js', '__tnEroTasteUi', 'Couldn’t load Your Taste.');
