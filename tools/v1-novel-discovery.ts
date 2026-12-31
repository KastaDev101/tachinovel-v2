/**
 * Build-time patches (both flavors) for Settings › Web Novels › Browse › Hide Machine-Translated Sources
 * (src/ui/novels/discovery.ts): a v1 app setting, `hideMachineTranslated` (default true), stored in settings.json with
 * the others. The core's settings store validates it (an unknown key is rejected by settings.set otherwise), fills the
 * default for files written before it existed (sanitizeSettings), and so every backup carries it and a restore brings
 * it back (backup.ts writes and reads the whole settings doc). The UI default matches, for the moment before the boot
 * payload arrives. vendor/v1's AppSettings type doesn't declare it: v2 reads it through discovery.ts. Each patch must
 * match exactly once (tools/v1.ts).
 */
import type { Patch } from './v1.ts';

const lit = (s: string): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const rep = (s: string): string => s.replaceAll('$', '$$$$');

const CORE_DEFAULT = '    recentSearches: [],\n    readingGoal: null,\n  };\n}';
const CORE_SCHEMA = '  readingGoal: nullableWhole({ minutesPerDay: num(5, 600, { int: true }) }),\n};';
const UI_DEFAULT = '  recentSearches: [],\n  readingGoal: null,\n};';

/** UI bundle. */
export function novelDiscoveryPatches(): Patch[] {
  return [
    {
      file: 'ui/state/defaults.ts',
      find: lit(UI_DEFAULT),
      replace: rep('  recentSearches: [],\n  readingGoal: null,\n  hideMachineTranslated: true,\n};'),
      why: 'Hide Machine-Translated Sources: on by default (UI default)',
    },
  ];
}

/** Core bundle. */
export function novelDiscoveryCorePatches(): Patch[] {
  return [
    {
      file: 'script/services/settings.ts',
      find: lit(CORE_DEFAULT),
      replace: rep('    recentSearches: [],\n    readingGoal: null,\n    hideMachineTranslated: true,\n  };\n}'),
      why: 'Hide Machine-Translated Sources: on by default (core default; older settings files get it from sanitizeSettings)',
    },
    {
      file: 'script/services/settings.ts',
      find: lit(CORE_SCHEMA),
      replace: rep('  readingGoal: nullableWhole({ minutesPerDay: num(5, 600, { int: true }) }),\n  hideMachineTranslated: bool,\n};'),
      why: 'Hide Machine-Translated Sources: a valid setting (settings.set, stored files, backups)',
    },
  ];
}
