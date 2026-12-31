/**
 * The screens' calls (types.ts) answered by the core's manga engine (src/core/manga/contract.ts): arguments turned
 * into the core's shapes, results into the screens'. The core wants whole objects back (a series as `manga`, a
 * chapter as `chapter`), so the series and chapters it returned are kept here by key.
 */
import type {
  MangaChapter as CoreChapter,
  MangaChapterWithState,
  MangaDetails as CoreDetails,
  MangaEntry,
  MangaFilter as CoreFilter,
  MangaFilterValue,
  MangaHistoryEntry as CoreHistory,
  MangaLibrary as CoreLibrary,
  MangaLibraryEntry as CoreLibraryEntry,
  MangaMigrateResult as CoreMigrate,
  MangaPage,
  MangaPageResult,
  MangaProgress,
  MangaSourceInfo,
  MangaUpdateEntry,
  MangaViewer as CoreViewer,
} from '../../core/manga/contract.ts';
import type { MangaChapter, MangaDetails, MangaFilter, MangaHistoryEntry, MangaLibrary, MangaLibraryEntry, MangaListPage, MangaMigrateSummary, MangaPageImage, MangaSource, MangaSummary, MangaUpdate, MangaViewer } from './types.ts';
import { rangeEnd, splitTri, type MangaFilterPicks } from './filter-values.ts';
import { withPackedIcons } from '../shell/packed-icons.ts';
import { countChapters } from '../discover/count-filter.ts';

export type CoreCall = <T>(method: string, args?: unknown) => Promise<T>;

type Args = Record<string, unknown>;
const str = (a: Args, k: string): string => (typeof a[k] === 'string' ? (a[k]) : '');

/**
 * What the core said about series and chapters this session (lock states, tags), so calls send them back as given.
 * Both are capped (most recently used kept): every tile browsed and every chapter list opened used to stay for the
 * whole session (a 3,000-chapter series = 3,000 objects). A series dropped from here is sent as key + title, as after
 * an app restart, and its chapter list is asked for again.
 */
const entries = new Map<string, MangaEntry>();
const MAX_ENTRIES = 4000;
/** Chapter lists by series (ref()), then by chapter key; at most MAX_CHAPTER_LISTS series. */
const chapters = new Map<string, Map<string, CoreChapter>>();
const MAX_CHAPTER_LISTS = 40;
const filterDefs = new Map<string, CoreFilter[]>();
const sourceInfo = new Map<string, MangaSourceInfo>();

const ref = (sourceId: string, key: string): string => `${sourceId}\u0001${key}`;

function keepEntry(k: string, e: MangaEntry): void {
  entries.delete(k);
  entries.set(k, e);
  if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value as string);
}

/** A series' chapter list (moved to most recently used), or undefined. */
function chapterList(series: string): Map<string, CoreChapter> | undefined {
  const m = chapters.get(series);
  if (m) {
    chapters.delete(series);
    chapters.set(series, m);
  }
  return m;
}

function entryOf(a: Args): MangaEntry {
  const sourceId = str(a, 'sourceId');
  const key = str(a, 'key');
  const known = entries.get(ref(sourceId, key));
  return known ?? { key, title: str(a, 'title') };
}

function chapterOf(a: Args): CoreChapter {
  const key = str(a, 'chapterKey');
  return chapterList(ref(str(a, 'sourceId'), str(a, 'key')))?.get(key) ?? { key };
}

/** The series' chapter list from the core, kept by key (each chapter as the core returned it, lock state included). */
async function fillChapters(call: CoreCall, sourceId: string, a: Args): Promise<MangaChapterWithState[]> {
  const list = await call<MangaChapterWithState[]>('manga.chapters', { sourceId, manga: entryOf(a) });
  const series = ref(sourceId, str(a, 'key'));
  const m = chapterList(series) ?? new Map<string, CoreChapter>();
  for (const c of list) {
    const { read: _read, page: _page, downloaded: _downloaded, onServer: _onServer, ...plain } = c;
    m.set(c.key, plain);
  }
  chapters.set(series, m);
  if (chapters.size > MAX_CHAPTER_LISTS) chapters.delete(chapters.keys().next().value as string);
  return list;
}

/**
 * Chapters for calls that fetch (pages, downloads): ones the cache doesn't know (a deep link, a restored screen) are
 * looked up in the series' list first, so their lock state comes from the core and is never invented. Only when that
 * list can't load is the bare key sent (the core checks the lock again before a download fetches anything).
 */
async function chaptersFor(call: CoreCall, a: Args, keys: readonly string[]): Promise<CoreChapter[]> {
  const sourceId = str(a, 'sourceId');
  const series = ref(sourceId, str(a, 'key'));
  const known = chapterList(series);
  if (!known || keys.some((k) => !known.has(k))) await fillChapters(call, sourceId, a).catch(() => undefined);
  const m = chapters.get(series);
  return keys.map((k) => m?.get(k) ?? { key: k });
}

export function viewerOf(v: CoreViewer | undefined, format?: string): MangaViewer | undefined {
  if (v === 'webtoon' || v === 'vertical') return 'webtoon';
  if (v === 'rtl' || v === 'ltr') return v;
  if (format === 'manhwa' || format === 'manhua') return 'webtoon';
  if (format === 'manga') return 'rtl';
  return undefined;
}

/** "Chapter 12: The Gate", "Vol. 2 Chapter 12", or the bare title. */
export function chapterTitle(c: { title?: string; number?: number; volume?: number }): string {
  const num = c.number !== undefined ? `Chapter ${Number(c.number.toFixed(2))}` : '';
  const vol = c.volume !== undefined ? `Vol. ${c.volume}` : '';
  const head = [vol, num].filter(Boolean).join(' ');
  const t = c.title;
  // A title that is just its number ("Chapter 83", "Chapter 83 - The End") isn't said twice.
  if (num && t?.startsWith(num) && !/^[\d.]/.test(t.slice(num.length))) return vol ? `${vol} ${t}` : t;
  if (head && t) return `${head}: ${t}`;
  return head || t || 'Chapter';
}

function summary(sourceId: string, e: MangaEntry): MangaSummary {
  keepEntry(ref(sourceId, e.key), { ...entries.get(ref(sourceId, e.key)), ...e });
  return {
    sourceId,
    key: e.key,
    title: e.title,
    ...(e.cover ? { cover: e.cover } : {}),
    ...(e.authors?.length ? { author: e.authors.join(', ') } : {}),
    ...(e.contentRating === 'nsfw' ? { nsfw: true } : {}),
    ...(e.altTitles?.length ? { altTitles: e.altTitles.slice(0, 8) } : {}),
    ...(e.chapterCount !== undefined ? { chapterCount: e.chapterCount } : {}),
    ...(e.tags?.length ? { tags: e.tags.slice(0, 60) } : {}),
  };
}

const KIND_LABEL: Record<string, string> = { aidoku: 'Aidoku Sources', js: 'Built-in Adapters', pc: 'PC Server' };

function source(s: MangaSourceInfo): MangaSource {
  sourceInfo.set(s.id, s);
  return {
    id: s.id,
    name: s.name,
    lang: s.languages[0] ?? 'multi',
    ...(s.icon ? { icon: s.icon } : {}),
    ...(s.contentRating === 2 ? { nsfw: true } : {}),
    listings: s.listings.length ? s.listings.map((l) => ({ id: l.id, name: l.name })) : [{ id: '', name: 'All' }],
    version: s.version,
    repo: KIND_LABEL[s.kind] ?? s.kind,
    kind: s.kind,
    ...(s.trial ? { trial: true, ...(s.trialRank !== undefined ? { trialRank: s.trialRank } : {}) } : {}),
    ...(s.groups?.length ? { groups: [...s.groups] } : {}),
  };
}

/** The source's filters in the sheet's shapes (every kind but notes; a source's own defaults stay its own). */
export function filters(sourceId: string, defs: CoreFilter[]): MangaFilter[] {
  filterDefs.set(sourceId, defs);
  const out: MangaFilter[] = [];
  for (const f of defs) {
    switch (f.type) {
      case 'sort':
      case 'select':
      case 'multi-select': {
        const ids = f.ids ?? f.options;
        out.push({
          id: f.id,
          name: f.title ?? f.id,
          type: f.type === 'multi-select' ? 'multi' : f.type,
          options: f.options.map((label, i) => ({ value: ids[i] ?? label, label })),
          ...(f.type === 'multi-select' && f.canExclude ? { canExclude: true } : {}),
          ...(f.type === 'multi-select' && f.verified === true ? { verified: true } : {}),
        });
        break;
      }
      case 'text':
        out.push({ id: f.id, name: f.title ?? f.id, type: 'text', options: [], ...(f.placeholder ? { placeholder: f.placeholder } : {}) });
        break;
      case 'check':
        out.push({ id: f.id, name: f.title ?? f.name ?? f.id, type: 'check', options: [], ...(f.canExclude ? { canExclude: true } : {}) });
        break;
      case 'range':
        out.push({ id: f.id, name: f.title ?? f.id, type: 'range', options: [], decimal: f.decimal, ...(f.min !== undefined ? { min: f.min } : {}), ...(f.max !== undefined ? { max: f.max } : {}) });
        break;
      case 'note':
        break;
    }
  }
  return out;
}

/** The screens' picks (filter-values.ts) → the core's filter values (by each filter's kind). */
export function filterValues(defs: readonly CoreFilter[], picked: MangaFilterPicks | undefined): MangaFilterValue[] {
  const out: MangaFilterValue[] = [];
  for (const f of defs) {
    const v = picked?.[f.id];
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    if (f.type === 'sort' && typeof v === 'string') {
      const ids = f.ids ?? f.options;
      const index = ids.indexOf(v);
      if (index >= 0) out.push({ type: 'sort', id: f.id, index, ascending: false });
    } else if (f.type === 'select' && typeof v === 'string') out.push({ type: 'select', id: f.id, value: v });
    else if (f.type === 'multi-select' && Array.isArray(v)) {
      const { included, excluded } = splitTri(v);
      out.push({ type: 'multi-select', id: f.id, included, excluded: f.canExclude ? excluded : [] });
    } else if (f.type === 'text' && typeof v === 'string' && v.trim()) out.push({ type: 'text', id: f.id, value: v.trim() });
    else if (f.type === 'check' && typeof v === 'string' && (v === '1' || (v === '-1' && f.canExclude))) out.push({ type: 'check', id: f.id, value: Number(v) });
    else if (f.type === 'range' && Array.isArray(v)) {
      const from = rangeEnd(v[0], f.decimal);
      const to = rangeEnd(v[1], f.decimal);
      if (from !== undefined || to !== undefined) out.push({ type: 'range', id: f.id, ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) });
    }
  }
  return out;
}

function libraryEntry(e: CoreLibraryEntry): MangaLibraryEntry {
  keepEntry(ref(e.sourceId, e.key), { ...entries.get(ref(e.sourceId, e.key)), key: e.key, title: e.title, ...(e.cover ? { cover: e.cover } : {}), ...(e.url ? { url: e.url } : {}) });
  return {
    sourceId: e.sourceId,
    key: e.key,
    title: e.title,
    ...(e.cover ? { cover: e.cover } : {}),
    ...(e.authors?.length ? { author: e.authors.join(', ') } : {}),
    addedAt: e.addedAt,
    categoryIds: e.categories,
    unread: e.unread ?? 0,
    ...(e.chapterCount !== undefined ? { chapterCount: e.chapterCount } : {}),
    ...(e.lastReadAt !== undefined ? { lastReadAt: e.lastReadAt } : {}),
    ...(e.latestChapterAt !== undefined ? { updatedAt: e.latestChapterAt } : {}),
    ...(e.status ? { status: e.status } : {}),
    ...(e.downloaded ? { downloaded: e.downloaded } : {}),
  };
}

function library(l: CoreLibrary): MangaLibrary {
  return { entries: l.entries.map(libraryEntry), categories: l.categories.map((c) => ({ id: c, name: c })) };
}

function page(p: MangaPage, headers: Record<string, string> | undefined): MangaPageImage {
  const h = { ...headers, ...p.headers };
  return {
    index: p.index,
    url: p.url ?? '',
    ...(Object.keys(h).length ? { headers: h } : {}),
    ...(p.width && p.height ? { width: p.width, height: p.height } : {}),
    ...(p.fallback ? { fallback: p.fallback } : {}),
    ...(p.text !== undefined ? { text: p.text } : {}),
    ...(p.web ? { web: p.web } : {}),
  };
}

/** manga.list's arguments in the core's shapes (also the next page's prefetch). */
async function listArgs(call: CoreCall, a: Args): Promise<Record<string, unknown>> {
  const sourceId = str(a, 'sourceId');
  if (!filterDefs.has(sourceId) && a.filters && Object.keys(a.filters).length) filterDefs.set(sourceId, await call<CoreFilter[]>('manga.filters', { sourceId }));
  const values = filterValues(filterDefs.get(sourceId) ?? [], a.filters as Record<string, string | string[]> | undefined);
  const q = str(a, 'query');
  return {
    sourceId,
    page: Number(a.page) || 1,
    ...(q || values.length ? { query: q, filters: values } : { listing: str(a, 'listing') }),
    // Browse's merged home: its page renders wait behind the screens the owner opened (core render queue).
    ...(a.background === true ? { background: true } : {}),
  };
}

/** One screen call through the core. */
export async function coreAnswer(call: CoreCall, method: string, raw: unknown): Promise<unknown> {
  const a = (raw ?? {}) as Args;
  const sourceId = str(a, 'sourceId');
  const key = str(a, 'key');
  switch (method) {
    case 'manga.sources':
      return (await withPackedIcons(await call<MangaSourceInfo[]>('manga.sources'), 'manga.icons', call)).map(source);
    case 'manga.filters':
      return filters(sourceId, await call<CoreFilter[]>('manga.filters', { sourceId }));
    case 'manga.list': {
      const r = await call<MangaPageResult>('manga.list', await listArgs(call, a));
      return { items: r.entries.map((e) => summary(sourceId, e)), hasNext: r.hasNextPage } satisfies MangaListPage;
    }
    case 'manga.details': {
      const d = await call<CoreDetails & { inLibrary: boolean }>('manga.details', { sourceId, manga: entryOf(a) });
      const s = summary(sourceId, d);
      const viewer = viewerOf(d.viewer, d.format);
      return {
        ...s,
        ...(d.artists?.length ? { artist: d.artists.join(', ') } : {}),
        ...(d.description ? { description: d.description } : {}),
        ...(d.tags?.length ? { genres: d.tags } : {}),
        ...(d.status ? { status: d.status } : {}),
        ...(d.url ? { url: d.url } : {}),
        ...(viewer ? { viewer } : {}),
      } satisfies MangaDetails;
    }
    case 'manga.chapterCount': {
      // The count filter (src/ui/discover/count-cache.ts): the chapter list in the background lane, counted here and
      // not kept (fillChapters keeps every chapter for the reader; hundreds of counted series would pile up).
      const list = await call<MangaChapterWithState[]>('manga.chapters', { sourceId, manga: entryOf(a), background: true });
      return { count: countChapters(list) };
    }
    case 'manga.chapters': {
      const list = await fillChapters(call, sourceId, a);
      return list.map((c): MangaChapter => {
        const { read, page: at, downloaded } = c;
        return {
          key: c.key,
          title: chapterTitle(c),
          ...(c.number !== undefined ? { number: c.number } : {}),
          ...(c.volume !== undefined ? { volume: c.volume } : {}),
          ...(c.date !== undefined ? { date: c.date } : {}),
          ...(c.scanlators?.length ? { scanlator: c.scanlators.join(', ') } : {}),
          ...(c.locked ? { locked: true } : {}),
          ...(read ? { read: true } : {}),
          ...(at !== undefined && !read ? { lastPage: at, ...(c.pages ? { pageCount: c.pages } : {}) } : {}),
          ...(downloaded ? { downloaded: true } : {}),
          ...(c.onServer ? { onServer: true } : {}),
          ...(c.bookmarked ? { bookmarked: true } : {}),
        };
      });
    }
    case 'manga.pages': {
      const chapter = (await chaptersFor(call, a, [str(a, 'chapterKey')]))[0] ?? { key: str(a, 'chapterKey') };
      const pages = await call<MangaPage[]>('manga.pages', { sourceId, manga: entryOf(a), chapter });
      const headers = sourceInfo.get(sourceId)?.imageHeaders;
      return pages.map((p) => page(p, headers));
    }
    case 'manga.image':
      return call('manga.image', { sourceId, url: str(a, 'url'), ...(a.headers ? { headers: a.headers } : {}), ...(a.fallback ? { fallback: a.fallback } : {}) });
    case 'manga.library.get':
      return library(await call<CoreLibrary>('manga.library.get'));
    case 'manga.library.add': {
      const e = entryOf(a);
      const author = str(a, 'author');
      await call('manga.library.add', {
        sourceId,
        manga: { ...e, title: e.title || str(a, 'title'), ...(str(a, 'cover') ? { cover: str(a, 'cover') } : {}), ...(author && !e.authors ? { authors: [author] } : {}) },
        ...(Array.isArray(a.categoryIds) ? { categories: a.categoryIds } : {}),
      });
      return library(await call<CoreLibrary>('manga.library.get'));
    }
    case 'manga.library.remove':
      await call('manga.library.remove', { sourceId, key });
      return library(await call<CoreLibrary>('manga.library.get'));
    case 'manga.library.setCategory':
      await call('manga.library.setCategory', { sourceId, key, categories: Array.isArray(a.categoryIds) ? a.categoryIds : [] });
      return library(await call<CoreLibrary>('manga.library.get'));
    case 'manga.library.setCategories': {
      // The core keys categories by name: a renamed one would drop its series, so move them first.
      const wanted = (Array.isArray(a.categories) ? (a.categories as { id?: unknown; name?: unknown }[]) : []).filter((c) => typeof c.name === 'string');
      const before = await call<CoreLibrary>('manga.library.get');
      const renames = new Map<string, string>();
      for (const c of wanted) if (typeof c.id === 'string' && before.categories.includes(c.id) && c.id !== c.name) renames.set(c.id, c.name as string);
      if (renames.size)
        for (const e of before.entries)
          if (e.categories.some((c) => renames.has(c)))
            await call('manga.library.setCategory', { sourceId: e.sourceId, key: e.key, categories: e.categories.map((c) => renames.get(c) ?? c) });
      // Update Checks' Don't Check These Categories follows a rename and forgets a deleted category.
      const upd = await call<{ skipCategories?: string[] }>('updates.sections.get', { section: 'manga' }).catch(() => null);
      if (upd?.skipCategories?.length) {
        const names = new Set(wanted.map((c) => c.name as string));
        const next = upd.skipCategories.map((c) => renames.get(c) ?? c).filter((c) => c === '' || names.has(c));
        if (next.join('\u0001') !== upd.skipCategories.join('\u0001')) await call('updates.sections.set', { section: 'manga', settings: { skipCategories: next } }).catch(() => undefined);
      }
      return library(await call<CoreLibrary>('manga.library.setCategories', { categories: wanted.map((c) => c.name as string) }));
    }
    case 'manga.history.remove':
      return call('manga.history.remove', a.all === true ? { all: true } : { sourceId, key });
    case 'manga.progress.set':
      return call('manga.progress.set', {
        sourceId,
        key,
        chapter: chapterOf(a),
        page: Number(a.page) || 0,
        ...(typeof a.pageCount === 'number' ? { pages: a.pageCount } : {}),
        ...(typeof a.read === 'boolean' ? { read: a.read } : {}),
        ...(str(a, 'title') ? { title: str(a, 'title') } : {}),
        ...(str(a, 'cover') ? { cover: str(a, 'cover') } : {}),
      });
    case 'manga.progress.mark': {
      const keys = Array.isArray(a.chapterKeys) ? (a.chapterKeys as string[]) : [];
      return call('manga.progress.mark', { sourceId, key, chapters: keys.map((k) => chapterOf({ ...a, chapterKey: k })), read: a.read !== false });
    }
    case 'manga.progress.last': {
      const p = await call<MangaProgress>('manga.progress.get', { sourceId, key });
      return p.lastChapterKey ? { chapterKey: p.lastChapterKey } : {};
    }
    case 'manga.history.list':
      return (await call<CoreHistory[]>('manga.history.list', { limit: Number(a.limit) || 100 })).map(
        (h): MangaHistoryEntry => ({
          sourceId: h.sourceId,
          key: h.key,
          title: h.title,
          ...(h.cover ? { cover: h.cover } : {}),
          chapterKey: h.chapterKey,
          chapterTitle: chapterTitle({ ...(h.chapterTitle ? { title: h.chapterTitle } : {}), ...(h.chapterNumber !== undefined ? { number: h.chapterNumber } : {}) }),
          page: h.page,
          ...(h.pages ? { pageCount: h.pages } : {}),
          at: h.at,
        }),
      );
    case 'manga.updates.list':
      return (await call<MangaUpdateEntry[]>('manga.updates.list', { limit: Number(a.limit) || 100 })).map(
        (u): MangaUpdate => ({
          sourceId: u.sourceId,
          key: u.key,
          title: u.title,
          ...(u.cover ? { cover: u.cover } : {}),
          chapterKey: u.chapterKey,
          chapterTitle: chapterTitle({ ...(u.chapterTitle ? { title: u.chapterTitle } : {}), ...(u.chapterNumber !== undefined ? { number: u.chapterNumber } : {}) }),
          foundAt: u.foundAt,
          ...(u.read === true ? { read: true } : {}),
        }),
      );
    case 'manga.updates.check':
      return call('manga.updates.check');
    case 'manga.add':
      return call('manga.add', str(a, 'url') ? { url: str(a, 'url') } : undefined);
    case 'manga.remove':
      return call('manga.remove', { sourceId });
    case 'manga.downloads.add': {
      // The screens name chapters by key; the core wants the chapters it returned (locked ones are refused there too).
      const keys = Array.isArray(a.chapterKeys) ? a.chapterKeys.filter((k): k is string => typeof k === 'string') : [];
      const e = entryOf(a);
      const manga = { ...e, title: e.title || str(a, 'title') || key, ...(str(a, 'cover') && !e.cover ? { cover: str(a, 'cover') } : {}) };
      return call('manga.downloads.add', { sourceId, manga, chapters: await chaptersFor(call, { ...a, sourceId, key }, keys) });
    }
    case 'manga.migrate': {
      // The target as the search found it (its entry is kept by key); the result's entry in the screens' shape.
      const from = (a.from ?? {}) as Args;
      const to = (a.to ?? {}) as Args;
      const toSid = str(to, 'sourceId');
      const known = entryOf({ sourceId: toSid, key: str(to, 'key'), title: str(to, 'title') });
      const manga: MangaEntry = { ...known, title: known.title || str(to, 'title'), ...(str(to, 'cover') && !known.cover ? { cover: str(to, 'cover') } : {}) };
      const r = await call<CoreMigrate>('manga.migrate', {
        from: { sourceId: str(from, 'sourceId'), key: str(from, 'key'), ...(str(from, 'title') ? { title: str(from, 'title') } : {}) },
        to: { sourceId: toSid, manga },
        ...(a.dryRun === true ? { dryRun: true } : {}),
        ...(a.undoable === true ? { undoable: true } : {}),
      });
      return {
        chapters: r.chapters,
        read: r.read,
        carried: r.carried,
        bookmarks: r.bookmarks,
        bookmarksCarried: r.bookmarksCarried,
        ...(r.resume ? { resume: { key: r.resume.key, title: chapterTitle(r.resume) } } : {}),
        ...(r.entry ? { entry: libraryEntry(r.entry) } : {}),
        // Self-healing moves (src/ui/heal): the core's snapshot, handed back as is to manga.migrateUndo.
        ...(r.undo ? { undo: r.undo } : {}),
      } satisfies MangaMigrateSummary;
    }
    case 'manga.prefetch': {
      // Idle prefetch (core net/prefetch.ts): the screen's own shapes mapped like the calls they warm up.
      const kind = str(a, 'kind');
      const scope = str(a, 'scope') || sourceId;
      if (kind === 'list') return call('manga.prefetch', { ...(await listArgs(call, a)), scope, kind });
      if (kind === 'series') {
        const keys = (Array.isArray(a.keys) ? a.keys : []).filter((k): k is string => typeof k === 'string').slice(0, 6);
        return call('manga.prefetch', { sourceId, scope, kind, items: keys.map((k) => entryOf({ sourceId, key: k })) });
      }
      const chapter = (await chaptersFor(call, a, [str(a, 'chapterKey')]))[0] ?? { key: str(a, 'chapterKey') };
      const r = await call<{ queued: number; pages?: MangaPage[] | null }>('manga.prefetch', { sourceId, scope, kind: 'chapter', manga: entryOf(a), chapter });
      const headers = sourceInfo.get(sourceId)?.imageHeaders;
      return { queued: r.queued, pages: r.pages ? r.pages.map((p) => page(p, headers)) : null };
    }
    case 'manga.verify':
      // url: a chapter that reads on the site opens its own page in the in-app sheet (verify.ts readOnSite).
      return call('manga.verify', { sourceId, ...(/^https:\/\//i.test(str(a, 'url')) ? { url: str(a, 'url') } : {}) });
    default:
      return call(method, raw);
  }
}
