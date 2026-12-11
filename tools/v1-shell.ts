/**
 * Build-time patch (both flavors) for the sectioned shell's own settings on v1's pages, reading a global v2 sets
 * before v1's UI loads (without it, a v1 build, nothing is shown). Must match exactly once (tools/v1.ts):
 *  - Settings › General gets "Swipe Between Tabs" (src/ui/shell/tab-swipe.ts): `globalThis.__TN_TAB_SWIPE__`.
 */
import type { Patch } from './v1.ts';

const GENERAL_ANCHOR = `<SwitchRow title="Incognito mode" checked={s.incognito} onChange={(incognito) => patchSettings({ incognito })} testId="incognito" />
        </Section>`;

export function shellPatches(): Patch[] {
  return [
    {
      file: 'ui/screens/settings.tsx',
      find: new RegExp(GENERAL_ANCHOR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      replace: `${GENERAL_ANCHOR}
        {globalThis.__TN_TAB_SWIPE__ ? (
          <Section footer="Swipe left or right on a section’s tabs (Library, Browse, Downloads, History, More) to move between them.">
            <SwitchRow title="Swipe Between Tabs" checked={globalThis.__TN_TAB_SWIPE__.on.value} onChange={(on) => globalThis.__TN_TAB_SWIPE__?.set(on)} testId="tab-swipe-setting" />
          </Section>
        ) : null}`.replaceAll('$', '$$$$'),
      why: 'General: Swipe Between Tabs',
    },
  ];
}
