/**
 * Build-time patch (both flavors) for Web Novels › Browse in the design of the other sections (2026-12-12,
 * src/ui/novels/browse.tsx): v2 draws the screen itself, but two pieces of v1's Browse stay v1's (not exported there):
 * the first-run "Get Started" card (what Extensions are + verified sources to install) and the Languages sheet. The
 * patch hands them to v2 through `globalThis.__TN_NOVEL_BROWSE__` (declared in src/ui/novels/browse-v1.ts).
 * Core: the Browse home fills its Popular and Latest rows from every source; those loads pass `quiet: true` so they
 * don't count as using the source (v1 marks a source "used" on every list, which would make every source "Used just
 * now" and scramble the last-used order the Sources row and list sort by). Each patch must match exactly once
 * (tools/v1.ts).
 */
import type { Patch } from './v1.ts';

const lit = (s: string): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const rep = (s: string): string => s.replaceAll('$', '$$$$');

const LANG_SHEET = 'function LanguageSheet(props: { open: boolean; onClose: () => void }) {';

export function novelBrowsePatches(): Patch[] {
  return [
    {
      file: 'ui/screens/browse.tsx',
      find: lit(LANG_SHEET),
      // Function declarations are hoisted, so both exist when this line runs (module evaluation).
      replace: rep(`globalThis.__TN_NOVEL_BROWSE__ = { GetStartedCard, LanguageSheet };\n${LANG_SHEET}`),
      why: 'Web Novels › Browse (v2): the Get Started card and the Languages sheet for the new screen',
    },
  ];
}

/** The core side: browse.list `{ quiet: true }` lists without marking the source used. */
export function novelBrowseCorePatches(): Patch[] {
  return [
    {
      file: 'script/services/handlers.ts',
      find: lit('if (filters) a.filters = filters;\n        return s.browse.list(a);'),
      replace: rep('if (filters) a.filters = filters;\n        if (o.quiet === true) (a as { quiet?: boolean }).quiet = true;\n        return s.browse.list(a);'),
      why: 'browse.list: pass quiet through (Web Novels › Browse home loads)',
    },
    {
      file: 'script/services/browse.ts',
      find: lit('    const adapter = await this.sources.adapter(a.pluginId);\n    this.sources.markUsed(a.pluginId);\n    const opts'),
      replace: rep('    const adapter = await this.sources.adapter(a.pluginId);\n    if (!(a as { quiet?: boolean }).quiet) this.sources.markUsed(a.pluginId);\n    const opts'),
      why: 'browse.list quiet: not "used" (Web Novels › Browse home loads)',
    },
  ];
}
