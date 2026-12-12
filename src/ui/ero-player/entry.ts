/**
 * The ERO player's low-res sharpener (src/ui/media/sharpen.ts, WebGL) as its own script (www/ui-ero-player.js,
 * tools/ui-chunk.ts) so index.html keeps its budget: it is only needed once a low-res video plays with Settings ›
 * ERO › Sharpen Low-Res Videos on. lazy.ts loads it.
 */
import { sharpenVideo } from '../media/sharpen.ts';

export const eroPlayerUi = { sharpenVideo };
export type EroPlayerUi = typeof eroPlayerUi;

(globalThis as { __tnEroPlayerUi?: EroPlayerUi }).__tnEroPlayerUi = eroPlayerUi;
