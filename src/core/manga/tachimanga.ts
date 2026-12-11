/**
 * Tachimanga backup import, the part that runs in the lazy manga-host bundle (pure: no files, no network).
 *
 * Format (measured from a real backup, 2026-12-10): `.tmb` = ZIP (ZIP64 sizes, data descriptors) holding `meta.json`
 * and `contents.zip`; `contents.zip` = ZIP holding `tachimanga.db` (SQLite 3, the Suwayomi/Tachidesk schema), the
 * extension JARs and plists (ignored). A picked `contents.zip` or a bare `tachimanga.db` is read too.
 *
 *   readTachimanga(bytes)            -> TachimangaDump: the series it knew (library, read chapters or history), their
 *                                      read / started chapters, categories and history rows
 *   applyTachimanga(state, dump, ..) -> folds a dump into the library / progress / history files (in place) and
 *                                      returns the summary. Re-importing never lowers progress (reads are unioned).
 * The service (manga/service.ts) picks the file, resolves each series to an installed source + key (the packed map
 * `tachimanga-map.json` + the adapter's fromTachimanga) and saves the files.
 */
import { inflateRaw, ZipError } from './zip.ts';
import { SqliteFile, type SqlValue } from './sqlite.ts';
import { utf8Decode } from '../media/host.ts';
import type { MangaChapter, MangaChapterProgress, MangaHistoryEntry, MangaLibraryEntry, MangaProgress, MangaStatus, TachimangaSummary } from './contract.ts';

const MAX_BYTES = 96 * 1024 * 1024;

export interface TmManga {
  id: number;
  /** Tachimanga's source id (64-bit, as a decimal string). */
  source: string;
  url: string;
  title: string;
  cover?: string;
  authors?: string[];
  status?: MangaStatus;
  inLibrary: boolean;
  addedAt?: number;
  realUrl?: string;
  memo?: Record<string, unknown>;
}

export interface TmChapter {
  manga: number;
  id: number;
  url: string;
  name: string;
  /** -1 = none. */
  number: number;
  read: boolean;
  page: number;
  at: number;
}

export interface TachimangaDump {
  manga: TmManga[];
  chapters: TmChapter[];
  categories: { id: number; name: string; order: number }[];
  links: { category: number; manga: number }[];
  history: { manga: number; chapter: number; at: number; chapterName?: string }[];
}

// ---- zip (ZIP64-aware: Tachimanga writes 0xFFFFFFFF sizes with the real ones in the 0x0001 extra field) ----

interface Entry {
  name: string;
  method: number;
  csize: number;
  size: number;
  offset: number;
}

const u16 = (b: Uint8Array, p: number): number => b[p]! | (b[p + 1]! << 8);
const u32 = (b: Uint8Array, p: number): number => (b[p]! | (b[p + 1]! << 8) | (b[p + 2]! << 16) | (b[p + 3]! << 24)) >>> 0;
const u64 = (b: Uint8Array, p: number): number => u32(b, p) + u32(b, p + 4) * 2 ** 32;

export function zipList(zip: Uint8Array): Entry[] {
  let eocd = -1;
  for (let p = zip.length - 22; p >= Math.max(0, zip.length - 22 - 65_535); p--) {
    if (u32(zip, p) === 0x06054b50) {
      eocd = p;
      break;
    }
  }
  if (eocd < 0) throw new ZipError('Not a zip file');
  let count = u16(zip, eocd + 10);
  let p = u32(zip, eocd + 16);
  // ZIP64 end of central directory (via its locator just before the EOCD)
  if ((count === 0xffff || p === 0xffffffff) && eocd >= 20 && u32(zip, eocd - 20) === 0x07064b50) {
    const z = u64(zip, eocd - 12);
    if (z + 56 <= zip.length && u32(zip, z) === 0x06064b50) {
      count = u64(zip, z + 32);
      p = u64(zip, z + 48);
    }
  }
  const out: Entry[] = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > zip.length || u32(zip, p) !== 0x02014b50) throw new ZipError('Bad zip directory');
    const nameLen = u16(zip, p + 28);
    const extraLen = u16(zip, p + 30);
    const e: Entry = { name: utf8Decode(zip.subarray(p + 46, p + 46 + nameLen)), method: u16(zip, p + 10), csize: u32(zip, p + 20), size: u32(zip, p + 24), offset: u32(zip, p + 42) };
    // the 0x0001 extra holds, in this order, only the fields that are 0xFFFFFFFF above
    for (let x = p + 46 + nameLen; x + 4 <= p + 46 + nameLen + extraLen; ) {
      const id = u16(zip, x);
      const len = u16(zip, x + 2);
      if (id === 0x0001) {
        let q = x + 4;
        if (e.size === 0xffffffff) {
          e.size = u64(zip, q);
          q += 8;
        }
        if (e.csize === 0xffffffff) {
          e.csize = u64(zip, q);
          q += 8;
        }
        if (e.offset === 0xffffffff) e.offset = u64(zip, q);
      }
      x += 4 + len;
    }
    if (!e.name.endsWith('/')) out.push(e);
    p += 46 + nameLen + extraLen + u16(zip, p + 32);
  }
  return out;
}

export function zipGet(zip: Uint8Array, e: Entry): Uint8Array {
  if (e.size > MAX_BYTES) throw new ZipError(`${e.name} is too big`);
  const p = e.offset;
  if (p + 30 > zip.length || u32(zip, p) !== 0x04034b50) throw new ZipError('Bad zip entry');
  const start = p + 30 + u16(zip, p + 26) + u16(zip, p + 28);
  const data = zip.subarray(start, start + e.csize);
  if (e.method === 0) return data;
  if (e.method === 8) return inflateRaw(data, e.size, MAX_BYTES);
  throw new ZipError(`${e.name}: compression method ${e.method} is not supported`);
}

const isSqlite = (b: Uint8Array): boolean => b.length > 16 && utf8Decode(b.subarray(0, 15)) === 'SQLite format 3';

/** The tachimanga.db inside a .tmb (or a contents.zip, or the database itself). */
export function findDatabase(bytes: Uint8Array, depth = 0): Uint8Array {
  if (isSqlite(bytes)) return bytes;
  if (depth > 2 || u32(bytes, 0) !== 0x04034b50) throw new ZipError('This is not a Tachimanga backup (.tmb)');
  const entries = zipList(bytes);
  const db = entries.find((e) => /(^|\/)tachimanga\.db$/i.test(e.name)) ?? entries.find((e) => /\.(db|sqlite)$/i.test(e.name));
  if (db) return zipGet(bytes, db);
  const inner = entries.find((e) => /(^|\/)contents\.zip$/i.test(e.name));
  if (inner) return findDatabase(zipGet(bytes, inner), depth + 1);
  throw new ZipError('This backup has no Tachimanga library in it');
}

// ---- the database ----

const num = (v: SqlValue | undefined): number => (typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : 0);
const str = (v: SqlValue | undefined): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
/** Tachimanga keeps seconds; anything that already looks like milliseconds is kept. */
const ms = (v: SqlValue | undefined): number => {
  const n = num(v);
  return n <= 0 ? 0 : n < 100_000_000_000 ? n * 1000 : n;
};
const STATUS: Record<number, MangaStatus> = { 1: 'ongoing', 2: 'completed', 4: 'completed', 5: 'cancelled', 6: 'hiatus' };

export function readTachimanga(bytes: Uint8Array): TachimangaDump {
  const db = new SqliteFile(findDatabase(bytes));
  if (!db.tables().has('manga') || !db.tables().has('chapter')) throw new ZipError('This backup has no Tachimanga library in it');
  // a series counts when it is in the library, has a read chapter or a history row
  const history: TachimangaDump['history'] = [];
  for (const r of db.select('History', ['manga_id', 'last_chapter_id', 'last_read_at', 'last_chapter_name', 'is_delete'])) {
    if (num(r.is_delete) === 1) continue;
    const name = str(r.last_chapter_name);
    history.push({ manga: num(r.manga_id), chapter: num(r.last_chapter_id), at: ms(r.last_read_at), ...(name ? { chapterName: name } : {}) });
  }
  const histChapters = new Set(history.map((h) => h.chapter));
  const chapters: TmChapter[] = [];
  const readSeries = new Set<number>();
  for (const r of db.select('Chapter', ['id', 'manga', 'url', 'name', 'chapter_number', 'read', 'last_page_read', 'last_read_at'])) {
    const read = num(r.read) === 1;
    const page = Math.max(0, Math.floor(num(r.last_page_read)));
    if (!read && page <= 0 && !histChapters.has(num(r.id))) continue;
    const manga = num(r.manga);
    if (read) readSeries.add(manga);
    chapters.push({ manga, id: num(r.id), url: str(r.url), name: str(r.name), number: typeof r.chapter_number === 'number' ? r.chapter_number : -1, read, page, at: ms(r.last_read_at) });
  }
  const histSeries = new Set(history.map((h) => h.manga));
  const manga: TmManga[] = [];
  for (const r of db.select('Manga', ['id', 'source', 'url', 'title', 'thumbnail_url', 'author', 'artist', 'status', 'in_library', 'in_library_at', 'real_url', 'memo'])) {
    const id = num(r.id);
    const inLibrary = num(r.in_library) === 1;
    if (!inLibrary && !readSeries.has(id) && !histSeries.has(id)) continue;
    const authors = [...new Set([str(r.author), str(r.artist)].flatMap((a) => a.split(',')).map((a) => a.trim()).filter(Boolean))].slice(0, 8);
    let memo: Record<string, unknown> | undefined;
    try {
      const m = JSON.parse(str(r.memo) || '{}') as unknown;
      if (m && typeof m === 'object' && !Array.isArray(m) && Object.keys(m).length) memo = m as Record<string, unknown>;
    } catch {
      memo = undefined;
    }
    const cover = str(r.thumbnail_url);
    const status = STATUS[num(r.status)];
    const realUrl = str(r.real_url);
    manga.push({
      id,
      source: str(r.source),
      url: str(r.url),
      title: str(r.title).slice(0, 300),
      inLibrary,
      ...(/^https?:\/\//i.test(cover) ? { cover } : {}),
      ...(authors.length ? { authors } : {}),
      ...(status ? { status } : {}),
      ...(inLibrary && ms(r.in_library_at) ? { addedAt: ms(r.in_library_at) } : {}),
      ...(realUrl ? { realUrl } : {}),
      ...(memo ? { memo } : {}),
    });
  }
  const known = new Set(manga.map((m) => m.id));
  const categories: TachimangaDump['categories'] = [];
  for (const r of db.select('Category', ['id', 'name', 'order', 'is_delete'])) {
    if (num(r.is_delete) === 1 || !str(r.name).trim()) continue;
    categories.push({ id: num(r.id), name: str(r.name).trim(), order: num(r.order) });
  }
  const links: TachimangaDump['links'] = [];
  for (const r of db.select('CategoryManga', ['category', 'manga'])) if (known.has(num(r.manga))) links.push({ category: num(r.category), manga: num(r.manga) });
  return { manga, chapters: chapters.filter((c) => known.has(c.manga)), categories: categories.sort((a, b) => a.order - b.order), links, history: history.filter((h) => known.has(h.manga)) };
}

// ---- folding a dump into our files ----

export interface TmImportState {
  library: { categories: string[]; entries: Record<string, MangaLibraryEntry> };
  progress: { series: Record<string, MangaProgress> };
  history: { entries: MangaHistoryEntry[] };
}

const ref = (sourceId: string, key: string): string => `${sourceId}\u0001${key}`;
const MAX_HISTORY = 300;

/**
 * `match`: Tachimanga manga id → our source + key (missing / null = no installed source or no key: the series is kept
 * under `tm-<their source id>` with its URL, shown as "Source missing" until it is found elsewhere).
 */
export function applyTachimanga(state: TmImportState, dump: TachimangaDump, match: ReadonlyMap<number, { sourceId: string; key: string } | null>, now: number): TachimangaSummary {
  const sum: TachimangaSummary = { imported: 0, matched: 0, unmatched: 0, unmatchedTitles: [], library: 0, chaptersRead: 0, history: 0, categories: 0 };
  const catName = new Map(dump.categories.filter((c) => c.name.toLowerCase() !== 'default').map((c) => [c.id, c.name.slice(0, 40)]));
  for (const c of catName.values()) {
    if (!state.library.categories.includes(c) && state.library.categories.length < 50) {
      state.library.categories.push(c);
      sum.categories++;
    }
  }
  const catsOf = new Map<number, string[]>();
  for (const l of dump.links) {
    const n = catName.get(l.category);
    if (n && state.library.categories.includes(n)) catsOf.set(l.manga, [...(catsOf.get(l.manga) ?? []), n]);
  }
  const chaptersOf = new Map<number, TmChapter[]>();
  for (const c of dump.chapters) chaptersOf.set(c.manga, [...(chaptersOf.get(c.manga) ?? []), c]);
  const chapterById = new Map(dump.chapters.map((c) => [c.id, c]));
  const target = new Map<number, { sourceId: string; key: string }>();

  for (const m of dump.manga) {
    if (!m.url) continue;
    sum.imported++;
    const hit = match.get(m.id);
    const t = hit ?? { sourceId: `tm-${m.source.replace(/[^0-9a-z]/gi, '').slice(0, 40) || 'unknown'}`, key: m.url };
    if (hit) sum.matched++;
    else {
      sum.unmatched++;
      sum.unmatchedTitles.push(m.title || m.url);
    }
    target.set(m.id, t);
    const r = ref(t.sourceId, t.key);
    // progress: reads unioned, the furthest page kept, under Tachimanga's chapter URL (taken over by number later)
    const list = chaptersOf.get(m.id) ?? [];
    let lastAt = 0;
    let lastKey: string | undefined;
    if (list.length) {
      const series = (state.progress.series[r] ??= { chapters: {} });
      for (const c of list) {
        if (!c.url) continue;
        const before = series.chapters[c.url];
        const read = c.read || before?.read === true;
        const p: MangaChapterProgress = {
          read,
          page: read ? 0 : Math.max(c.page, before?.page ?? 0),
          at: Math.max(c.at, before?.at ?? 0) || now,
          ...(c.number >= 0 ? { number: c.number } : before?.number !== undefined ? { number: before.number } : {}),
          ...(before && !before.tm ? {} : { tm: true as const }),
          ...(c.number < 0 && c.name ? { name: c.name.slice(0, 200) } : {}),
        };
        if (c.read && before?.read !== true) sum.chaptersRead++;
        series.chapters[c.url] = p;
        if (p.at >= lastAt) [lastAt, lastKey] = [p.at, c.url];
      }
      if (lastKey && !series.lastChapterKey) series.lastChapterKey = lastKey;
    }
    if (m.inLibrary) {
      const old = state.library.entries[r];
      const cats = [...new Set([...(old?.categories ?? []), ...(catsOf.get(m.id) ?? [])])];
      state.library.entries[r] = {
        ...(old ?? {}),
        sourceId: t.sourceId,
        key: t.key,
        title: old?.title || m.title || m.url,
        ...(old?.cover ?? m.cover ? { cover: old?.cover ?? m.cover } : {}),
        ...(old?.authors ?? m.authors ? { authors: old?.authors ?? m.authors } : {}),
        ...(old?.status ?? m.status ? { status: old?.status ?? m.status } : {}),
        categories: cats,
        addedAt: old?.addedAt ?? m.addedAt ?? now,
        ...(Math.max(old?.lastReadAt ?? 0, lastAt) ? { lastReadAt: Math.max(old?.lastReadAt ?? 0, lastAt) } : {}),
        ...(hit ? {} : { origin: { app: 'tachimanga' as const, source: m.source, url: m.url } }),
      };
      if (!old) sum.library++;
    }
  }

  const byManga = new Map(dump.manga.map((m) => [m.id, m]));
  const rows = [...state.history.entries];
  for (const h of dump.history) {
    const m = byManga.get(h.manga);
    const t = target.get(h.manga);
    const c = chapterById.get(h.chapter);
    if (!m || !t || !c?.url) continue;
    const r = ref(t.sourceId, t.key);
    const at = h.at || c.at;
    const i = rows.findIndex((x) => ref(x.sourceId, x.key) === r);
    if (i >= 0 && rows[i]!.at >= at) continue;
    const row: MangaHistoryEntry = {
      sourceId: t.sourceId,
      key: t.key,
      title: state.library.entries[r]?.title ?? m.title,
      ...(m.cover ? { cover: m.cover } : {}),
      chapterKey: c.url,
      ...((h.chapterName ?? c.name) ? { chapterTitle: (h.chapterName ?? c.name).slice(0, 200) } : {}),
      ...(c.number >= 0 ? { chapterNumber: c.number } : {}),
      page: c.read ? 0 : c.page,
      at,
    };
    if (i >= 0) rows.splice(i, 1);
    else sum.history++;
    rows.push(row);
  }
  state.history.entries = rows.sort((a, b) => b.at - a.at).slice(0, MAX_HISTORY);
  return sum;
}

/**
 * The whole import after the file is picked: read it, match each series (the packed map `tachimanga-map.json`:
 * Tachimanga source id -> our source id; then `resolve`, which asks the adapter: a key, null = not found, undefined =
 * use Tachimanga's URL; a throw = not matched), fold it into `state`. Unmatched series stay as "Source missing".
 */
export async function importTachimanga(
  bytes: Uint8Array,
  mapJson: string | null,
  state: TmImportState,
  now: number,
  resolve: (sourceId: string, ref: { url: string; memo?: Record<string, unknown>; realUrl?: string }) => Promise<string | null | undefined>,
): Promise<TachimangaSummary> {
  const dump = readTachimanga(bytes);
  let map: Record<string, unknown> = {};
  try {
    const m = JSON.parse(mapJson ?? '{}') as { sources?: unknown };
    if (m.sources && typeof m.sources === 'object') map = m.sources as Record<string, unknown>;
  } catch {
    map = {};
  }
  const match = new Map<number, { sourceId: string; key: string } | null>();
  for (const m of dump.manga) {
    const sid = map[m.source];
    if (typeof sid !== 'string') continue;
    try {
      const k = await resolve(sid, { url: m.url, ...(m.memo ? { memo: m.memo } : {}), ...(m.realUrl ? { realUrl: m.realUrl } : {}) });
      match.set(m.id, k === null ? null : { sourceId: sid, key: k ?? m.url });
    } catch {
      match.set(m.id, null);
    }
  }
  return applyTachimanga(state, dump, match, now);
}

/**
 * Reads brought in from Tachimanga sit under its chapter URLs (tm: true). The first chapter list that lacks such a key
 * hands each one to the chapter with the same number (else the same name); true when something moved.
 */
export function adoptImported(prog: MangaProgress, list: MangaChapter[]): boolean {
  const keys = new Set(list.map((c) => c.key));
  const loose = Object.entries(prog.chapters).filter(([k, p]) => p.tm && !keys.has(k));
  if (!loose.length) return false;
  const byNum = new Map<number, string>();
  const byName = new Map<string, string>();
  for (const [k, p] of loose) {
    if (p.number !== undefined) byNum.set(p.number, k);
    else if (p.name) byName.set(p.name.trim().toLowerCase(), k);
  }
  let moved = false;
  for (const c of list) {
    if (prog.chapters[c.key]) continue;
    const k = c.number !== undefined ? byNum.get(c.number) : c.title ? byName.get(c.title.trim().toLowerCase()) : undefined;
    const p = k ? prog.chapters[k] : undefined;
    if (!k || !p) continue;
    const { tm: _tm, name: _name, ...rest } = p;
    prog.chapters[c.key] = rest;
    delete prog.chapters[k];
    if (prog.lastChapterKey === k) prog.lastChapterKey = c.key;
    moved = true;
  }
  return moved;
}

