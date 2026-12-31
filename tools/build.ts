/**
 * v2 build (esbuild) → www/ (Capacitor webDir; `npx cap copy ios` puts it in ios/App/App/public/).
 *
 *   www/index.html                     UI: v1 UI + v2 shims, CSS/JS inlined, strict CSP (script hash)
 *   www/core/core.js                   core entry for the native JSContext (IIFE, no imports)
 *   www/core/lib/declarative-host.js   lazy: declarative source engine (both flavors)
 *   www/core/lib/plugin-host.js        lazy: v1 LNReader JS plugin host (personal flavor ONLY)
 *   www/core/lib/media-host.js         lazy: Browse › Galleries media adapter host (personal flavor ONLY)
 *   www/core/lib/manga-host.js         lazy: Manhwa source engines, Aidoku WASM + JS adapters (personal flavor ONLY)
 *   www/core/lib/anime-host.js         lazy: the Anime engine (service, adapter host, subtitles) (personal flavor ONLY)
 *   www/core/lib/vault-host.js         lazy: the home server client, sync, uploads and pulls (personal flavor ONLY)
 *   www/ui-manga.js, www/ui-anime.js   lazy UI: the Manhwa and Anime screens (personal flavor ONLY, tools/ui-chunk.ts)
 *   www/ui-{manga,anime}-{more,demo}.js  lazy UI below those: rarely used screens, Demo Sources (tools/ui-chunk.ts)
 *   www/ui-ero-home.js  lazy UI: ERO › Home, Direction A (personal flavor ONLY, tools/ui-chunk.ts)
 *   www/ui-ero-taste.js lazy UI: ERO › Likes: For You row, Your Taste, Liked (personal flavor ONLY)
 *   www/ui-genre-cards.js lazy UI: genre picture cards (Web Novels, series pages, ERO cards' look and pictures)
 *   www/ui-ero-player.js lazy UI: the ERO player's low-res sharpener + the photo viewer (personal flavor ONLY)
 *   www/core/app/plugins/*.js          built-in plugins (personal flavor ONLY) + app/manifest.json
 *   www/build-info.json
 *
 * Usage: node tools/build.ts [--flavor=personal|store] [--ads] [--dev]
 *   default flavor: personal. --ads only valid with store. V1_ROOT=../tachinovel to use live v1 code.
 */
import * as esbuild from 'esbuild';
import { execFileSync, execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { packagesFromInputs, readNotices, reflow } from './third-party.ts';
import { healCorePatches } from './v1-heal.ts';
import { appShellPlugin, corePatches, licensesPatch, PC_NARRATOR_PATCHES, phoneClientPlugin, root, v1AliasPlugin, v1PatchPlugin, v1Root, v1Src } from './v1.ts';
import { ANIME_CHUNK, ANIME_DEMO_CHUNK, ANIME_DEMO_ENGINE_CHUNK, ERO_HOME_CHUNK, ERO_LISTS_CHUNK, ERO_TASTE_CHUNK, ERO_PLAYER_CHUNK, GENRE_CARDS_CHUNK, INSIGHTS_CHUNK, VAULT_CHUNK, RECS_CHUNK, HEAL_CHUNK, NOVEL_SCREENS_CHUNK, ANIME_MIGRATE_CHUNK, ANIME_MORE_CHUNK, ANIME_PLAYER_CHUNK, ANIME_SCRIPT, MANGA_BROWSE_CHUNK, MANGA_CHUNK, MANGA_DEMO_CHUNK, MANGA_MIGRATE_CHUNK, MANGA_MORE_CHUNK, MANGA_READER_CHUNK, MANGA_SCRIPT, shareInPlugin, shareOutPlugin, SUB_CHUNKS, VOICE_LAB_CHUNK, inChunk, type UiChunk } from './ui-chunk.ts';
import { audioPatches } from './v1-audio.ts';
import { tabPatches } from './v1-tabs.ts';
import { chapterViewPatches } from './v1-chapter-view.ts';
import { genreCardPatches } from './v1-genre-cards.ts';
import { a11yPatches } from './v1-a11y.ts';
import { addToCorePatches, addToPatches } from './v1-add-to.ts';
import { novelDownloadsPatches } from './v1-novel-downloads.ts';
import { novelDownloadPoolPatches, novelSiteRequestPatches } from './v1-novel-download-pool.ts';
import { otaPatches } from './v1-ota.ts';
import { signingPatches } from './v1-signing.ts';
import { backupPatches } from './v1-backup.ts';
import { qaPatches } from './v1-qa.ts';
import { shellPatches } from './v1-shell.ts';
import { immersivePatches } from './v1-immersive.ts';
import { wordingPatches } from './v1-wording.ts';
import { designCorePatches, designPatches } from './v1-design.ts';
import { tileCoverPatches } from './v1-tile-covers.ts';
import { novelBrowseCorePatches, novelBrowsePatches } from './v1-novel-browse.ts';
import { novelDiscoveryCorePatches, novelDiscoveryPatches } from './v1-novel-discovery.ts';
import { recsCorePatches, recsPatches } from './v1-recs.ts';

export type Flavor = 'personal' | 'store';

export interface BuildOptions {
  flavor: Flavor;
  ads: boolean;
  dev: boolean;
  outDir: string;
}

/** Same targets for UI and core: iOS 17 is the deployment target (ios/App, docs/architecture.md). */
const UI_TARGET = ['es2022', 'safari17'];
const CORE_TARGET = ['es2022', 'safari17'];

const BUDGETS_KB: Record<string, number> = {
  // 700 → 720 (2026-10-07, voice-import): main was at 697 KB (personal flavor) and imported voices add 7.5 KB to
  // the personal flavor only (the store flavor compiles them out). Raise on purpose, with the reason in the PR.
  // 720 → 740 (2026-10-07, natural-delivery): the Voice Lab samples run the delivery director in the UI
  // (src/core/narration/delivery.ts, ~8 KB) so they sound like Listen; the settings screen for it comes next.
  // 740 → 760 (2026-10-07, narrator-moods): Settings › Voices rebuilt around the Narrator (who reads, its settings,
  // Kokoro's three backups, sub-pages) plus the Voice Lab scene-reading test; Kasta asked for the cleanup.
  // 760 → 770 (2026-10-12, nephis-studio): the raw text form (src/core/narration/raw-text.ts, ~5.7 KB) runs in the
  // UI's speech script so a pack can read the text as written (lab Q1: 0 vs 6 of 147 last words lost).
  // 770 → 780 (2026-10-13, pack-picker): Settings › Voices › Voice packs (src/ui/native/voice-packs.ts, ~5.4 KB),
  // several Nephis packs side by side; main was at 767.7 KB.
  // 780 → 800 (2026-10-13, narration-follow): the reader follows the narration and jumps to the spoken sentence
  // back in the app after CarPlay / a locked phone (src/ui/native/narration-follow.ts + overlay, ~8 KB); 786.7 KB.
  // 800 → 815 (2026-10-14, name-pronunciations): "Pronounce" on a selected name in the reader and its panel
  // (src/ui/native/pronounce-ui.ts, ~8 KB) and stress respellings for every engine (user-pronunciations.ts, ~5 KB).
  // 815 → 825 (2026-10-16, cleanup 2): the Backup Voice list is reachable again (its Kokoro voice list, Your Mixes and
  // the mixer from it were tree-shaken while unlinked) and Download Her Voice is inline with its progress (~7 KB);
  // the shared panel kit (src/ui/native/panel.ts) replaced the two labs' own dark stylesheets (-4 KB). Personal
  // flavor 819.5 KB, store 811.7 KB.
  // Removals (2026-10-16: Nano/NeuTTS, .tnvoice import, the Kokoro Voice Lab, the PC narrator and v1's Listen in the Car
  // screen, stubbed in tools/v1.ts): personal 820.3 → 784.4 KB, store 812.4 → 782.9 KB. The budget stays for the audio
  // download screens next.
  // 825 → 850 (2026-12-09): Browse › Galleries (media/media-ui.ts: grids, preview, player, photo viewer, ~25 KB).
  // 850 → 880 (2026-12-09): Galleries filters sheet, universal search, genre merge/split, Sign In (~11 KB).
  'index.html': 1125, // 2026-12-31: + Web Novels Popular See All, Popular in <genre> rows, Hide Machine-Translated Sources (1116.7 KB); 2026-12-14: + download phases, stall-free X pacing, Retry All (1102.9 KB); 2026-12-10 (b): + auto-continue lists, back to top, fit/fill, video rescue, download queue (1017 KB); 2026-12-10: + Enhance downloads, account bookmarks/sync, tile downloads, rotation hold (963 KB); 2026-12-09: + ERO tab, genre categories, own video controls, no-share guard; + history, downloads, hide, reels (910 KB)
  // The Manhwa screens, loaded on first use (tools/ui-chunk.ts), 2026-12-10.
  // Kept at 160 after the split below (2026-12-10: 159.7 → 113.3 KB): the headroom is for new Manhwa screens.
  [MANGA_SCRIPT]: 160,
  // Below ui-manga.js (2026-12-10 split, tools/ui-chunk.ts), each loaded on first use:
  // Manhwa › More › Downloads, Manhwa Settings (+ Sources, download settings), Categories, For You (20.9 KB).
  // 30 → 34 (2026-12-11): + the series page's Add to Library / Edit Categories picker (categories.tsx, ~2.3 KB); 30.9 KB.
  // 34 → 40 (2026-12-11, library gaps): + Manhwa › New Chapters by day (new-chapters.tsx, ~5 KB: swipe read/download,
  // long-press menu, Mark All Read) and the Other Sources sheet's Search All Sources row. Split cost more than it saved.
  // 40 → 46 (2026-12-12): + Settings › Manhwa › Browse Tabs (browse-tabs-settings.tsx: a row per tab, a switch per
  // source); 42.7 KB.
  [MANGA_MORE_CHUNK.script]: 46,
  // Manhwa › Migrate (2026-12-10): one series, a library selection or a whole source to other sources, with the
  // shared search-and-pick screens (src/ui/migrate); its own script so ui-manga-more.js keeps its budget.
  [MANGA_MIGRATE_CHUNK.script]: 30,
  // Manhwa › Browse, layout C (2026-12-10): group pills, the discovery home per group, the endless grid; fetched as
  // soon as Manhwa opens.
  // 30 → 64 (2026-12-11): + search, a genre's grid and the merged-grid engine they share with Browse (discover.tsx,
  // rows, taste, genre checks), moved out of ui-manga.js (−~26 KB there), + the chapter-count filter's bar and sheet.
  // 64 → 70 (2026-12-12): + Browse's Sources row and Sources › See All like ERO › Home's (sources-list.tsx and the
  // shared src/ui/discover/sources.tsx); 66.2 KB.
  [MANGA_BROWSE_CHUNK.script]: 70,
  // Demo Sources: the made-up sources and the download engine the demo runs (src/core/manga/downloads.ts; 31.5 KB).
  // 40 → 42 (2026-12-17): downloads.ts gained the home server's doneChapters() + adopt() (src/core/vault); 40.4 KB.
  [MANGA_DEMO_CHUNK.script]: 42,
  // The Manhwa reader (2026-12-11): the reader screen, page images, crop scan, auto-scroll and the image relay address,
  // moved out of ui-manga.js (161.2 KB, over its budget); fetched when the page is idle once ui-manga.js runs.
  [MANGA_READER_CHUNK.script]: 48,
  // The Anime screens and the web fallback player, loaded on first use (tools/ui-chunk.ts), 2026-12-10.
  // 160 → 180 (2026-12-10, anime downloads): the Downloads tab, the episode download buttons and the queue
  // (src/ui/anime/downloads*.ts + src/core/anime/downloads.ts, which the demo runs; ~22 KB); 171.9 KB.
  // Kept at 180 after the split below (2026-12-10: 178.1 → 122.5 KB): the headroom is for new Anime screens.
  [ANIME_SCRIPT]: 180,
  // Below ui-anime.js (2026-12-10 split), each loaded on first use: Anime › Downloads and Settings › Anime (16.5 KB).
  // 25 → 32 (2026-12-11, user-made anime lists): + Anime › Lists and the series page's list picker (lists-manage.tsx); 28.0 KB.
  [ANIME_MORE_CHUNK.script]: 32,
  // Anime › Migrate (2026-12-10): the same shared screens (src/ui/migrate) with the Anime side.
  [ANIME_MIGRATE_CHUNK.script]: 30,
  // The page's own anime player (2026-12-11, web-player.tsx: older app, PC test shell, demo): out of ui-anime.js, which
  // was at 179.9/180 KB; on the phone the native player plays.
  [ANIME_PLAYER_CHUNK.script]: 28,
  // The Anime demo: the real engine (src/core/anime/service.ts + downloads.ts, the request pacer) on a browser
  // store and the made-up site (46.8 KB).
  // 60 → 64 (2026-12-11): the engine grew (user-made lists: setLists, list flags in updates and auto-download); 60.6 KB.
  [ANIME_DEMO_CHUNK.script]: 64,
  // The Anime demo's engine (2026-12-11 split: ui-anime-demo.js was 65.4 KB after the adaptive request pacer): the
  // service, its downloads, the pacer and the update rounds; ui-anime-demo.js keeps the made-up site.
  // 60 → 70 (2026-12-12): + the season grouping (core/anime/franchise.ts, ~7 KB) and its wiring in the service. Demo only:
  // the phone's real sources run the engine in the core, never this script.
  [ANIME_DEMO_ENGINE_CHUNK.script]: 70,
  // ERO › Home, Direction A (2026-12-11, src/ui/ero-home): its own script so index.html keeps its budget (31.9 KB).
  [ERO_HOME_CHUNK.script]: 45,
  // ERO › Likes (2026-12-12, src/ui/ero-taste): For You row, Your Taste, Liked; its own script.
  [ERO_TASTE_CHUNK.script]: 16,
  // ERO › Home's See All lists + Settings › ERO › Home Feed (2026-12-12, src/ui/ero-lists): out of ui-ero-home.js.
  [ERO_LISTS_CHUNK.script]: 12,
  // The ERO player's low-res sharpener (2026-12-12, src/ui/ero-player): out of index.html (9.9 KB); + the photo viewer
  // (viewer.ts, 4.6 KB out of index.html, 2026-12-12).
  [ERO_PLAYER_CHUNK.script]: 20,
  // More › Developer and its voice screens (2026-12-11, src/ui/voice-lab, both flavors): out of index.html.
  [VOICE_LAB_CHUNK.script]: 90,
  // Genre picture cards (2026-12-12, src/ui/genre-cards, both flavors): out of index.html.
  [GENRE_CARDS_CHUNK.script]: 20,
  // More › Insights (2026-12-12, src/ui/insights, both flavors): out of index.html (~18 KB).
  [INSIGHTS_CHUNK.script]: 28,
  // Settings › Home Server (2026-12-17, src/ui/vault, personal flavor): out of index.html.
  [VAULT_CHUNK.script]: 16,
  // Top Rated lists + More Like This (2026-12-31, src/ui/recs, personal flavor): rows, ranked grid, source matching.
  [RECS_CHUNK.script]: 40,
  // Self-healing sources + Settings › Fixed for You (2026-12-31, src/ui/heal, both flavors): loaded after launch.
  [HEAL_CHUNK.script]: 40,
  [NOVEL_SCREENS_CHUNK.script]: 24,
  'core/core.js': 900,
  'core/lib/declarative-host.js': 700,
  'core/lib/plugin-host.js': 1200,
  'core/lib/media-host.js': 700,
  // Manhwa engines (2026-12-10): cheerio + AES like media-host, plus the Aidoku host and inflate.
  'core/lib/manga-host.js': 760,
  // Anime engine (2026-12-10): cheerio + AES like media-host, the anime service and subtitle conversion.
  'core/lib/anime-host.js': 700,
  // Home server (2026-12-17, src/core/vault): pairing, sync, uploads, chapter packs; loaded only once paired.
  'core/lib/vault-host.js': 60,
};

export interface BuildInfo {
  version: string;
  hash: string;
  time: string;
  flavor: Flavor;
  ads: boolean;
  v1: { root: string; hash: string };
  /**
   * Fingerprint of the code this build is made from (git blob ids of src/, vendor/, tools/ and the package files, the
   * working tree's own for changed files): equal = the same code, whatever the build time. Web updates use it so a CI
   * app file and a PC web update made from the same code don't update each other (src/core/ota/ota.ts). Missing
   * without git.
   */
  sourceId?: string;
}

function git(cwd: string, args: string): string {
  try {
    return execSync(`git ${args}`, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
}

export function buildInfo(opts: BuildOptions): BuildInfo {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
  let hash = git(root, 'rev-parse --short HEAD') || 'nogit';
  if (git(root, 'status --porcelain')) hash += '-dirty';
  const v1 = v1Root();
  let v1Hash: string;
  const vendoredNote = path.join(v1, 'VENDORED.md');
  if (existsSync(vendoredNote)) v1Hash = /commit:\s*([0-9a-f]{7,40})/i.exec(readFileSync(vendoredNote, 'utf8'))?.[1]?.slice(0, 7) ?? 'vendored';
  else v1Hash = git(v1, 'rev-parse --short HEAD') + (git(v1, 'status --porcelain') ? '-dirty' : '');
  const sourceId = sourceFingerprint();
  return {
    version: pkg.version,
    hash,
    time: new Date().toISOString(),
    flavor: opts.flavor,
    ads: opts.ads,
    v1: { root: path.relative(root, v1) || '.', hash: v1Hash },
    ...(sourceId ? { sourceId } : {}),
  };
}

const SOURCE_PATHS = ['src', 'vendor', 'tools', 'package.json', 'package-lock.json'];

/** `BuildInfo.sourceId`: sha256 over "<path> <blob id>" of every build input; read-only git (hash-object without -w). */
export function sourceFingerprint(cwd: string = root): string | undefined {
  const run = (args: string[], input?: string): string | null => {
    try {
      return execFileSync('git', args, { cwd, input, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 64 << 20, windowsHide: true }).toString();
    } catch {
      return null;
    }
  };
  const staged = run(['ls-files', '-s', '-z', '--', ...SOURCE_PATHS]);
  const changes = run(['status', '--porcelain=v1', '-z', '-uall', '--', ...SOURCE_PATHS]);
  if (staged === null || changes === null) return undefined;
  const blobs = new Map<string, string>();
  for (const entry of staged.split('\0')) {
    const m = /^\d+ ([0-9a-f]{40,64}) \d\t(.+)$/.exec(entry);
    if (m) blobs.set(m[2] as string, m[1] as string);
  }
  // Changed, added and untracked files: the blob id git would give the working copy (line endings normalized like a
  // commit would); deleted ones drop out.
  const fields = changes.split('\0');
  const dirty: string[] = [];
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i] as string;
    if (f.length < 4) continue;
    const code = f.slice(0, 2);
    const file = f.slice(3);
    if (code[0] === 'R' || code[0] === 'C') i++; // the next field is the old name
    if (code.includes('D')) blobs.delete(file);
    else dirty.push(file);
  }
  if (dirty.length) {
    const ids = run(['hash-object', '--stdin-paths'], dirty.join('\n') + '\n');
    if (ids === null) return undefined;
    const lines = ids.trim().split(/\r?\n/);
    dirty.forEach((file, i) => blobs.set(file, lines[i] ?? ''));
  }
  const text = [...blobs.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([p, id]) => `${p} ${id}`).join('\n');
  return createHash('sha256').update(text).digest('hex').slice(0, 24);
}

function defines(info: BuildInfo, dev: boolean): Record<string, string> {
  return {
    __BUILD_VERSION__: JSON.stringify(info.version),
    __BUILD_HASH__: JSON.stringify(info.hash),
    __BUILD_TIME__: JSON.stringify(info.time),
    __BUILD_SOURCE__: JSON.stringify(info.sourceId ?? ''),
    __DEV_BUILD__: dev ? 'true' : 'false',
    __FLAVOR__: JSON.stringify(info.flavor),
    __ADS__: info.ads ? 'true' : 'false',
  };
}

function replaceMarker(template: string, marker: string, value: string): string {
  if (!template.includes(marker)) throw new Error(`HTML template is missing ${marker}`);
  return template.replace(marker, () => value);
}

/** Adds the npm packages an esbuild result bundled to `into` (third-party notices check). */
function track(result: esbuild.BuildResult, into?: Set<string>): void {
  if (!into || !result.metafile) return;
  for (const p of packagesFromInputs(Object.keys(result.metafile.inputs))) into.add(p);
}

/**
 * A lazy UI script (tools/ui-chunk.ts: the Manhwa or Anime screens, or a sub-chunk below them): its code, the
 * main-bundle modules it uses, and (sub-chunk) the modules it uses from its section's script. `provide`: a section
 * script's modules its sub-chunks use (registered in its chunk-registry.ts).
 */
async function buildUiChunk(chunk: UiChunk, info: BuildInfo, opts: BuildOptions, packages?: Set<string>, provide: readonly string[] = []): Promise<{ js: string; shared: string[]; fromParent: string[] }> {
  const shared = new Set<string>();
  const fromParent = new Set<string>();
  const result = await esbuild.build({
    metafile: true,
    entryPoints: [chunk.entry],
    bundle: true,
    write: false,
    outdir: path.join(root, '.cache', `ui-${chunk.name}`),
    format: 'iife',
    platform: 'browser',
    target: UI_TARGET,
    minify: !opts.dev,
    legalComments: 'eof',
    define: defines(info, opts.dev),
    loader: { '.svg': 'text', '.png': 'dataurl', '.woff2': 'dataurl' },
    plugins: [
      ...(chunk.registry ? [shareInPlugin(provide, chunk.registry, true)] : []),
      shareOutPlugin(shared, UI_TARGET, chunk, chunk.parent ? fromParent : undefined),
      v1AliasPlugin(),
      phoneClientPlugin(),
    ],
    jsx: 'automatic',
    jsxImportSource: 'preact',
    logLevel: 'silent',
  });
  track(result, packages);
  const js = result.outputFiles.find((f) => f.path.endsWith('.js'))?.text ?? '';
  return { js, shared: [...shared].sort(), fromParent: [...fromParent].sort() };
}

/** UI: v1's index.html template + v2 entry, everything inlined, CSP with the script's hash. */
export async function buildUi(info: BuildInfo, opts: BuildOptions, packages?: Set<string>): Promise<string> {
  return (await buildUiFiles(info, opts, packages)).html;
}

/**
 * index.html plus (personal flavor) the lazy UI scripts (`scripts`: www-relative name → code): the Manhwa and Anime
 * screens, which index.html loads on first use, and their sub-chunks, which those load on first use.
 */
export async function buildUiFiles(info: BuildInfo, opts: BuildOptions, packages?: Set<string>): Promise<{ html: string; scripts: Record<string, string> }> {
  const personal = opts.flavor === 'personal';
  // Sub-chunks first: their sections' scripts register what they take from them.
  const subs = personal ? await Promise.all(SUB_CHUNKS.map(async (c) => ({ c, built: await buildUiChunk(c, info, opts, packages) }))) : [];
  const provide = (parent: UiChunk): string[] => [...new Set(subs.filter((s) => s.c.parent === parent).flatMap((s) => s.built.fromParent))].sort();
  const chunk = personal ? await buildUiChunk(MANGA_CHUNK, info, opts, packages, provide(MANGA_CHUNK)) : undefined;
  const animeChunk = personal ? await buildUiChunk(ANIME_CHUNK, info, opts, packages, provide(ANIME_CHUNK)) : undefined;
  const eroHomeChunk = personal ? await buildUiChunk(ERO_HOME_CHUNK, info, opts, packages) : undefined;
  const eroTasteChunk = personal ? await buildUiChunk(ERO_TASTE_CHUNK, info, opts, packages) : undefined;
  const eroListsChunk = personal ? await buildUiChunk(ERO_LISTS_CHUNK, info, opts, packages) : undefined;
  const eroPlayerChunk = personal ? await buildUiChunk(ERO_PLAYER_CHUNK, info, opts, packages) : undefined;
  const vaultChunk = personal ? await buildUiChunk(VAULT_CHUNK, info, opts, packages) : undefined;
  const recsChunk = personal ? await buildUiChunk(RECS_CHUNK, info, opts, packages) : undefined;
  // Both flavors: the Developer screens (the store flavor has them too).
  const voiceLabChunk = await buildUiChunk(VOICE_LAB_CHUNK, info, opts, packages);
  const genreCardsChunk = await buildUiChunk(GENRE_CARDS_CHUNK, info, opts, packages);
  const insightsChunk = await buildUiChunk(INSIGHTS_CHUNK, info, opts, packages);
  const healChunk = await buildUiChunk(HEAL_CHUNK, info, opts, packages);
  const novelScreensChunk = await buildUiChunk(NOVEL_SCREENS_CHUNK, info, opts, packages);
  // One registry serves every script: the main-bundle modules any of them uses.
  const sharedAll = [...new Set([...(chunk?.shared ?? []), ...(animeChunk?.shared ?? []), ...(eroHomeChunk?.shared ?? []), ...(eroTasteChunk?.shared ?? []), ...(eroListsChunk?.shared ?? []), ...(eroPlayerChunk?.shared ?? []), ...(vaultChunk?.shared ?? []), ...(recsChunk?.shared ?? []), ...voiceLabChunk.shared, ...genreCardsChunk.shared, ...insightsChunk.shared, ...healChunk.shared, ...novelScreensChunk.shared, ...subs.flatMap((s) => s.built.shared)])].sort();
  const template = readFileSync(path.join(v1Src(), 'ui', 'index.html'), 'utf8');
  const licenses = readNotices().map(({ name, license, text }) => ({ name, license, text: reflow(text) }));
  const result = await esbuild.build({
    metafile: true,
    entryPoints: [path.join(root, 'src', 'ui', 'main.ts')],
    bundle: true,
    write: false,
    outdir: path.join(root, '.cache', 'ui'),
    format: 'iife',
    platform: 'browser',
    target: UI_TARGET,
    minify: !opts.dev,
    legalComments: 'eof',
    define: defines(info, opts.dev),
    loader: { '.svg': 'text', '.png': 'dataurl', '.woff2': 'dataurl' },
    plugins: [
      v1AliasPlugin(),
      phoneClientPlugin(),
      appShellPlugin(),
      shareInPlugin(sharedAll),
      v1PatchPlugin([licensesPatch(licenses), ...wordingPatches(), ...PC_NARRATOR_PATCHES, ...qaPatches(), ...shellPatches(), ...immersivePatches(), ...audioPatches(), ...tabPatches(), ...chapterViewPatches(), ...a11yPatches(), ...addToPatches(), ...novelDownloadsPatches(), ...designPatches(), ...genreCardPatches(), ...tileCoverPatches(), ...novelBrowsePatches(), ...novelDiscoveryPatches(), ...(opts.flavor === 'personal' ? [...otaPatches(), ...signingPatches(), ...backupPatches(), ...recsPatches()] : [])]),
    ],
    jsx: 'automatic',
    jsxImportSource: 'preact',
    logLevel: 'silent',
  });
  track(result, packages);
  // UI_SIZES=1: what index.html's script is made of (largest inputs first), for moving screens out to lazy scripts.
  if (process.env.UI_SIZES) {
    const out = Object.values(result.metafile.outputs).find((o) => o.entryPoint);
    const rows = Object.entries(out?.inputs ?? {}).map(([f, v]) => [f, v.bytesInOutput] as const).sort((x, y) => y[1] - x[1]);
    writeFileSync(path.join(root, '.cache', 'ui-sizes.txt'), rows.map(([f, n]) => `${(n / 1024).toFixed(1).padStart(7)} KB  ${f}`).join('\n'));
  }
  // A file compiled into the voice-lab script must not also end up in index.html (a second copy, no size saved).
  const twice = Object.keys(result.metafile.inputs).filter((f) => inChunk(path.resolve(root, f), VOICE_LAB_CHUNK));
  if (twice.length) throw new Error(`index.html imports files of ${VOICE_LAB_CHUNK.script} (open them through src/ui/voice-lab/lazy.ts): ${twice.join(', ')}`);
  const twiceGenre = Object.keys(result.metafile.inputs).filter((f) => inChunk(path.resolve(root, f), GENRE_CARDS_CHUNK));
  if (twiceGenre.length) throw new Error(`index.html imports files of ${GENRE_CARDS_CHUNK.script} (draw them through src/ui/genre-cards/lazy.tsx): ${twiceGenre.join(', ')}`);
  const twiceInsights = Object.keys(result.metafile.inputs).filter((f) => inChunk(path.resolve(root, f), INSIGHTS_CHUNK));
  if (twiceInsights.length) throw new Error(`index.html imports files of ${INSIGHTS_CHUNK.script} (open them through src/ui/insights/lazy.tsx): ${twiceInsights.join(', ')}`);
  const twiceVault = Object.keys(result.metafile.inputs).filter((f) => inChunk(path.resolve(root, f), VAULT_CHUNK));
  if (twiceVault.length) throw new Error(`index.html imports files of ${VAULT_CHUNK.script} (open them through src/ui/vault/lazy.tsx): ${twiceVault.join(', ')}`);
  const twiceRecs = Object.keys(result.metafile.inputs).filter((f) => inChunk(path.resolve(root, f), RECS_CHUNK));
  if (twiceRecs.length) throw new Error(`index.html imports files of ${RECS_CHUNK.script} (draw them through src/ui/recs/lazy.tsx): ${twiceRecs.join(', ')}`);
  const twiceHeal = Object.keys(result.metafile.inputs).filter((f) => inChunk(path.resolve(root, f), HEAL_CHUNK));
  if (twiceHeal.length) throw new Error(`index.html imports files of ${HEAL_CHUNK.script} (open them through src/ui/heal/lazy.tsx or state.ts): ${twiceHeal.join(', ')}`);
  const twiceNovelScreens = Object.keys(result.metafile.inputs).filter((f) => inChunk(path.resolve(root, f), NOVEL_SCREENS_CHUNK));
  if (twiceNovelScreens.length) throw new Error(`index.html imports files of ${NOVEL_SCREENS_CHUNK.script} (open the screens through src/ui/novel-screens/lazy.tsx): ${twiceNovelScreens.join(', ')}`);
  const js = result.outputFiles.find((f) => f.path.endsWith('.js'))?.text ?? '';
  const css = result.outputFiles.find((f) => f.path.endsWith('.css'))?.text ?? '';
  const safeJs = js.replace(/<\/script/gi, '<\\/script');
  const scriptHash = createHash('sha256').update(safeJs, 'utf8').digest('base64');
  // Capacitor's native bridge is injected as a WKUserScript (not subject to page CSP) and talks over
  // WKScriptMessageHandler, so the page needs no connect-src at all: the UI never fetches.
  const csp = [
    "default-src 'none'",
    // 'strict-dynamic': the hashed script may add the Manhwa script (ui-manga.js) with createElement, and that script
    // its sub-chunks (ui-manga-more.js…) the same way (trust passes to scripts a trusted script adds); markup can't.
    // Both flavors since 2026-12-11: the Developer screens are a script of their own (ui-voice-lab.js).
    `script-src 'sha256-${scriptHash}' 'strict-dynamic'`,
    "style-src 'unsafe-inline'",
    // capacitor://localhost serves local covers (covers/<file>, routed by TachiRouter.swift). Personal flavor: anime
    // covers whose host wants headers load through the tnvid: relay (GalleryVideoProxy.swift); manga pages and
    // tile-sized covers through the tnimg: relay (MangaImageProxy.swift; without it WebKit refuses every tnimg load).
    opts.flavor === 'personal' ? "img-src 'self' data: blob: https: http: capacitor: tnvid: tnimg:" : "img-src 'self' data: blob: https: http: capacitor:",
    'font-src data:',
    "connect-src 'none'",
    // Browse › Galleries plays https video (HLS/MP4) in <video> (personal flavor only), downloads via tnfile:
    // (GalleryLocalFiles.swift); the store flavor plays none.
    opts.flavor === 'personal' ? 'media-src https: blob: tnvid: tnfile:' : "media-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  let html = replaceMarker(template, '<!--inject:csp-->', `<meta http-equiv="Content-Security-Policy" content="${csp}">`);
  html = replaceMarker(html, '<!--inject:css-->', `<style>${css}</style>`);
  html = replaceMarker(html, '<!--inject:js-->', `<script>${safeJs}</script>`);
  const scripts: Record<string, string> = {};
  if (chunk) scripts[MANGA_SCRIPT] = chunk.js;
  if (animeChunk) scripts[ANIME_SCRIPT] = animeChunk.js;
  if (eroHomeChunk) scripts[ERO_HOME_CHUNK.script] = eroHomeChunk.js;
  if (eroTasteChunk) scripts[ERO_TASTE_CHUNK.script] = eroTasteChunk.js;
  if (eroListsChunk) scripts[ERO_LISTS_CHUNK.script] = eroListsChunk.js;
  if (eroPlayerChunk) scripts[ERO_PLAYER_CHUNK.script] = eroPlayerChunk.js;
  if (vaultChunk) scripts[VAULT_CHUNK.script] = vaultChunk.js;
  if (recsChunk) scripts[RECS_CHUNK.script] = recsChunk.js;
  scripts[VOICE_LAB_CHUNK.script] = voiceLabChunk.js;
  scripts[GENRE_CARDS_CHUNK.script] = genreCardsChunk.js;
  scripts[INSIGHTS_CHUNK.script] = insightsChunk.js;
  scripts[HEAL_CHUNK.script] = healChunk.js;
  scripts[NOVEL_SCREENS_CHUNK.script] = novelScreensChunk.js;
  for (const s of subs) scripts[s.c.script] = s.built.js;
  return { html, scripts };
}

/** Core entry: one IIFE for JSContext.evaluateScript. No module syntax may survive. */
export async function buildCore(info: BuildInfo, opts: BuildOptions, packages?: Set<string>): Promise<string> {
  const result = await esbuild.build({
    metafile: true,
    entryPoints: [path.join(root, 'src', 'core', 'main.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    target: CORE_TARGET,
    // Whitespace + syntax minify only: identifiers stay readable (with keepNames) so core error stacks still name
    // the function. Cut core.js ~25-35 % and its JSContext parse time; it was at the 900 KB budget (2026-12-10).
    minify: false,
    minifyWhitespace: !opts.dev,
    minifySyntax: !opts.dev,
    keepNames: true,
    legalComments: 'eof',
    define: defines(info, opts.dev),
    plugins: [v1AliasPlugin(), v1PatchPlugin([...corePatches(opts.flavor), ...designCorePatches(), ...addToCorePatches(), ...novelBrowseCorePatches(), ...novelDiscoveryCorePatches(), ...recsCorePatches(), ...novelDownloadPoolPatches(), ...novelSiteRequestPatches(), ...healCorePatches()])],
    logLevel: 'silent',
  });
  track(result, packages);
  const code = result.outputFiles[0]?.text ?? '';
  if (/^\s*(export|import)\s[^(]/m.test(code)) throw new Error('core.js must not contain top-level import/export');
  return `// TachiNovel core ${info.version} (${info.hash}, ${info.flavor}) built ${info.time}. Generated; see src/core.\n${code}`;
}

/** Lazy CommonJS module (loaded through __native.bundle.loadModule). */
export async function buildLazy(entry: string, info: BuildInfo, opts: BuildOptions, packages?: Set<string>): Promise<string> {
  const result = await esbuild.build({
    metafile: true,
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    target: CORE_TARGET,
    minify: !opts.dev,
    keepNames: true,
    legalComments: 'eof',
    define: defines(info, opts.dev),
    plugins: [v1AliasPlugin()],
    logLevel: 'silent',
  });
  track(result, packages);
  return result.outputFiles[0]?.text ?? '';
}

/** Built-in LNReader-format plugins (v1 plugins/*.ts) → CommonJS, libs left as require() (personal only). */
export async function buildBuiltInPlugin(file: string, info: BuildInfo, opts: BuildOptions): Promise<string> {
  const result = await esbuild.build({
    entryPoints: [file],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    target: ['es2022'],
    external: ['htmlparser2', 'cheerio', 'dayjs', 'urlencode', '@libs/*', '@/*'],
    define: defines(info, opts.dev),
    logLevel: 'silent',
  });
  return result.outputFiles[0]?.text ?? '';
}

interface SizeRow {
  file: string;
  kb: number;
  budgetKB?: number;
}

export function parseArgs(argv: string[]): BuildOptions {
  const flavorArg = argv.find((a) => a.startsWith('--flavor='))?.slice('--flavor='.length) ?? 'personal';
  if (flavorArg !== 'personal' && flavorArg !== 'store') throw new Error(`Unknown flavor "${flavorArg}"`);
  const ads = argv.includes('--ads');
  if (ads && flavorArg !== 'store') throw new Error('--ads is only valid with --flavor=store');
  const outArg = argv.find((a) => a.startsWith('--out='))?.slice('--out='.length);
  return { flavor: flavorArg, ads, dev: argv.includes('--dev'), outDir: outArg ? path.resolve(root, outArg) : path.join(root, 'www') };
}

/**
 * `packages`: the npm packages bundled into www/ (UI, core, lazy libraries); tests/third-party.test.ts
 * checks each has a notice in THIRD_PARTY_NOTICES.md. Built-in plugins keep their libraries external.
 */
export async function buildAll(opts: BuildOptions, fixedInfo?: BuildInfo): Promise<{ info: BuildInfo; sizes: SizeRow[]; packages: string[] }> {
  // `fixedInfo`: Live Reload (tools/dev-phone.ts) keeps one stamp for every rebuild, so core.js only changes when core
  // code does (a UI-only change then reloads the page without restarting the core).
  const info = fixedInfo ?? buildInfo(opts);
  const packages = new Set<string>();
  const out = opts.outDir;
  rmSync(out, { recursive: true, force: true });
  const sizes: SizeRow[] = [];
  const write = (rel: string, contents: string): void => {
    const abs = path.join(out, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, contents);
    sizes.push({ file: rel, kb: Buffer.byteLength(contents) / 1024, ...(BUDGETS_KB[rel] ? { budgetKB: BUDGETS_KB[rel] } : {}) });
  };

  const ui = await buildUiFiles(info, opts, packages);
  write('index.html', ui.html);
  for (const [file, js] of Object.entries(ui.scripts)) write(file, js);
  write('core/core.js', await buildCore(info, opts, packages));
  write('core/lib/declarative-host.js', await buildLazy(path.join(root, 'src', 'core', 'lazy', 'declarative-host.ts'), info, opts, packages));

  if (opts.flavor === 'personal') {
    write('core/lib/plugin-host.js', await buildLazy(path.join(v1Src(), 'script', 'lazy', 'plugin-host.ts'), info, opts, packages));
    write('core/lib/media-host.js', await buildLazy(path.join(root, 'src', 'core', 'lazy', 'media-host.ts'), info, opts, packages));
    write('core/lib/manga-host.js', await buildLazy(path.join(root, 'src', 'core', 'lazy', 'manga-host.ts'), info, opts, packages));
    write('core/lib/anime-host.js', await buildLazy(path.join(root, 'src', 'core', 'lazy', 'anime-host.ts'), info, opts, packages));
    write('core/lib/vault-host.js', await buildLazy(path.join(root, 'src', 'core', 'lazy', 'vault-host.ts'), info, opts, packages));
    const pluginsDir = path.join(v1Root(), 'plugins');
    const names: string[] = [];
    if (existsSync(pluginsDir)) {
      for (const f of readdirSync(pluginsDir).filter((n) => n.endsWith('.ts') && !n.endsWith('.d.ts'))) {
        const name = `${path.basename(f, '.ts')}.js`;
        write(`core/app/plugins/${name}`, await buildBuiltInPlugin(path.join(pluginsDir, f), info, opts));
        names.push(`plugins/${name}`);
      }
    }
    write('core/app/manifest.json', JSON.stringify(names, null, 2));
  }

  writeFileSync(path.join(out, 'build-info.json'), JSON.stringify(info, null, 2));
  return { info, sizes, packages: [...packages].sort() };
}

if (import.meta.main) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const { info, sizes } = await buildAll(opts);
    console.log(`TachiNovel v2 ${info.version} (${info.hash}) flavor=${info.flavor} ads=${info.ads} v1=${info.v1.root}@${info.v1.hash}`);
    let over = false;
    for (const s of sizes) {
      const flag = s.budgetKB !== undefined && s.kb > s.budgetKB ? '  OVER BUDGET' : '';
      if (flag) over = true;
      console.log(`${s.kb.toFixed(1).padStart(8)} KB${s.budgetKB ? ` / ${String(s.budgetKB).padStart(5)} KB` : '         '}  www/${s.file}${flag}`);
    }
    if (over) {
      console.error('Size budget exceeded.');
      process.exit(1);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
