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
 * section's script (ui-manga-more.js, ui-manga-demo.js, ui-anime-more.js, ui-anime-demo.js), so ui-manga.js and
 * ui-anime.js keep headroom. Same mechanism one level down: the section's script adds the sub-chunk's <script> with
 * createElement (src/ui/shell/lazy-script.tsx; 'strict-dynamic' trusts scripts added by a trusted script). A sub-chunk
 * is built first; its imports from the section's own files become `__tnShared` lookups too, which the section's
 * script registers when it runs (its chunk-registry.ts, filled like shared-registry.ts); its imports from the main
 * bundle go into the main registry. The section's script may not import a sub-chunk's files (build error): it loads
 * them through its lazy loader.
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
export const MANGA_MORE_CHUNK = sub(MANGA_CHUNK, 'manga-more', 'more-entry.ts', ['settings.tsx', 'downloads-screen.tsx', 'sources-settings.tsx', 'categories.tsx', 'also-on-sheet.tsx', 'new-chapters.tsx', '../shell/update-checks.tsx']);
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
  'recent-searches.ts',
  'discover.tsx',
  'genre-grid.ts',
  '../discover/home.tsx',
  '../discover/discover.css',
  '../discover/taste.ts',
  '../discover/cover-hash.ts',
  '../discover/genre-match.ts',
  'count-controls.tsx',
  '../discover/count-bar.tsx',
  '../discover/count-bar.css',
  '../discover/count-sheet.tsx',
  '../discover/count-sheet.css',
  '../discover/count-range.ts',
]);
/** Demo Sources (tests, sweeps, an older core): the fake sources and the download engine the demo runs. */
export const MANGA_DEMO_CHUNK = sub(MANGA_CHUNK, 'manga-demo', 'demo-entry.ts', ['demo.ts', 'demo-downloads.ts', '../../core/manga/downloads.ts', '../../core/manga/download-settings.ts', '../../core/manga/migrate.ts']);
/** Anime › Downloads, Settings › Anime, Lists and the series page's list picker. */
export const ANIME_MORE_CHUNK = sub(ANIME_CHUNK, 'anime-more', 'more-entry.ts', ['settings.tsx', 'settings.css', 'downloads-screen.tsx', 'lists-manage.tsx', 'library-options.tsx', '../shell/update-checks.tsx']);
/** Anime › Migrate (one show or a library selection; src/ui/migrate's screens, like Manhwa's), loaded when it opens. */
export const ANIME_MIGRATE_CHUNK = sub(ANIME_CHUNK, 'anime-migrate', 'migrate-entry.ts', ['migrate.tsx', '../migrate/migrate-screen.tsx', '../migrate/migrate.css', '../migrate/lines.ts']);
/** The Anime demo: the real engine on a browser store (service, its downloads, the request pacer) and the fake site. */
export const ANIME_DEMO_CHUNK = sub(ANIME_CHUNK, 'anime-demo', 'demo-entry.ts', ['demo.ts', '../../core/anime/service.ts', '../../core/anime/downloads.ts', '../../core/anime/wire.ts', '../../core/anime/errors.ts', '../../core/media/rate.ts', '../../core/updates/round-robin.ts', '../../core/updates/skip.ts']);
export const SUB_CHUNKS: readonly UiChunk[] = [MANGA_MORE_CHUNK, MANGA_MIGRATE_CHUNK, MANGA_BROWSE_CHUNK, MANGA_DEMO_CHUNK, ANIME_MORE_CHUNK, ANIME_MIGRATE_CHUNK, ANIME_DEMO_CHUNK];
export const UI_CHUNKS: readonly UiChunk[] = [MANGA_CHUNK, ANIME_CHUNK, ERO_HOME_CHUNK, ...SUB_CHUNKS];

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
        if (other) return { errors: [{ text: `The ${chunk.name} script imports ${r.path}, which is in ${other.script}; load it through its lazy loader (src/ui/shell/lazy-script.tsx)` }] };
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
      b.onLoad({ filter: /.*/, namespace: 'tn-shared' }, (a) => ({ contents: `module.exports = globalThis.__tnShared[${JSON.stringify(a.path.replace(/\?cjs$/, ''))}];`, loader: 'js' }));
      // The chunk's own CSS: a <style> added when the script runs.
      b.onLoad({ filter: /\.css$/ }, async (a) => {
        if (!inChunk_(a.path)) return undefined;
        const css = (await esbuild.transform(readFileSync(a.path, 'utf8'), { loader: 'css', minify: true, target })).code;
        return { contents: `const s = document.createElement('style'); s.dataset.chunk = '${chunk.name}'; s.textContent = ${JSON.stringify(css)}; document.head.appendChild(s);`, loader: 'js' };
      });
    },
  };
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
        const imports = shared.map((id, i) => `import * as m${i} from ${JSON.stringify(posix(path.join(root, id)))};`).join('\n');
        const entries = shared.map((id, i) => `${JSON.stringify(id)}: live(m${i})`).join(',\n  ');
        const contents = `${imports}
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
        return { contents, loader: 'js', resolveDir: path.dirname(registry) };
      });
    },
  };
}
