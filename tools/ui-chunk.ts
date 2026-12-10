/**
 * The UI's lazy scripts: the Manhwa screens (src/ui/manga/entry.ts → www/ui-manga.js) and the Anime screens
 * (src/ui/anime/entry.ts → www/ui-anime.js), so index.html stays in its budget. The page runs one inline script (CSP hash); that script adds this one with createElement, which the
 * CSP's 'strict-dynamic' allows (parser-inserted or injected markup still can't run scripts).
 *
 * Two builds share one copy of every module: the chunk is built first, and each import it makes from outside its
 * own files (preact, signals, v1 components, the shell) becomes `globalThis.__tnShared["<path>"]`; then the main
 * build fills src/ui/manga/shared-registry.ts with exactly those modules (live bindings, __esModule so named and
 * default imports resolve as in ESM).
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
  name: 'manga' | 'anime';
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
}

export const MANGA_CHUNK: UiChunk = { name: 'manga', entry: MANGA_ENTRY, script: MANGA_SCRIPT, dir: mangaDir, mainSide: new Set(['lazy.tsx', 'state.ts', 'shared-registry.ts', 'types.ts']), also: [] };
export const ANIME_CHUNK: UiChunk = {
  name: 'anime',
  entry: ANIME_ENTRY,
  script: ANIME_SCRIPT,
  dir: animeDir,
  mainSide: new Set(['lazy.tsx', 'state.ts', 'section.tsx']),
  // The engine's pure parts (src/core/anime: player rules, subtitle conversion, and the service the demo runs on a
  // browser store) plus the request pacer it uses. Never src/core/anime/js (the adapter host): the demo doesn't
  // evaluate adapters.
  also: [path.join(root, 'src', 'core', 'anime'), path.join(root, 'src', 'core', 'media', 'rate.ts')],
  never: [path.join(root, 'src', 'core', 'anime', 'js')],
};
export const UI_CHUNKS: readonly UiChunk[] = [MANGA_CHUNK, ANIME_CHUNK];

const posix = (p: string): string => p.replace(/\\/g, '/');
const inside = (dir: string, file: string): string | null => {
  const rel = posix(path.relative(dir, file));
  return !rel.startsWith('../') && !path.isAbsolute(rel) && rel !== '..' ? rel : null;
};

/** Whether `file` is compiled into the chunk's script (not shared with the main bundle). Default: the Manhwa one. */
export function inChunk(file: string, chunk: UiChunk = MANGA_CHUNK): boolean {
  const rel = inside(chunk.dir, file);
  if (rel !== null) return !chunk.mainSide.has(rel);
  if (chunk.never?.some((d) => inside(d, file) !== null)) return false;
  return chunk.also.some((d) => inside(d, file) !== null);
}

/** Chunk build: imports leaving the chunk's own files become lookups in the main bundle's registry. */
export function shareOutPlugin(shared: Set<string>, target: string[], chunk: UiChunk = MANGA_CHUNK): esbuild.Plugin {
  const inChunk_ = (f: string): boolean => inChunk(f, chunk);
  return {
    name: 'tn-share-out',
    setup(b) {
      b.onResolve({ filter: /.*/ }, async (a) => {
        if (a.kind === 'entry-point' || (a.pluginData as { tnInner?: boolean } | undefined)?.tnInner || !a.importer || !inChunk_(a.importer)) return undefined;
        const r = await b.resolve(a.path, { kind: a.kind, resolveDir: a.resolveDir, importer: a.importer, pluginData: { tnInner: true } });
        if (r.errors.length) return { errors: r.errors };
        if (r.external || inChunk_(r.path)) return { path: r.path, external: r.external, namespace: r.namespace, ...(r.sideEffects === false ? { sideEffects: false } : {}) };
        if (r.path.endsWith('.css')) return { errors: [{ text: `The ${chunk.name} script imports outside CSS (${r.path}); import it from the main UI instead` }] };
        if (chunk.never?.some((d) => inside(d, r.path) !== null)) return { errors: [{ text: `The ${chunk.name} script may not import ${r.path}` }] };
        const id = posix(path.relative(root, r.path));
        shared.add(id);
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

/** Main build: shared-registry.ts exports nothing but fills globalThis.__tnShared with the modules the chunk uses. */
export function shareInPlugin(shared: readonly string[]): esbuild.Plugin {
  const registry = path.join(mangaDir, 'shared-registry.ts');
  return {
    name: 'tn-share-in',
    setup(b) {
      b.onLoad({ filter: /shared-registry\.ts$/ }, (a) => {
        if (path.resolve(a.path) !== registry) return undefined;
        const imports = shared.map((id, i) => `import * as m${i} from ${JSON.stringify(posix(path.join(root, id)))};`).join('\n');
        const entries = shared.map((id, i) => `${JSON.stringify(id)}: live(m${i})`).join(',\n  ');
        const contents = `${imports}
const live = (m) => {
  const o = { __esModule: true };
  for (const k of Object.keys(m)) Object.defineProperty(o, k, { enumerable: true, get: () => m[k] });
  return o;
};
globalThis.__tnShared = {
  ${entries}
};
export {};
`;
        return { contents, loader: 'js', resolveDir: mangaDir };
      });
    },
  };
}
