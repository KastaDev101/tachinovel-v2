/**
 * Manhwa › Downloads for Demo Sources: the core's own engine (src/core/manga/downloads.ts) on this device's browser
 * storage, so the queue, the badges, the queue screen and offline reading work in the PC shell exactly like on the
 * phone. Demo pages are data: URLs, so every page goes the "fetched by the core" way (manga.downloads.fill).
 */
import type { MangaChapter as CoreChapter, MangaPage } from '../../core/manga/contract.ts';
import { MangaDownloads, type JsonSlot, type MangaDownloadFolder } from '../../core/manga/downloads.ts';

const STATE = 'tachinovel.v2.manga.demo.downloads';
const SETTINGS = 'tachinovel.v2.manga.demo.downloadSettings';
const FILES = 'tachinovel.v2.manga.demo.downloadFiles';

function slot(key: string): JsonSlot {
  return {
    read: () => {
      try {
        return Promise.resolve(localStorage.getItem(key));
      } catch {
        return Promise.resolve(null);
      }
    },
    write: (text) => {
      try {
        localStorage.setItem(key, text);
      } catch {
        // storage full: the demo forgets
      }
      return Promise.resolve();
    },
  };
}

const toB64 = (text: string): string => {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
};
const fromB64 = (b64: string): string => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));

type Files = Record<string, Record<string, string>>;
let files: Files | null = null;

function allFiles(): Files {
  if (!files) {
    try {
      files = JSON.parse(localStorage.getItem(FILES) ?? '{}') as Files;
    } catch {
      files = {};
    }
  }
  return files;
}

function keepFiles(): void {
  try {
    localStorage.setItem(FILES, JSON.stringify(allFiles()));
  } catch {
    // storage full
  }
}

const folder: MangaDownloadFolder = {
  ids: () => Object.keys(allFiles()),
  size: (id, name) => {
    const f = allFiles()[id]?.[name];
    return f ? Math.floor((f.length * 3) / 4) : 0;
  },
  read: (id, name) => {
    const f = allFiles()[id]?.[name];
    if (!f) return null;
    try {
      return fromB64(f);
    } catch {
      return null;
    }
  },
  readBase64: (id, name) => allFiles()[id]?.[name] ?? null,
  write: (id, name, data, base64) => {
    (allFiles()[id] ??= {})[name] = base64 ? data : toB64(data);
    keepFiles();
  },
  remove: (id) => {
    delete allFiles()[id];
    keepFiles();
  },
};

/** A data: URL's bytes as base64 (demo pages are svg data URLs). */
function dataBytes(url: string): { base64: string; type: string } {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(url);
  if (!m) throw Object.assign(new Error('The demo page is not a data URL'), { code: 'NETWORK' });
  const type = m[1] ?? 'image/svg+xml';
  const body = m[3] ?? '';
  return { type, base64: m[2] ? body : toB64(decodeURIComponent(body)) };
}

let engine: MangaDownloads | null = null;

/** The demo's engine. `pages` answers like manga.pages (locked refused). */
export function demoDownloads(pages: (sourceId: string, key: string, chapter: CoreChapter) => MangaPage[]): MangaDownloads {
  engine ??= new MangaDownloads({
    state: slot(STATE),
    settings: slot(SETTINGS),
    folder,
    now: () => Date.now(),
    log: () => undefined,
    // The demo's pages refuse its locked chapters by their own rule (demo.ts), so the current chapter is the key.
    chapter: (_s, _m, key) => Promise.resolve({ key }),
    pages: (sourceId, manga, chapter) => Promise.resolve(pages(sourceId, manga.key, chapter)),
    image: (_s, url) => Promise.resolve(dataBytes(url)),
    cap: () => Promise.resolve(2),
  });
  return engine;
}

/** Demo reset (Settings › Manhwa › Demo): the saved demo chapters go too. */
export function resetDemoDownloads(): void {
  engine = null;
  files = null;
  try {
    for (const k of [STATE, SETTINGS, FILES]) localStorage.removeItem(k);
  } catch {
    // nothing stored
  }
}
