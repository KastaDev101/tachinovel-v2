/**
 * v2 wording for v1's UI (build-time patches, both flavors; see tools/v1.ts for the mechanism).
 *
 * v1's copy describes Scriptable: data in "iCloud Drive › Scriptable › TachiNovel", "running in
 * Scriptable", the PC narrator's audio going to BookPlayer, and v1's own release notes. v2's copy never
 * mentions Scriptable, iCloud paths or BookPlayer. Where the text depends on where v2 keeps data, the
 * platform supplies it at runtime: src/ui/native/v2-text.ts sets `globalThis.__TN_TEXT__` (from the
 * core's `v2.storage`) before v1's UI runs, and the patched strings read it when they render.
 * "What's New" lists v2's releases (`globalThis.__TN_WHATS_NEW__`), not v1's.
 *
 * Each patch must match exactly once, so a v1 change to these lines fails the build instead of quietly
 * bringing the old copy back. Requested upstream: let the platform supply these texts (docs/parity.md).
 */
import { NAV_BACK_NAME_PATCH, NAV_INERT_PATCH, NAV_TOP_RESET_PATCH, type Patch } from './v1.ts';

/** A RegExp that matches `s` literally. */
function literal(s: string): RegExp {
  return new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}

/** `$` is special in String.replace replacements; v2's text is data. */
function text(s: string): string {
  return s.replaceAll('$', '$$$$');
}

const SETTINGS = 'ui/screens/settings.tsx';
const HELP = 'ui/lib/help-data.ts';

export function wordingPatches(): Patch[] {
  return [
    {
      file: SETTINGS,
      find: literal(
        'footer="A backup holds your library, categories, reading progress, history, settings and installed sources. Backups are saved in iCloud Drive › Scriptable › TachiNovel › backups."',
      ),
      replace: text(
        'footer={`A backup holds your library, categories, reading progress, history, settings and installed sources. Backups are saved in ${globalThis.__TN_TEXT__?.backupsWhere ?? "TachiNovel’s folder"}.`}',
      ),
      why: 'Backup & Restore footer: where v2 keeps backups',
    },
    {
      file: SETTINGS,
      find: literal("clearable: false, note: 'Synced with iCloud' }"),
      replace: text('clearable: false, get note() { return globalThis.__TN_TEXT__?.stateNote ?? "On this iPhone"; } }'),
      why: 'Storage: where library & settings live',
    },
    {
      file: SETTINGS,
      find: literal('footer="A personal web-novel reader for iPhone, running in Scriptable. Sources use the LNReader plugin format."'),
      replace: text(
        "footer={__FLAVOR__ === 'store' ? 'A web-novel reader for iPhone. Sources come from the repositories you add.' : 'A personal web-novel reader for iPhone. Sources use the LNReader plugin format.'}",
      ),
      why: 'About footer: no Scriptable',
    },
    {
      file: HELP,
      find: /a: 'Your library, progress and settings live in iCloud Drive › Scriptable › TachiNovel\. ([^'\n]*)',/,
      // A getter: the location is known once the core answered v2.storage (help renders later).
      replace: 'get a() { return `Your library, progress and settings live in ${globalThis.__TN_TEXT__?.dataWhere ?? "TachiNovel’s folder"}. $1`; },',
      why: 'Help: where the library lives',
    },
    {
      file: HELP,
      find: /a: 'Yes, with your PC’s help\.[^'\n]*BookPlayer[^'\n]*',/,
      replace: text(
        "a: 'Yes. Tap Listen in the reader and the chapter is read aloud. It keeps playing with the screen locked, through headphones or the car, and goes on to the next chapter. More › Listen has the full player.',",
      ),
      why: 'Help: listening in the car is built in',
    },
    {
      file: HELP,
      find: /a: 'Delete files from TachiNovel Audio once they’re in BookPlayer[^'\n]*',/,
      replace: text(
        "a: 'Listening goes on to the next chapter by itself. Chapters load as they’re needed, so for a drive without signal, download the next chapters first (novel page › Download).',",
      ),
      why: 'Help: next chapters while listening',
    },
    // Navigation (tools/v1.ts): covered screens are inert; a plain back button names the screen underneath; the top
    // layer is back on screen after a jump over several screens (popToRoot).
    NAV_INERT_PATCH,
    NAV_TOP_RESET_PATCH,
    NAV_BACK_NAME_PATCH,
    // v2 moved these pages from v1's More tab to the Settings section, so their back button (and VoiceOver's
    // "Back to …") names Settings. Library, Reader, Extensions and Downloads stay under Web Novels › More.
    ...['General', 'Backup & Restore', 'Appearance', 'Storage', 'About', 'Developer'].map(
      (title): Patch => ({ file: SETTINGS, find: literal(`title="${title}" back="More"`), replace: text(`title="${title}" back="Settings"`), why: `${title}: back to Settings` }),
    ),
    {
      file: 'ui/screens/help.tsx',
      find: /title="Help & Tips"\n(\s*)back="More"/,
      replace: 'title="Help & Tips"\n$1back="Settings"',
      why: 'Help & Tips: back to Settings',
    },
    // v2 moved Backup & Restore to the Settings section (More › App Settings), so Help names that path.
    {
      file: HELP,
      find: literal('To restore one, open More › Backup & Restore:'),
      replace: text('To restore one, open Settings › Backup & Restore:'),
      why: 'Help: Backup & Restore is in Settings',
    },
    {
      file: HELP,
      find: literal("a: 'More › Backup & Restore › Export Library List makes"),
      replace: text("a: 'Settings › Backup & Restore › Export Library List makes"),
      why: 'Help: Export Library List is in Settings',
    },
    // Browse's "Add more sources" card: with no suggestion left (all installed, or none known yet) the copy ended in a
    // colon over nothing.
    {
      file: 'ui/screens/browse.tsx',
      find: literal('<span class="get-started-text">Each source is a site TachiNovel can read from. These work well right now:</span>'),
      replace: text(
        '<span class="get-started-text">{suggestions.length > 0 || available.status !== \'ok\' ? \'Each source is a site TachiNovel can read from. These work well right now:\' : \'Each source is a site TachiNovel can read from. See All Extensions lists every one you can add.\'}</span>',
      ),
      why: 'Browse: the get-started card never ends in a colon over nothing',
    },
    // First run (personal flavor): v1's three cards only know novels; a new user must learn that Manhwa, Anime and
    // ERO sit behind the bottom-left button (QA 2026-12-11 user tests: "where is manhwa?").
    {
      file: 'ui/screens/onboarding.tsx',
      find: literal("  {\n    icon: 'square.grid.2x2.fill',\n    badge: 'ellipsis',\n    title: 'Long-press for more',"),
      replace: text(
        "  ...(__FLAVOR__ === 'personal'\n    ? [{ icon: 'square.grid.2x2.fill', title: 'Novels, manhwa, anime and more', text: 'Tap the first button in the bottom bar to switch between Web Novels, Manhwa, Anime, ERO and Settings. Each one keeps its own library and tabs.' }]\n    : []),\n  {\n    icon: 'square.grid.2x2.fill',\n    badge: 'ellipsis',\n    title: 'Long-press for more',",
      ),
      why: 'Intro: the section switcher (personal flavor)',
    },
    {
      file: 'ui/lib/whats-new-data.ts',
      find: /export const WHATS_NEW: readonly WhatsNewRelease\[\] = \[\n[\s\S]*?\n\];/,
      replace: 'export const WHATS_NEW: readonly WhatsNewRelease[] = globalThis.__TN_WHATS_NEW__ ?? [];',
      why: "What's New lists v2's releases",
    },
    // The app has no sharing (QA design audit 2026-12-11): the export note says "to keep", not "to keep or share".
    {
      file: SETTINGS,
      find: literal('footer="A list of your novels to keep or share: a spreadsheet (CSV) or plain text. It isn’t a backup and can’t be restored."'),
      replace: text('footer="A list of your novels to keep: a spreadsheet (CSV) or plain text. It isn’t a backup and can’t be restored."'),
      why: 'Backup › Export: no sharing in the app',
    },
  ];
}
