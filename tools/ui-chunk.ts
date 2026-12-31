/**
 * The UI's lazy scripts: the Manhwa screens (src/ui/manga/entry.ts → www/ui-manga.js) and the Anime screens
 * (src/ui/anime/entry.ts → www/ui-anime.js), so index.html stays in its budget. The page runs one inline script (CSP hash); that script adds this one with createElement, which the
 * CSP's 'strict-dynamic' allows (parser-inserted or injected markup still can't run scripts).
 *
 * Two builds share one copy of every module: the chunk is built first, and each import it makes from outside its
 * own files (preact, signals, v1 components, the shell) becomes `globalThis.__tnShared["<path>"]`; then the main
 * build fills src/ui/manga/shared-registry.ts with exactly those modules (live bindings, __esModule so named and
 * default imports resolve as in ESM).
 *
 * Sub-chunks (2026-12-10): rarely used screens and the demo providers load as scripts of their own, below their
 * section's script (ui-manga-more.js, ui-manga-demo.js, ui-anime-more.js, ui-anime-demo.js; 2026-12-11 also
 * ui-manga-reader.js, ui-anime-player.js, ui-anime-demo-engine.js), so ui-manga.js and ui-anime.js keep headroom. Same mechanism one level down: the section's script adds the sub-chunk's <script> with
 * createElement (src/ui/shell/lazy-script.tsx; 'strict-dynamic' trusts scripts added by a trusted script). A sub-chunk
 * is built first; its imports from the section's own files become `__tnShared` lookups too, which the section's
 * script registers when it runs (its chunk-registry.ts, filled like shared-registry.ts); its imports from the main
 * bundle go into the main registry. The section's script may not import a sub-chunk's files (build error): it loads
 * them through its lazy loader.
 *
 * Sibling sub-chunks (2026-12-11): a sub-chunk may `use` one sibling that `provides` (ui-anime-demo.js uses
 * ui-anime-demo-engine.js). The provider's placeholder registry is filled with every module of its files; the user's
 * imports of them become `__tnShared` lookups, and its lazy loader runs the provider first (lazyScript's `after`).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const mangaDir = path.join(root, 'src', 'ui', 'manga');
const animeDir = path.join(root, 'src', 'ui', 'anime');
export const MANGA_ENTRY = path.join(mangaDir, 'entry.ts');
export const MANGA_SCRIPT = 'ui-manga.js';
export const ANIME_ENTRY = path.join(animeDir, 'entry.ts');
export const ANIME_SCRIPT = 'ui-anime.js';

export interface UiChunk {
  name: string;
  entry: string;
  script: string;
  /** The chunk's own folder. */
  dir: string;
  /** Files in `dir` that stay in the main bundle (the loader, the shared signals, the section bar). */
  mainSide: ReadonlySet<string>;
  /** More folders or files compiled into the chunk (pure modules only it uses: not pulled into the main bundle). */
  also: readonly string[];
  /** Inside `also` but never in the chunk (importing them is a build error). */
  never?: readonly string[];
  /** A section's script: the file its sub-chunks' imports from it are registered in (a placeholder in source). */
  registry?: string;
  /** A sub-chunk: the section script that loads it; only `files` are compiled in (dir/mainSide/also are unused). */
  parent?: UiChunk;
  files?: readonly string[];
  /**
   * A sub-chunk that other sub-chunks of the same section `use` (2026-12-11): the placeholder file (in `files`, imported
   * by its entry) that the build fills with every module of `files`, registered in `__tnShared` when the script runs.
   */
  provides?: string;
  /** A sub-chunk: a sibling with `provides` whose modules it imports (`__tnShared` lookups); its loader runs that one first. */
  uses?: UiChunk;
  /**
   * CSS files the chunk's modules import that the main UI imports too (its loader imports them, so they are always on
   * the page): left out of the script instead of being a build error (2026-12-12, Insights: v1's extras.css).
   */
  mainCss?: readonly string[];
}

/** The discovery home's pieces (src/ui/discover: hero, rows, taste profile, merging), compiled into both scripts. */
const discoverDir = path.join(root, 'src', 'ui', 'discover');
export const MANGA_CHUNK: UiChunk = {
  name: 'manga',
  entry: MANGA_ENTRY,
  script: MANGA_SCRIPT,
  dir: mangaDir,
  mainSide: new Set(['lazy.tsx', 'state.ts', 'shared-registry.ts', 'types.ts']),
  also: [discoverDir],
  registry: path.join(mangaDir, 'chunk-registry.ts'),
};
export const ANIME_CHUNK: UiChunk = {
  name: 'anime',
  entry: ANIME_ENTRY,
  script: ANIME_SCRIPT,
  dir: animeDir,
  mainSide: new Set(['lazy.tsx', 'state.ts', 'section.tsx']),
  // The engine's pure parts (src/core/anime: player rules, subtitle conversion, and the service the demo runs on a
  // browser store) plus the request pacer it uses. Never src/core/anime/js (the adapter host): the demo doesn't
  // evaluate adapters.
  also: [path.join(root, 'src', 'core', 'anime'), path.join(root, 'src', 'core', 'media', 'rate.ts'), discoverDir],
  never: [path.join(root, 'src', 'core', 'anime', 'js')],
  registry: path.join(animeDir, 'chunk-registry.ts'),
};

/**
 * ERO › Home (Direction A, 2026-12-11): the pills, Watch card, Continue Watching, Following, genres, source cards and
 * the merged grid (src/ui/ero-home), loaded when ERO first shows its Home, so index.html keeps its budget. The pill
 * rules (src/core/media/home.ts) are compiled in too (the core has its own copy). lazy.ts stays in the main bundle.
 */
const eroHomeDir = path.join(root, 'src', 'ui', 'ero-home');
export const ERO_HOME_CHUNK: UiChunk = {
  name: 'ero-home',
  entry: path.join(eroHomeDir, 'entry.ts'),
  script: 'ui-ero-home.js',
  dir: eroHomeDir,
  mainSide: new Set(['lazy.ts']),
  also: [path.join(root, 'src', 'core', 'media', 'home.ts')],
};

/**
 * ERO › Home's See All lists and Settings › ERO › Home Feed (2026-12-12, src/ui/ero-lists): loaded on the first tap, so
 * ui-ero-home.js keeps its budget. lazy.ts stays in the main bundle.
 */
const eroListsDir = path.join(root, 'src', 'ui', 'ero-lists');
export const ERO_LISTS_CHUNK: UiChunk = {
  name: 'ero-lists',
  entry: path.join(eroListsDir, 'entry.ts'),
  script: 'ui-ero-lists.js',
  dir: eroListsDir,
  mainSide: new Set(['lazy.ts']),
  also: [],
};

/**
 * ERO › Likes (2026-12-12, src/ui/ero-taste): ERO Home's For You row, Settings › ERO › Your Taste and the Liked grid,
 * loaded when first needed so index.html and ui-ero-home.js keep their budgets. lazy.ts stays in the main bundle.
 */
const eroTasteDir = path.join(root, 'src', 'ui', 'ero-taste');
export const ERO_TASTE_CHUNK: UiChunk = {
  name: 'ero-taste',
  entry: path.join(eroTasteDir, 'entry.ts'),
  script: 'ui-ero-taste.js',
  dir: eroTasteDir,
  mainSide: new Set(['lazy.ts']),
  also: [],
};

/**
 * More › Developer and the screens behind it (Voice Models, Voice Test, voice packs, the scene and mood tests;
 * src/ui/voice-lab, 2026-12-11), built for both flavors so index.html keeps headroom. The main bundle may not import
 * these files (tools/build.ts fails the build if one ends up in index.html too): it opens them through lazy.ts.
 */
const nativeDir = path.join(root, 'src', 'ui', 'native');
const voiceLabDir = path.join(root, 'src', 'ui', 'voice-lab');
export const VOICE_LAB_CHUNK: UiChunk = {
  name: 'voice-lab',
  entry: path.join(voiceLabDir, 'entry.ts'),
  script: 'ui-voice-lab.js',
  dir: voiceLabDir,
  mainSide: new Set(['lazy.ts']),
  also: [
    ...['developer-ui.ts', 'expressive-lab-screen.ts', 'expressive-samples.ts', 'voice-test.ts', 'voice-packs.ts', 'voice-lab.ts'].map((f) => path.join(nativeDir, f)),
    path.join(root, 'src', 'core', 'narration', 'scene-tests.ts'),
  ],
};

const sub = (parent: UiChunk, name: string, entry: string, files: readonly string[]): UiChunk => ({
  name,
  entry: path.join(parent.dir, entry),
  script: `ui-${name}.js`,
  dir: parent.dir,
  mainSide: new Set(),
  also: [],
  parent,
  files: [entry, ...files].map((f) => path.resolve(parent.dir, f)),
});
/**
 * Manhwa › More's screens behind it: Downloads (+ its settings), Manhwa Settings (+ Sources), Categories, For You,
 * and a series' Also On sheet.
 * Settings › Update Checks (src/ui/shell/update-checks.tsx) is compiled into each too.
 */
export const MANGA_MORE_CHUNK = sub(MANGA_CHUNK, 'manga-more', 'more-entry.ts', ['settings.tsx', 'downloads-screen.tsx', 'sources-settings.tsx', 'browse-tabs-settings.tsx', 'categories.tsx', 'also-on-sheet.tsx', 'new-chapters.tsx', '../shell/update-checks.tsx']);
/**
 * Manhwa › Migrate (one series, a library selection, or every series of a source): its own script, loaded when a
 * Migrate screen opens. The search-and-pick screens (src/ui/migrate) are compiled into Anime's too.
 */
export const MANGA_MIGRATE_CHUNK = sub(MANGA_CHUNK, 'manga-migrate', 'migrate-entry.ts', ['migrate.tsx', '../migrate/migrate-screen.tsx', '../migrate/migrate.css', '../migrate/lines.ts']);
/**
 * Manhwa › Browse (layout C: group pills, discovery home, the endless "Everything in" grid), fetched as soon as Manhwa
 * opens. Its own script so ui-manga.js stays under its budget (2026-12-10). Since 2026-12-11 also search and a genre's
 * grid with the merged-grid engine they share with Browse (discover.tsx, its rows, taste and genre checks: only these
 * screens use them), and the chapter-count filter's bar and sheet (the Library shows them through this script).
 */
export const MANGA_BROWSE_CHUNK = sub(MANGA_CHUNK, 'manga-browse', 'browse-entry.ts', [
  'browse.tsx',
  'browse.css',
  'browse-header.ts',
  'search.tsx',
  'sources-list.tsx',
  '../discover/sources.tsx',
  '../discover/sources.css',
  'recent-searches.ts',
  'discover.tsx',
  'genre-grid.ts',
  '../discover/home.tsx',
  '../discover/discover.css',
  '../discover/taste.ts',
  '../discover/cover-hash.ts',
  // genre-match.ts stays in ui-manga.js since 2026-12-12: the series page's genre cards (genre-art.ts) use it too.
  'count-controls.tsx',
  '../discover/count-bar.tsx',
  '../discover/count-bar.css',
  '../discover/count-sheet.tsx',
  '../discover/count-sheet.css',
  '../discover/count-range.ts',
]);
/** Demo Sources (tests, sweeps, an older core): the fake sources and the download engine the demo runs. */
export const MANGA_DEMO_CHUNK = sub(MANGA_CHUNK, 'manga-demo', 'demo-entry.ts', ['demo.ts', 'demo-downloads.ts', '../../core/manga/downloads.ts', '../../core/manga/download-settings.ts', '../../core/manga/migrate.ts']);
/**
 * The Manhwa reader (2026-12-11: its own script so ui-manga.js keeps its budget; −~36 KB there): the reader screen, its
 * page images, crop scan, auto-scroll and the image relay address. ui-manga.js fetches it when the page is idle as soon
 * as it runs (entry.ts), so a chapter opens without a spinner; reader-logic.ts and reader-prefs.ts stay in ui-manga.js
 * (the series page and settings use them too).
 */
export const MANGA_READER_CHUNK = sub(MANGA_CHUNK, 'manga-reader', 'reader-entry.ts', ['reader.tsx', 'page-img.tsx', 'strip-loader.ts', 'crop.ts', 'auto-scroll.ts', 'page-src.ts']);
/** Anime › Downloads, Settings › Anime, Lists and the series page's list picker. */
export const ANIME_MORE_CHUNK = sub(ANIME_CHUNK, 'anime-more', 'more-entry.ts', ['settings.tsx', 'settings.css', 'downloads-screen.tsx', 'lists-manage.tsx', 'library-options.tsx', '../shell/update-checks.tsx']);
/**
 * The page's own anime player (web-player.tsx: an older app with no native player, the PC test shell, the demo), 2026-12-11:
 * its own script so ui-anime.js keeps headroom (it was at 179.9/180 KB). ui-anime.js fetches it when the page is idle
 * once Anime is open where the native player isn't there (entry.ts); on the phone the native player plays.
 */
export const ANIME_PLAYER_CHUNK = sub(ANIME_CHUNK, 'anime-player', 'player-entry.ts', ['web-player.tsx']);
/** Anime › Migrate (one show or a library selection; src/ui/migrate's screens, like Manhwa's), loaded when it opens. */
export const ANIME_MIGRATE_CHUNK = sub(ANIME_CHUNK, 'anime-migrate', 'migrate-entry.ts', ['migrate.tsx', '../migrate/migrate-screen.tsx', '../migrate/migrate.css', '../migrate/lines.ts']);
/**
 * The Anime demo's engine (2026-12-11 split, so ui-anime-demo.js keeps its budget after the adaptive request pacer):
 * the real engine the demo runs on a browser store (service, its downloads, the request pacer, the update rounds). Its
 * entry registers all of them (`provides`); ui-anime-demo.js (`uses`) takes them from there, and data.ts loads this
 * script first.
 */
export const ANIME_DEMO_ENGINE_CHUNK: UiChunk = {
  ...sub(ANIME_CHUNK, 'anime-demo-engine', 'demo-engine-entry.ts', [
    'demo-engine-registry.ts',
    '../../core/anime/service.ts',
    // One show, not seven (2026-12-12): the season grouping the service runs; without it here it landed in ui-anime.js.
    '../../core/anime/franchise.ts',
    '../../core/anime/downloads.ts',
    '../../core/anime/wire.ts',
    '../../core/anime/errors.ts',
    '../../core/media/rate.ts',
    '../../core/updates/round-robin.ts',
    '../../core/updates/skip.ts',
  ]),
  provides: path.join(animeDir, 'demo-engine-registry.ts'),
};
/** The Anime demo: the made-up site on the engine above (ui-anime-demo-engine.js, loaded first). */
export const ANIME_DEMO_CHUNK: UiChunk = { ...sub(ANIME_CHUNK, 'anime-demo', 'demo-entry.ts', ['demo.ts']), uses: ANIME_DEMO_ENGINE_CHUNK };
export const SUB_CHUNKS: readonly UiChunk[] = [MANGA_MORE_CHUNK, MANGA_MIGRATE_CHUNK, MANGA_BROWSE_CHUNK, MANGA_DEMO_CHUNK, MANGA_READER_CHUNK, ANIME_MORE_CHUNK, ANIME_MIGRATE_CHUNK, ANIME_PLAYER_CHUNK, ANIME_DEMO_ENGINE_CHUNK, ANIME_DEMO_CHUNK];
/**
 * The ERO player's low-res sharpener (2026-12-12, src/ui/ero-player + src/ui/media/sharpen.ts): loaded when a low-res
 * video first plays with Sharpen Low-Res Videos on, so index.html keeps its budget. lazy.ts stays in the main bundle.
 */
const eroPlayerDir = path.join(root, 'src', 'ui', 'ero-player');
export const ERO_PLAYER_CHUNK: UiChunk = {
  name: 'ero-player',
  entry: path.join(eroPlayerDir, 'entry.ts'),
  script: 'ui-ero-player.js',
  dir: eroPlayerDir,
  mainSide: new Set(['lazy.ts']),
  // + the players' long-press quality line and its bits-per-pixel check (2026-12-12).
  also: [path.join(root, 'src', 'ui', 'media', 'sharpen.ts'), path.join(root, 'src', 'ui', 'media', 'quality-info.ts'), path.join(root, 'src', 'core', 'media', 'detail.ts')],
};

/**
 * Genre picture cards (2026-12-12, src/ui/genre-cards; both flavors): Web Novels' Browse row, novel page and Genres
 * sheet, the series pages' card rows and the ERO cards' look and pictures, so index.html keeps its budget. The card
 * itself (discover/genre-browse.tsx) and the cover memory are compiled in too. lazy.tsx and ero-card.ts stay in the
 * main bundle.
 */
const genreCardsDir = path.join(root, 'src', 'ui', 'genre-cards');
export const GENRE_CARDS_CHUNK: UiChunk = {
  name: 'genre-cards',
  entry: path.join(genreCardsDir, 'entry.ts'),
  script: 'ui-genre-cards.js',
  dir: genreCardsDir,
  mainSide: new Set(['lazy.tsx', 'lazy.css', 'ero-card.ts']),
  also: ['genre-browse.tsx', 'genre-browse.css', 'genre-art.ts', 'genre-tones.ts', 'genre-match.ts'].map((f) => path.join(discoverDir, f)),
};

/**
 * More › Insights (2026-12-12, src/ui/insights; both flavors): v1's reading stats screen and its share card, loaded
 * when Insights opens, so index.html keeps its budget. lazy.tsx stays in the main bundle.
 */
const insightsDir = path.join(root, 'src', 'ui', 'insights');
const v1Ui = path.join(root, 'vendor', 'v1', 'src', 'ui');
export const INSIGHTS_CHUNK: UiChunk = {
  name: 'insights',
  entry: path.join(insightsDir, 'entry.ts'),
  script: 'ui-insights.js',
  dir: insightsDir,
  mainSide: new Set(['lazy.tsx']),
  also: [path.join(v1Ui, 'screens', 'stats.tsx'), path.join(v1Ui, 'lib', 'stats-card.ts')],
  mainCss: [path.join(v1Ui, 'styles', 'extras.css')],
};

/** Settings › Home Server (2026-12-17, src/ui/vault; personal flavor): loaded when the screen opens. */
const vaultDir = path.join(root, 'src', 'ui', 'vault');
export const VAULT_CHUNK: UiChunk = {
  name: 'vault',
  entry: path.join(vaultDir, 'entry.ts'),
  script: 'ui-vault.js',
  dir: vaultDir,
  mainSide: new Set(['lazy.tsx']),
  also: [],
};

/**
 * Top Rated lists and More Like This (2026-12-31, src/ui/recs; personal flavor): the rows, the ranked See All grid and
 * the matching of ranked titles to the owner's sources, loaded when a row first draws, so index.html keeps its budget.
 * The series matcher (discover/series-match.ts, also in ui-manga.js) is compiled in. lazy.tsx and types.ts stay in
 * the main bundle.
 */
const recsDir = path.join(root, 'src', 'ui', 'recs');
export const RECS_CHUNK: UiChunk = {
  name: 'recs',
  entry: path.join(recsDir, 'entry.ts'),
  script: 'ui-recs.js',
  dir: recsDir,
  mainSide: new Set(['lazy.tsx', 'types.ts']),
  also: [path.join(discoverDir, 'series-match.ts')],
};

/**
 * Self-healing sources (2026-12-31, src/ui/heal, both flavors): the engine (health, quiet re-tests, moving dead series,
 * site checks) and Settings › Fixed for You, loaded a few seconds after launch. state.ts (signals, call observers) and
 * lazy.tsx stay in the main bundle; the series matcher is compiled in too.
 */
const healDir = path.join(root, 'src', 'ui', 'heal');
export const HEAL_CHUNK: UiChunk = {
  name: 'heal',
  entry: path.join(healDir, 'entry.ts'),
  script: 'ui-heal.js',
  dir: healDir,
  mainSide: new Set(['state.ts', 'lazy.tsx']),
  also: [path.join(discoverDir, 'series-match.ts')],
};

/** Web Novels › Global Search and a source's page (2026-12-31, v1's screens, src/ui/novel-screens): loaded when one opens. */
const novelScreensDir = path.join(root, 'src', 'ui', 'novel-screens');
export const NOVEL_SCREENS_CHUNK: UiChunk = {
  name: 'novel-screens',
  entry: path.join(novelScreensDir, 'entry.ts'),
  script: 'ui-novel-screens.js',
  dir: novelScreensDir,
  mainSide: new Set(['lazy.tsx']),
  also: [path.join(v1Ui, 'screens', 'global-search.tsx'), path.join(v1Ui, 'screens', 'source.tsx'), path.join(v1Ui, 'screens', 'source-filters.tsx')],
};

export const UI_CHUNKS: readonly UiChunk[] = [INSIGHTS_CHUNK, VAULT_CHUNK, RECS_CHUNK, HEAL_CHUNK, NOVEL_SCREENS_CHUNK, MANGA_CHUNK, ANIME_CHUNK, ERO_HOME_CHUNK, ERO_LISTS_CHUNK, ERO_TASTE_CHUNK, ERO_PLAYER_CHUNK, VOICE_LAB_CHUNK, GENRE_CARDS_CHUNK, ...SUB_CHUNKS];

const posix = (p: string): string => p.replace(/\\/g, '/');
const inside = (dir: string, file: string): string | null => {
  const rel = posix(path.relative(dir, file));
  return !rel.startsWith('../') && !path.isAbsolute(rel) && rel !== '..' ? rel : null;
};

/** Whether `file` is compiled into the chunk's script (not shared with the main bundle). Default: the Manhwa one. */
export function inChunk(file: string, chunk: UiChunk = MANGA_CHUNK): boolean {
  if (chunk.files) return chunk.files.some((f) => path.relative(f, file) === '');
  if (SUB_CHUNKS.some((s) => s.parent === chunk && inChunk(file, s))) return false;
  const rel = inside(chunk.dir, file);
  if (rel !== null) return !chunk.mainSide.has(rel);
  if (chunk.never?.some((d) => inside(d, file) !== null)) return false;
  return chunk.also.some((d) => inside(d, file) !== null);
}

/**
 * Chunk build: imports leaving the chunk's own files become lookups in the main bundle's registry (`shared`), or, for a
 * sub-chunk's imports from its section's script, in that script's registry (`fromParent`).
 */
export function shareOutPlugin(shared: Set<string>, target: string[], chunk: UiChunk = MANGA_CHUNK, fromParent?: Set<string>): esbuild.Plugin {
  const inChunk_ = (f: string): boolean => inChunk(f, chunk);
  const never = chunk.never ?? chunk.parent?.never;
  return {
    name: 'tn-share-out',
    setup(b) {
      b.onResolve({ filter: /.*/ }, async (a) => {
        if (a.kind === 'entry-point' || (a.pluginData as { tnInner?: boolean } | undefined)?.tnInner || !a.importer || !inChunk_(a.importer)) return undefined;
        const r = await b.resolve(a.path, { kind: a.kind, resolveDir: a.resolveDir, importer: a.importer, pluginData: { tnInner: true } });
        if (r.errors.length) return { errors: r.errors };
        if (r.external || inChunk_(r.path)) return { path: r.path, external: r.external, namespace: r.namespace, ...(r.sideEffects === false ? { sideEffects: false } : {}) };
        const other = SUB_CHUNKS.find((s) => s !== chunk && inChunk(r.path, s));
        // A sibling this one `uses`: its script registered all its modules (`provides`) and runs first (its loader).
        if (other && other === chunk.uses && other.provides) return { path: `${posix(path.relative(root, r.path))}?cjs`, namespace: 'tn-shared' };
        if (other) return { errors: [{ text: `The ${chunk.name} script imports ${r.path}, which is in ${other.script}; load it through its lazy loader (src/ui/shell/lazy-script.tsx)` }] };
        if (r.path.endsWith('.css') && chunk.mainCss?.some((f) => path.relative(f, r.path) === '')) return { path: r.path, namespace: 'tn-main-css' };
        if (r.path.endsWith('.css')) return { errors: [{ text: `The ${chunk.name} script imports outside CSS (${r.path}); import it from the main UI instead` }] };
        if (never?.some((d) => inside(d, r.path) !== null)) return { errors: [{ text: `The ${chunk.name} script may not import ${r.path}` }] };
        const id = posix(path.relative(root, r.path));
        if (chunk.parent && inChunk(r.path, chunk.parent)) {
          if (!fromParent) return { errors: [{ text: `The ${chunk.name} script imports ${r.path} from ${chunk.parent.script}, with no registry to take it from` }] };
          fromParent.add(id);
        } else shared.add(id);
        // "?cjs": an id ending in .mjs would make esbuild treat the shim as ESM (no `module`).
        return { path: `${id}?cjs`, namespace: 'tn-shared' };
      });
      b.onLoad({ filter: /.*/, namespace: 'tn-main-css' }, () => ({ contents: '', loader: 'js' }));
      b.onLoad({ filter: /.*/, namespace: 'tn-shared' }, (a) => ({ contents: `module.exports = globalThis.__tnShared[${JSON.stringify(a.path.replace(/\?cjs$/, ''))}];`, loader: 'js' }));
      // A sub-chunk others `use`: its placeholder registers every module of its files (all are imported, so all stay).
      const provides = chunk.provides;
      if (provides) {
        b.onLoad({ filter: new RegExp(`${path.basename(provides).replace(/[.-]/g, '\\$&')}$`) }, (a) => {
          if (path.resolve(a.path) !== provides) return undefined;
          const ids = (chunk.files ?? []).filter((f) => f !== chunk.entry && f !== provides && /\.tsx?$/.test(f)).map((f) => posix(path.relative(root, f)));
          return { contents: registryCode(ids, true), loader: 'js', resolveDir: path.dirname(provides) };
        });
      }
      // The chunk's own CSS: a <style> added when the script runs.
      b.onLoad({ filter: /\.css$/ }, async (a) => {
        if (!inChunk_(a.path)) return undefined;
        const css = (await esbuild.transform(readFileSync(a.path, 'utf8'), { loader: 'css', minify: true, target })).code;
        return { contents: `const s = document.createElement('style'); s.dataset.chunk = '${chunk.name}'; s.textContent = ${JSON.stringify(css)}; document.head.appendChild(s);`, loader: 'js' };
      });
    },
  };
}

/** A registry module: fills (`merge`: adds to) globalThis.__tnShared with live views of the modules `ids` (root-relative). */
function registryCode(ids: readonly string[], merge: boolean): string {
  const imports = ids.map((id, i) => `import * as m${i} from ${JSON.stringify(posix(path.join(root, id)))};`).join('\n');
  const entries = ids.map((id, i) => `${JSON.stringify(id)}: live(m${i})`).join(',\n  ');
  return `${imports}
const live = (m) => {
  const o = { __esModule: true };
  for (const k of Object.keys(m)) Object.defineProperty(o, k, { enumerable: true, get: () => m[k] });
  return o;
};
${merge ? 'Object.assign(globalThis.__tnShared, {' : 'globalThis.__tnShared = {'}
  ${entries}
}${merge ? ')' : ''};
export {};
`;
}

/**
 * Main build: shared-registry.ts exports nothing but fills globalThis.__tnShared with the modules the chunks use.
 * A section's script (`registry` = its chunk-registry.ts, `merge`): adds the modules its sub-chunks use to it.
 */
export function shareInPlugin(shared: readonly string[], registry = path.join(mangaDir, 'shared-registry.ts'), merge = false): esbuild.Plugin {
  const filter = new RegExp(`${path.basename(registry).replace(/[.-]/g, '\\$&')}$`);
  return {
    name: 'tn-share-in',
    setup(b) {
      b.onLoad({ filter }, (a) => {
        if (path.resolve(a.path) !== registry) return undefined;
        return { contents: registryCode(shared, merge), loader: 'js', resolveDir: path.dirname(registry) };
      });
    },
  };
}
