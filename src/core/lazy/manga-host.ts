// Lazy bundle (www/core/lib/manga-host.js, personal flavor only): the Manhwa section's source engines, loaded on first
// use. Aidoku sources (WebAssembly in this JavaScriptCore) and our JS manga adapters (the gallery adapters' sandbox).
// Must stay the first import: installs `atob` where missing, before cheerio's modules initialize.
import '@v1/plugin-host/polyfills/ensure-atob.ts';
import { cbc } from '@noble/ciphers/aes.js';
import { load } from 'cheerio/slim';
import type { MediaDocument, MediaSelection } from '../media/contract.ts';
import type { MediaHostDeps } from '../media/host.ts';
import type { MangaSource } from '../manga/contract.ts';
import { readAidokuPackage, type AidokuPackage } from '../manga/aidoku/package.ts';
import { AidokuSource, type AidokuDeps } from '../manga/aidoku/runner.ts';
import { createJsMangaSource as createJs } from '../manga/js/host.ts';
import { wasmApi } from '../manga/wasm-probe.ts';
import { MangaDownloads, type MangaDownloadsDeps } from '../manga/downloads.ts';
import { adoptImported, applyTachimanga, importTachimanga, readTachimanga } from '../manga/tachimanga.ts';
import { collectBackup, restoreBackup } from '../backup/sections.ts';
import { moveHistory, planMigration } from '../manga/migrate.ts';

export type MangaJsLibDeps = Omit<MediaHostDeps, 'loadHtml' | 'wrapHtml' | 'aesCbcDecrypt'>;

export interface MangaHostLib {
  readAidokuPackage(aix: Uint8Array): AidokuPackage;
  createAidokuSource(pkg: AidokuPackage, deps: Omit<AidokuDeps, 'wasm'>): MangaSource;
  createJsMangaSource(code: string, deps: MangaJsLibDeps, label?: string): MangaSource & { rate?: unknown };
  /** Manhwa › Downloads: the queue engine (manga/downloads.ts), here so core.js stays inside its size budget. */
  createMangaDownloads(deps: MangaDownloadsDeps): MangaDownloads;
  /** Manhwa › More › Import from Tachimanga (manga/tachimanga.ts): read the backup, fold it into the library files. */
  readTachimanga: typeof readTachimanga;
  applyTachimanga: typeof applyTachimanga;
  importTachimanga: typeof importTachimanga;
  adoptImported: typeof adoptImported;
  /** The Manhwa / Anime / ERO parts of backups (backup/sections.ts), here for core.js's size budget. */
  collectBackup: typeof collectBackup;
  restoreBackup: typeof restoreBackup;
  /** Source migration (manga/migrate.ts): the target's reading state and history from the old series'. */
  planMigration: typeof planMigration;
  moveHistory: typeof moveHistory;
}

function createMangaDownloads(deps: MangaDownloadsDeps): MangaDownloads {
  return new MangaDownloads(deps);
}

function createAidokuSource(pkg: AidokuPackage, deps: Omit<AidokuDeps, 'wasm'>): MangaSource {
  const wasm = wasmApi();
  if (!wasm) throw Object.assign(new Error('This iPhone’s JavaScript engine cannot run Aidoku sources (no WebAssembly)'), { code: 'UNSUPPORTED' });
  return new AidokuSource(pkg, { ...deps, wasm });
}

/** createJsMangaSource with this bundle's HTML parser (cheerio) and AES (@noble/ciphers). */
function createJsMangaSource(code: string, deps: MangaJsLibDeps, label?: string): MangaSource & { rate?: unknown } {
  let last: ReturnType<typeof load> | null = null;
  return createJs(
    code,
    {
      ...deps,
      loadHtml: (html) => {
        last = load(html);
        const doc: MediaDocument = last;
        return doc;
      },
      wrapHtml: (el) => {
        const sel: MediaSelection = (last ?? load(''))(el as never);
        return sel;
      },
      aesCbcDecrypt: (key, iv, data) => cbc(key, iv).decrypt(data),
    },
    label,
  );
}

export { readAidokuPackage, createAidokuSource, createJsMangaSource, createMangaDownloads, readTachimanga, applyTachimanga, importTachimanga, adoptImported, collectBackup, restoreBackup, planMigration, moveHistory };
