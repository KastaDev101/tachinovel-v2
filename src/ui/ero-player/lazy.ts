/** The ero-player script's loader (main bundle side of www/ui-ero-player.js): the low-res video sharpener. */
import { lazyScript } from '../shell/lazy-script.tsx';
import type { EroPlayerUi } from './entry.ts';

export const eroPlayerScript = lazyScript<EroPlayerUi>('ui-ero-player.js', '__tnEroPlayerUi', 'Couldn’t load the video sharpener.');
