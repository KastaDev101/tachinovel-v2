/**
 * Build-time patch (both flavors): Web Novels › Downloads lists the novels with downloaded chapters under the size row
 * (src/ui/shell/novel-downloads-list.tsx, through `globalThis.__TN_NOVEL_DOWNLOADS__`; without it, a v1 build, nothing
 * changes). Must match exactly once (tools/v1.ts).
 */
import type { Patch } from './v1.ts';

const lit = (s: string): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const rep = (s: string): string => s.replaceAll('$', '$$$$');

const AFTER_SIZE = `onChange={(deleteDownloadsAfterRead) => patchSettings({ deleteDownloadsAfterRead })} />
        </Section>`;

export function novelDownloadsPatches(): Patch[] {
  return [
    {
      file: 'ui/screens/settings.tsx',
      find: lit(AFTER_SIZE),
      replace: rep(`${AFTER_SIZE}
        {globalThis.__TN_NOVEL_DOWNLOADS__?.()}`),
      why: 'Downloads: the novels with downloaded chapters, by name',
    },
  ];
}
