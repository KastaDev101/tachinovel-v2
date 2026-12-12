/**
 * The Manhwa, Anime and ERO parts of a backup (the `v2.data` block, backup-extras.ts), in the lazy manga-host bundle
 * so core.js stays small. Each section is a copy of that section's own state files (parsed JSON, keyed
 * "<store>/<path>"), plus the screen settings the web view keeps (ui-keys.ts, keyed "ui/<key>"). Downloaded files,
 * download queues, caches and installed source code are never in it.
 *
 * Bookmarks (chapters and episodes) live in the progress files: they travel with them and are unioned on merge.
 *
 * Restore, per section the backup holds (a section it doesn't hold is left alone, e.g. ERO when it was left out):
 *   replace  every file of the section becomes the backup's (files the backup lacks are removed);
 *   merge    current data is kept and the backup's is folded in: lists are unioned (newer wins per item), reads and
 *            watched marks are unioned, the furthest position wins, current settings are kept.
 * The services reload their state afterwards (core.ts).
 */
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { BACKUP_UI_KEYS } from './ui-keys.ts';
import { homeChoices } from '../media/home.ts';
import { mergeTabs } from '../browse-tabs.ts';
import { mergeTaste, TASTE_FILE } from '../media/taste.ts';

/** `app`: app-wide screen settings (ui-keys.ts) and Web Novels' background-check settings, always included. */
export type BackupSection = 'manga' | 'anime' | 'ero' | 'app';
export const BACKUP_SECTIONS: readonly BackupSection[] = ['manga', 'anime', 'ero', 'app'];

/** "synced/<path>" | "local/<path>" → parsed JSON; "ui/<key>" → the localStorage text. */
export type SectionFiles = Record<string, unknown>;

export interface BackupData {
  schemaVersion: 1;
  manga?: SectionFiles;
  anime?: SectionFiles;
  ero?: SectionFiles;
  app?: SectionFiles;
}

export interface BackupStores {
  synced: FileStore;
  local: FileStore;
}

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => !!v && typeof v === 'object' && !Array.isArray(v);
const obj = (v: unknown): J => (isObj(v) ? v : {});
const arr = (v: unknown): J[] => (Array.isArray(v) ? v.filter(isObj) : []);
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

type Merge = (cur: J, bak: J) => J;

/** A record field: keys from both, current wins (or `pick` decides for keys on both sides). */
const rec =
  (field: string, pick?: (c: unknown, b: unknown) => unknown): Merge =>
  (cur, bak) => {
    const c = obj(cur[field]);
    const b = obj(bak[field]);
    const out: J = { ...b, ...c };
    if (pick) for (const k of Object.keys(c)) if (k in b) out[k] = pick(c[k], b[k]);
    return { ...bak, ...cur, [field]: out };
  };

/** A list field: union by key, the newer (`at`) copy wins, newest first, at most `max`. */
const list =
  (field: string, key: (x: J) => string, max: number): Merge =>
  (cur, bak) => {
    const m = new Map<string, J>();
    for (const x of [...arr(bak[field]), ...arr(cur[field])]) {
      const k = key(x);
      const had = m.get(k);
      if (k && (!had || n(x.at) >= n(had.at))) m.set(k, x);
    }
    return { ...bak, ...cur, [field]: [...m.values()].sort((a, b) => n(b.at) - n(a.at)).slice(0, max) };
  };

const keepCurrent: Merge = (cur) => cur;
const flat: Merge = (cur, bak) => ({ ...bak, ...cur });
const refKey = (x: J): string => `${str(x.sourceId)}\u0001${str(x.key)}`;
const postKey = (x: J): string => `${str(x.sourceId)}|${str(obj(x.post).id)}`;

/** Read/watched marks unioned; the newer entry's position. */
const mark = (readField: string) => (c: unknown, b: unknown): unknown => {
  const x = obj(c);
  const y = obj(b);
  const newer = n(y.at) > n(x.at) ? y : x;
  return { ...newer, [readField]: x[readField] === true || y[readField] === true };
};

/** A series' progress: marks per chapter/episode unioned, this device's last one, bookmarks (`books`) unioned. */
const seriesMarks = (inner: string, readField: string, last: string, books?: string) => (c: unknown, b: unknown): unknown => {
  const x = obj(c);
  const y = obj(b);
  const merged = rec(inner, mark(readField))(x, y);
  const marks = books ? [...new Set([...vals(x[books]), ...vals(y[books])])].filter((k) => typeof k === 'string' || typeof k === 'number') : [];
  return { ...merged, ...(x[last] !== undefined ? { [last]: x[last] } : y[last] !== undefined ? { [last]: y[last] } : {}), ...(books && marks.length ? { [books]: marks } : {}) };
};

/** An array value as unknown[] (anything else: empty). */
const vals = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : []);

const mangaLibrary: Merge = (cur, bak) => {
  const out = rec('entries', (c, b) => {
    const x = obj(c);
    const y = obj(b);
    const cats = [...new Set([...vals(x.categories), ...vals(y.categories)])];
    return { ...x, categories: cats, ...(Math.max(n(x.lastReadAt), n(y.lastReadAt)) ? { lastReadAt: Math.max(n(x.lastReadAt), n(y.lastReadAt)) } : {}) };
  })(cur, bak);
  const cats = [...new Set([...vals(cur.categories), ...vals(bak.categories)])];
  return { ...out, categories: cats.filter((c): c is string => typeof c === 'string').slice(0, 50) };
};

/**
 * The anime library: shows by key (this phone's copy wins) and its lists (anime/lists.ts) unioned by id, this phone's
 * order first, then lists only the backup has. A show whose list neither side has gets it back on load
 * (upgradeAnimeLibrary), so a merge never hides a show. Old backups (no lists) merge the same way.
 */
const animeLibrary: Merge = (cur, bak) => {
  const out = rec('entries')(cur, bak);
  const seen = new Set<string>();
  const lists = [...arr(cur.lists), ...arr(bak.lists)].filter((l) => {
    const id = str(l.id);
    return !!id && !seen.has(id) && !!seen.add(id);
  });
  const version = Math.max(n(cur.listsVersion), n(bak.listsVersion));
  return { ...out, ...(lists.length ? { lists: lists.slice(0, 50) } : {}), ...(version ? { listsVersion: version } : {}) };
};

const mediaPrefs: Merge = (cur, bak) => {
  const hid = (x: J): string => `${str(x.kind)}|${str(x.sourceId)}|${str(x.id)}|${x.sourceId ? '' : str(x.name).trim().toLowerCase()}`;
  const m = new Map<string, J>();
  for (const x of [...arr(cur.hidden), ...arr(bak.hidden)]) if (!m.has(hid(x))) m.set(hid(x), x);
  // Settings › ERO › Home Feed per source (home { id: { videos, photos } }; the first format's homeOff / homeOn lists
  // read the same): this phone's choice wins for a source it has one, the backup's fills in the rest.
  const home = { ...homeChoices(bak), ...homeChoices(cur) };
  const { homeOff: _off, homeOn: _on, ...rest } = { ...bak, ...cur };
  return { ...rest, hidden: [...m.values()], ...(Object.keys(home).length ? { home } : {}) };
};

const unionArrays: Merge = rec('items', (c, b) => [...new Set([...vals(c), ...vals(b)])]);
const newestRow: Merge = rec('items', (c, b) => (n(Array.isArray(b) ? b[2] : 0) > n(Array.isArray(c) ? c[2] : 0) ? b : c));

interface Spec {
  store: keyof BackupStores;
  path: string;
  merge: Merge;
}

const SPECS: Record<BackupSection, Spec[]> = {
  manga: [
    { store: 'synced', path: 'manga/library.json', merge: mangaLibrary },
    { store: 'synced', path: 'manga/progress.json', merge: rec('series', seriesMarks('chapters', 'read', 'lastChapterKey', 'bookmarks')) },
    { store: 'synced', path: 'manga/history.json', merge: list('entries', refKey, 300) },
    { store: 'synced', path: 'manga/trial-verdicts.json', merge: rec('verdicts') },
    // Settings › Manhwa › Browse Tabs (browse-tabs.ts): per tab, this phone's change wins for a source, the backup's fill in.
    { store: 'synced', path: 'manga/browse-tabs.json', merge: (cur, bak) => ({ ...bak, ...cur, tabs: mergeTabs(cur.tabs, bak.tabs) }) },
    { store: 'synced', path: 'manga/update-settings.json', merge: keepCurrent },
  ],
  anime: [
    { store: 'synced', path: 'anime/library.json', merge: animeLibrary },
    { store: 'synced', path: 'anime/progress.json', merge: rec('series', seriesMarks('episodes', 'watched', 'last', 'bookmarks')) },
    { store: 'synced', path: 'anime/history.json', merge: list('entries', refKey, 300) },
    { store: 'synced', path: 'anime/prefs.json', merge: rec('series') },
    { store: 'synced', path: 'anime/settings.json', merge: keepCurrent },
    { store: 'synced', path: 'anime/update-settings.json', merge: keepCurrent },
  ],
  ero: [
    { store: 'local', path: 'media/state.json', merge: list('follows', (x) => `${str(x.sourceId)}|${str(obj(x.group).kind)}|${str(obj(x.group).id)}`, 100_000) },
    { store: 'local', path: 'media/saved.json', merge: list('items', postKey, 5000) },
    { store: 'local', path: 'media/history.json', merge: list('items', postKey, 300) },
    { store: 'local', path: 'media/progress.json', merge: newestRow },
    { store: 'local', path: 'media/account-synced.json', merge: unionArrays },
    // ERO Home's visit marks: the later visit wins per source/person (an older backup never brings back "new" posts).
    { store: 'local', path: 'media/seen.json', merge: rec('items', (c, b) => Math.max(n(c), n(b))) },
    { store: 'local', path: 'media/prefs.json', merge: mediaPrefs },
    { store: 'local', path: 'media/genre-aliases.json', merge: flat },
    // Likes + taste signals (taste.ts): likes unioned by post, signals per kind and post (newest kept), removed features unioned.
    { store: 'local', path: TASTE_FILE, merge: (cur, bak) => mergeTaste(cur, bak) as unknown as J },
  ],
  // Settings › Library › Updates: Web Novels' background check (section-updates.ts; v1's own backup doesn't know it).
  app: [{ store: 'synced', path: 'novels/update-settings.json', merge: keepCurrent }],
};

/** Folders whose JSON files (one per source: its own settings) travel with a section; current files win in a merge. */
const DIRS: Record<BackupSection, { store: keyof BackupStores; dir: string }[]> = {
  manga: [{ store: 'local', dir: 'manga/settings' }],
  // Anime adapters keep no settings of their own (anime/storage is adapter scratch space; none writes to it today).
  anime: [],
  ero: [],
  app: [],
};

const SAFE_NAME = /^[A-Za-z0-9._-]{1,120}\.json$/;

async function readJson(store: FileStore, path: string): Promise<J | null> {
  try {
    const t = await store.readText(path);
    const v: unknown = t ? JSON.parse(t) : null;
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

/** The sections' files now. `ui`: the web view's settings as last mirrored (backup-ui.ts). */
export async function collectBackup(stores: BackupStores, opts: { ero: boolean; ui?: Record<string, string> }): Promise<BackupData> {
  const out: BackupData = { schemaVersion: 1 };
  for (const s of BACKUP_SECTIONS) {
    if (s === 'ero' && !opts.ero) continue;
    const files: SectionFiles = {};
    for (const spec of SPECS[s]) {
      const v = await readJson(stores[spec.store], spec.path);
      if (v) files[`${spec.store}/${spec.path}`] = v;
    }
    for (const d of DIRS[s]) {
      for (const name of stores[d.store].list(d.dir).filter((x) => SAFE_NAME.test(x))) {
        const v = await readJson(stores[d.store], `${d.dir}/${name}`);
        if (v) files[`${d.store}/${d.dir}/${name}`] = v;
      }
    }
    for (const k of BACKUP_UI_KEYS[s]) {
      const v = opts.ui?.[k];
      if (typeof v === 'string' && v.length < 200_000) files[`ui/${k}`] = v;
    }
    if (Object.keys(files).length) out[s] = files;
  }
  return out;
}

export interface RestoreResult {
  sections: BackupSection[];
  /** Web view settings to write back (merge: only the ones this device doesn't have; backup-ui.ts decides). */
  ui: Record<string, string>;
}

/** Writes the backup's sections (see the file comment for merge / replace). */
export async function restoreBackup(stores: BackupStores, data: unknown, mode: 'merge' | 'replace'): Promise<RestoreResult> {
  const res: RestoreResult = { sections: [], ui: {} };
  if (!isObj(data) || data.schemaVersion !== 1) return res;
  for (const s of BACKUP_SECTIONS) {
    const files = data[s];
    if (!isObj(files)) continue;
    res.sections.push(s);
    const write = async (store: FileStore, path: string, value: J): Promise<void> => {
      const dir = path.slice(0, path.lastIndexOf('/'));
      if (dir) store.mkdirp(dir);
      await store.writeText(path, JSON.stringify(value));
    };
    for (const spec of SPECS[s]) {
      const store = stores[spec.store];
      const bak = files[`${spec.store}/${spec.path}`];
      if (!isObj(bak)) {
        if (mode === 'replace' && store.exists(spec.path)) store.remove(spec.path);
        continue;
      }
      const cur = mode === 'merge' ? await readJson(store, spec.path) : null;
      await write(store, spec.path, cur ? spec.merge(cur, bak) : bak);
    }
    for (const d of DIRS[s]) {
      const store = stores[d.store];
      for (const [k, v] of Object.entries(files)) {
        const name = k.slice(`${d.store}/${d.dir}/`.length);
        if (!k.startsWith(`${d.store}/${d.dir}/`) || !SAFE_NAME.test(name) || !isObj(v)) continue;
        if (mode === 'merge' && store.exists(`${d.dir}/${name}`)) continue;
        await write(store, `${d.dir}/${name}`, v);
      }
    }
    for (const k of BACKUP_UI_KEYS[s]) {
      const v = files[`ui/${k}`];
      if (typeof v === 'string') res.ui[k] = v;
    }
  }
  return res;
}
