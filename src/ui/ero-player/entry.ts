/**
 * The ERO player's low-res sharpener (src/ui/media/sharpen.ts, WebGL) as its own script (www/ui-ero-player.js,
 * tools/ui-chunk.ts) so index.html keeps its budget: it is only needed once a low-res video plays with Settings ›
 * ERO › Sharpen Low-Res Videos on. lazy.ts loads it.
 */
import { describeQuality, showQualityInfo } from '../media/quality-info.ts';
import { sharpenVideo } from '../media/sharpen.ts';
import { openViewer } from './viewer.ts';

// + the players' long-press quality line (quality-info.ts, 2026-12-12), loaded on the first long press.
// + the photo viewer (viewer.ts, 2026-12-12).
export const eroPlayerUi = { sharpenVideo, describeQuality, showQualityInfo, openViewer };
export type EroPlayerUi = typeof eroPlayerUi;

(globalThis as { __tnEroPlayerUi?: EroPlayerUi }).__tnEroPlayerUi = eroPlayerUi;
