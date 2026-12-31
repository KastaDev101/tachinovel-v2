/**
 * Build-time core patch (both flavors) for self-healing sources (src/core/heal, src/ui/heal; owner 2026-12-31: "the app
 * should just always work"): v1's Web Novels update check (vendor/v1/src/script/services/novels.ts) only counted its
 * failures. A library novel its source answers "not found" for is now reported, one by one, through
 * NovelService.onSeriesGone, which the core (src/core/core.ts) turns into a gone-series signal for the UI to move.
 * Every patch must match exactly once (tools/v1.ts).
 */
import type { Patch } from './v1.ts';

const FILE = 'script/services/novels.ts';
const lit = (s: string): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const rep = (s: string): string => s.replaceAll('$', '$$$$');

export function healCorePatches(): Patch[] {
  const p = (find: string, replace: string, why: string): Patch => ({ file: FILE, find: lit(find), replace: rep(replace), why: `self-healing: ${why}` });
  return [
    p(
      'export class NovelService {\n',
      'export class NovelService {\n  /** v2 self-healing (src/core/core.ts): a library novel an update check found gone from its source. */\n  onSeriesGone?: (key: string, err: unknown) => void;\n',
      'the hook',
    ),
    p(
      "          this.ctx.platform.log('warn', `Update check failed for ${ks}: ${errorMessage(err)}`);\n",
      "          this.ctx.platform.log('warn', `Update check failed for ${ks}: ${errorMessage(err)}`);\n          if (errorCode(err) === 'NOT_FOUND') this.onSeriesGone?.(ks, err);\n",
      'update checks report a novel not found',
    ),
  ];
}
