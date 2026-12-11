/**
 * Build-time patches (both flavors): Web Novels' Add to Library works like Manhwa's and Anime's (owner's categories
 * rule; consistency across sections, 2026-12-11). A tap on "Add to Library" asks which categories, with the last ones
 * used already checked; a long-press adds straight to them. v1 had it the other way round (a tap added to the last
 * used categories with a "Change" toast, a long-press asked). Settings › Web Novels › Library › "Add new novels to"
 * still offers Last used / Ask every time / a category; "Ask every time" is the new default (core default + UI default;
 * installs that still had v1's default are switched once by src/ui/shell/novel-add-to.ts). In the one-tap modes a
 * long-press still asks. Each patch must match exactly once (tools/v1.ts).
 */
import type { Patch } from './v1.ts';

const lit = (s: string): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const rep = (s: string): string => s.replaceAll('$', '$$$$');

const QUICK_ADD = `export async function quickAddToLibrary(novel: NovelSummary | NovelDetails, opts: { pick?: boolean } = {}): Promise<boolean> {
  const key = keyOf(novel);
  if (libraryKeys.peek().has(key)) return true;
  const target = quickAddTarget();`;
const LONG_PRESS = 'else void quickAddToLibrary(novelRef.current, { pick: true });';
const ASK_FOOTER = "'Adding a novel opens the category picker, with your last choice already checked.'";

/** UI bundle. */
export function addToPatches(): Patch[] {
  return [
    {
      file: 'ui/state/actions.ts',
      find: lit(QUICK_ADD),
      replace: rep(`export async function quickAddToLibrary(novel: NovelSummary | NovelDetails, opts: { pick?: boolean; quick?: boolean } = {}): Promise<boolean> {
  const key = keyOf(novel);
  if (libraryKeys.peek().has(key)) return true;
  // quick: straight into the last used categories (a long-press when a tap asks).
  const target = opts.quick ? (categories.peek().length === 0 ? [] : knownIds(settings.peek().library.lastAddCategoryIds)) : quickAddTarget();`),
      why: 'Add to Library: a quick add into the last used categories',
    },
    {
      file: 'ui/screens/novel.tsx',
      find: lit(LONG_PRESS),
      replace: rep("else void quickAddToLibrary(novelRef.current, settings.peek().library.addTo === 'ask' ? { quick: true } : { pick: true });"),
      why: 'Novel page: a long-press on Add to Library adds straight to the last used categories when a tap asks',
    },
    {
      file: 'ui/screens/settings.tsx',
      find: lit(ASK_FOOTER),
      replace: rep("'Adding a novel opens the category picker, with your last choice already checked. A long-press on “Add to Library” adds straight to it.'"),
      why: 'Settings: say what the long-press does',
    },
    {
      file: 'ui/state/defaults.ts',
      find: lit("    addTo: 'last',"),
      replace: rep("    addTo: 'ask',"),
      why: 'Add to Library asks by default (UI default)',
    },
  ];
}

/** Core bundle. */
export function addToCorePatches(): Patch[] {
  return [
    {
      file: 'script/services/settings.ts',
      find: lit("      addTo: 'last',"),
      replace: rep("      addTo: 'ask',"),
      why: 'Add to Library asks by default (core default)',
    },
  ];
}
