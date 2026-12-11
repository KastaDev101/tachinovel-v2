/**
 * Build-time patches (both flavors) for Web Novels' bar without an Updates tab (owner, 2026-12-10: every section is
 * Library · Browse · Downloads · History · More). They read globals v2 sets at shell start (without them, a v1 build,
 * v1 behaves as before). Each must match exactly once (tools/v1.ts); they run after tools/v1-audio.ts, whose Downloads
 * patch matches the same screen line first.
 *  - More › Downloads is also the Downloads tab (`<SettingsScreen page="downloads" />` inside the tab pane, which tells
 *    it so: `globalThis.__TN_IN_TAB__`): no back button there, its size re-read each time the tab shows
 *    (`globalThis.__TN_NOVEL_DL_SHOWN__`), both from src/ui/shell/novel-tabs.tsx;
 *  - Library: a "New Chapters" filter (series with unread chapters an update check found this week), turned on by a
 *    tapped notification too; it looks through the whole library like a search (`globalThis.__TN_NOVEL_NEW__`,
 *    src/ui/shell/new-chapters.ts);
 *  - Help and the intro say new chapters show in the Library;
 *  - Settings › Library › Updates: the background check's own switch, interval and Wi-Fi rows
 *    (`globalThis.__TN_NOVEL_UPDATES__`, src/ui/shell/novel-updates.tsx).
 */
import type { Patch } from './v1.ts';

const lit = (s: string): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const rep = (s: string): string => s.replaceAll('$', '$$$$');

const DL_FN = 'function DownloadsPage() {';
const DL_USAGE = "const usage = useAsync(() => bridge().call('storage.usage'), []);";
const DL_SCREEN = 'title="Downloads" back="More" testId="screen-downloads"';
const ITEMS = `  const items = useMemo(
    // Searching looks through the whole library, whatever tab is open.
    () => queryLibrary(entries, { sort: lib.sort, filter: lib.filter, search, categoryId: searching ? null : category }),
    [entries, lib.sort, lib.filter, search, category, searching],
  );`;
const FILTER_COUNT = 'const filterCount = activeFilterCount(lib.filter);';
const CATEGORY_EMPTY = 'activeFilterCount(lib.filter) === 0 && category !== null';
const UPDATES_SECTION = `<Section header="Updates" footer="Updates are checked while the app is open, a few novels at a time.">
          <SwitchRow title="Check for updates on launch" checked={lib.updateOnOpen} onChange={(updateOnOpen) => patchSettings({ library: { updateOnOpen } })} />
        </Section>`;
const HELP_ADD = 'New chapters of library novels show up in Updates.';
const INTRO_ADD = 'New chapters show up in Updates, and your place is saved as you read.';
const DOWNLOADED_ROW =
  '<CheckRow title="Downloaded" checked={lib.filter.downloaded} onClick={() => setLib({ filter: { ...lib.filter, downloaded: !lib.filter.downloaded } })} testId="filter-downloaded" variant="checkbox" />';

export function tabPatches(): Patch[] {
  return [
    {
      file: 'ui/screens/settings.tsx',
      find: lit(DL_FN),
      replace: rep(`${DL_FN}\n  const tab = globalThis.__TN_IN_TAB__?.() ?? false;`),
      why: 'Downloads: also the Downloads tab',
    },
    {
      file: 'ui/screens/settings.tsx',
      find: lit(DL_USAGE),
      replace: rep("const shown = tab ? (globalThis.__TN_NOVEL_DL_SHOWN__?.() ?? 0) : 0;\n  const usage = useAsync(() => bridge().call('storage.usage'), [shown]);"),
      why: 'Downloads tab: the size is re-read each time it shows',
    },
    {
      file: 'ui/screens/settings.tsx',
      find: lit(DL_SCREEN),
      replace: rep("title=\"Downloads\" back={tab ? false : 'More'} large={tab} testId={tab ? 'screen-novel-downloads' : 'screen-downloads'}"),
      why: 'Downloads tab: a root screen (no back button, a large title like every other tab)',
    },
    {
      file: 'ui/screens/library.tsx',
      find: lit(ITEMS),
      replace: rep(`  const newOnly = globalThis.__TN_NOVEL_NEW__?.filter() ?? null;
  const items = useMemo(
    // Searching (and New Chapters) look through the whole library, whatever tab is open.
    () => {
      const all = queryLibrary(entries, { sort: lib.sort, filter: lib.filter, search, categoryId: searching || newOnly ? null : category });
      return newOnly ? all.filter((e) => newOnly.has(e.key)) : all;
    },
    [entries, lib.sort, lib.filter, search, category, searching, newOnly],
  );`),
      why: 'Library: the New Chapters filter',
    },
    {
      file: 'ui/screens/library.tsx',
      find: lit(FILTER_COUNT),
      replace: rep('const filterCount = activeFilterCount(lib.filter) + (newOnly ? 1 : 0);'),
      why: 'Library: New Chapters counts as a filter',
    },
    {
      file: 'ui/screens/library.tsx',
      find: lit(CATEGORY_EMPTY),
      replace: rep('activeFilterCount(lib.filter) === 0 && !newOnly && category !== null'),
      why: 'Library: New Chapters with no matches says so',
    },
    {
      file: 'ui/screens/library.tsx',
      find: lit(DOWNLOADED_ROW),
      replace: rep(`${DOWNLOADED_ROW}
          {globalThis.__TN_NOVEL_NEW__ ? <CheckRow title="New Since Last Check" checked={globalThis.__TN_NOVEL_NEW__.on()} onClick={() => globalThis.__TN_NOVEL_NEW__?.toggle()} testId="filter-new" variant="checkbox" /> : null}`),
      why: 'Library: the New Chapters filter row',
    },
    {
      // The background task (BackgroundRefresh.swift -> core updates.backgroundCheck) checks library novels too, by
      // its own settings (src/ui/shell/novel-updates.tsx: on/off, how often, Wi-Fi only, and a footer that says so).
      file: 'ui/screens/settings.tsx',
      find: lit(UPDATES_SECTION),
      replace: rep(`{globalThis.__TN_NOVEL_UPDATES__ ? (
          <globalThis.__TN_NOVEL_UPDATES__ launch={lib.updateOnOpen} onLaunch={(updateOnOpen) => patchSettings({ library: { updateOnOpen } })} />
        ) : (
          <Section header="Updates" footer="Checked on launch when this is on, a few novels at a time. Library novels are also checked in the background while the app is closed (iOS picks the times), with one notification when new chapters turn up.">
            <SwitchRow title="Check for updates on launch" checked={lib.updateOnOpen} onChange={(updateOnOpen) => patchSettings({ library: { updateOnOpen } })} />
          </Section>
        )}`),
      why: 'Settings: Web Novels background check switch, interval and Wi-Fi (novel-updates.tsx)',
    },
    {
      file: 'ui/lib/help-data.ts',
      find: lit(HELP_ADD),
      replace: rep('New chapters of library novels show on their covers in the Library (Sort & Filter › New Since Last Check lists them; Unread lists every novel with a chapter left).'),
      why: 'Help: new chapters are in the Library',
    },
    {
      file: 'ui/screens/onboarding.tsx',
      find: lit(INTRO_ADD),
      replace: rep('New chapters show on its cover in your Library, and your place is saved as you read.'),
      why: 'Intro: new chapters are in the Library',
    },
  ];
}
