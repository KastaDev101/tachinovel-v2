/**
 * Build-time patches for Top Rated and More Like This (src/ui/recs, src/core/meta; personal flavor). Each must match
 * exactly once (tools/v1.ts):
 *  - UI: v1's novel page draws `globalThis.__TN_RECS__.novel(…)` (the More Like This row, src/ui/recs/lazy.tsx) after
 *    the chapter list (the series page rule: nothing between the genres and the chapters; Anime's sits there too);
 *  - core: browse.search `{ quiet: true }` searches without marking the source used, so matching ranked titles to the
 *    owner's sources in the background never reorders his Sources list (like browse.list's quiet, v1-novel-browse.ts).
 */
import type { Patch } from './v1.ts';

const lit = (s: string): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const rep = (s: string): string => s.replaceAll('$', '$$$$');

const LIST_END = '      <div ref={listWrap}>{list}</div>\n      <div class="list-bottom-pad" />';

/** UI bundle (personal flavor). */
export function recsPatches(): Patch[] {
  return [
    {
      file: 'ui/screens/novel.tsx',
      find: lit(LIST_END),
      replace: rep(
        '      <div ref={listWrap}>{list}</div>\n      {data.data && globalThis.__TN_RECS__?.novel({ pluginId: props.pluginId, path: props.path, name: data.data.details.name, genres: data.data.details.genres ?? [] })}\n      <div class="list-bottom-pad" />',
      ),
      why: 'novel page: More Like This after the chapter list',
    },
  ];
}

/** Core bundle (both flavors: only the personal flavor's UI asks for quiet searches). */
export function recsCorePatches(): Patch[] {
  return [
    {
      file: 'script/services/handlers.ts',
      find: lit("          query: str(o, 'query', { max: 500 }),\n          page: num(o, 'page', { min: 1, int: true }),\n        });"),
      replace: rep("          query: str(o, 'query', { max: 500 }),\n          page: num(o, 'page', { min: 1, int: true }),\n          ...(o.quiet === true ? { quiet: true } : {}),\n        });"),
      why: 'browse.search: pass quiet through (Top Rated / More Like This matching)',
    },
    {
      file: 'script/services/browse.ts',
      find: lit('  async search(a: { pluginId: string; query: string; page: number }): Promise<BrowsePage> {\n    this.sources.requireEnabled(a.pluginId);\n    const adapter = await this.sources.adapter(a.pluginId);\n    this.sources.markUsed(a.pluginId);'),
      replace: rep(
        '  async search(a: { pluginId: string; query: string; page: number; quiet?: boolean }): Promise<BrowsePage> {\n    this.sources.requireEnabled(a.pluginId);\n    const adapter = await this.sources.adapter(a.pluginId);\n    if (!a.quiet) this.sources.markUsed(a.pluginId);',
      ),
      why: 'browse.search quiet: not "used" (Top Rated / More Like This matching)',
    },
  ];
}
