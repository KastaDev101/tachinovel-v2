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
  MangaPage,
  MangaPageResult,
  MangaProgress,
  MangaSourceInfo,
  MangaUpdateEntry,
  MangaViewer as CoreViewer,
} from '../../core/manga/contract.ts';
import type { MangaChapter, MangaDetails, MangaFilter, MangaHistoryEntry, MangaLibrary, MangaLibraryEntry, MangaListPage, MangaPageImage, MangaSource, MangaSummary, MangaUpdate, MangaViewer } from './types.ts';

export type CoreCall = <T>(method: string, args?: unknown) => Promise<T>;

type Args = Record<string, unknown>;
const str = (a: Args, k: string): string => (typeof a[k] === 'string' ? (a[k]) : '');

const entries = new Map<string, MangaEntry>();
const chapters = new Map<string, CoreChapter>();
const filterDefs = new Map<string, CoreFilter[]>();
const sourceInfo = new Map<string, MangaSourceInfo>();

const ref = (sourceId: string, key: string): string => `${sourceId}\u0001${key}`;

function entryOf(a: Args): MangaEntry {
  const sourceId = str(a, 'sourceId');
  const key = str(a, 'key');
  const known = entries.get(ref(sourceId, key));
  return known ?? { key, title: str(a, 'title') };
}

function chapterOf(a: Args): CoreChapter {
  const key = str(a, 'chapterKey');
  return chapters.get(`${ref(str(a, 'sourceId'), str(a, 'key'))}\u0001${key}`) ?? { key };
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
  if (head && c.title) return `${head}: ${c.title}`;
  return head || c.title || 'Chapter';
}

function summary(sourceId: string, e: MangaEntry): MangaSummary {
  entries.set(ref(sourceId, e.key), { ...entries.get(ref(sourceId, e.key)), ...e });
  return {
    sourceId,
    key: e.key,
    title: e.title,
    ...(e.cover ? { cover: e.cover } : {}),
    ...(e.authors?.length ? { author: e.authors.join(', ') } : {}),
    ...(e.contentRating === 'nsfw' ? { nsfw: true } : {}),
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
  };
}

/** The source's filters the screens can show (sort, select, multi-select); the rest keep their defaults. */
function filters(sourceId: string, defs: CoreFilter[]): MangaFilter[] {
  filterDefs.set(sourceId, defs);
  const out: MangaFilter[] = [];
  for (const f of defs) {
    if (f.type === 'sort' || f.type === 'select' || f.type === 'multi-select') {
      const ids = f.ids ?? f.options;
      out.push({
        id: f.id,
        name: f.title ?? f.id,
        type: f.type === 'multi-select' ? 'multi' : f.type,
        options: f.options.map((label, i) => ({ value: ids[i] ?? label, label })),
      });
    }
  }
  return out;
}

/** The screens' picks → the core's filter values (by each filter's kind). */
export function filterValues(defs: readonly CoreFilter[], picked: Record<string, string | string[]> | undefined): MangaFilterValue[] {
  const out: MangaFilterValue[] = [];
  for (const f of defs) {
    const v = picked?.[f.id];
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    if (f.type === 'sort' && typeof v === 'string') {
      const ids = f.ids ?? f.options;
      const index = ids.indexOf(v);
      if (index >= 0) out.push({ type: 'sort', id: f.id, index, ascending: false });
    } else if (f.type === 'select' && typeof v === 'string') out.push({ type: 'select', id: f.id, value: v });
    else if (f.type === 'multi-select' && Array.isArray(v)) out.push({ type: 'multi-select', id: f.id, included: v, excluded: [] });
  }
  return out;
}

function libraryEntry(e: CoreLibraryEntry): MangaLibraryEntry {
  entries.set(ref(e.sourceId, e.key), { ...entries.get(ref(e.sourceId, e.key)), key: e.key, title: e.title, ...(e.cover ? { cover: e.cover } : {}), ...(e.url ? { url: e.url } : {}) });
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
    ...(p.fallback ? { fallback: p.fallback } : {}),
    ...(p.text !== undefined ? { text: p.text } : {}),
    ...(p.web ? { web: p.web } : {}),
  };
}

/** One screen call through the core. */
export async function coreAnswer(call: CoreCall, method: string, raw: unknown): Promise<unknown> {
  const a = (raw ?? {}) as Args;
  const sourceId = str(a, 'sourceId');
  const key = str(a, 'key');
  switch (method) {
    case 'manga.sources':
      return (await call<MangaSourceInfo[]>('manga.sources')).map(source);
    case 'manga.filters':
      return filters(sourceId, await call<CoreFilter[]>('manga.filters', { sourceId }));
    case 'manga.list': {
      if (!filterDefs.has(sourceId) && a.filters && Object.keys(a.filters).length) filterDefs.set(sourceId, await call<CoreFilter[]>('manga.filters', { sourceId }));
      const values = filterValues(filterDefs.get(sourceId) ?? [], a.filters as Record<string, string | string[]> | undefined);
      const q = str(a, 'query');
      const args = { sourceId, page: Number(a.page) || 1, ...(q || values.length ? { query: q, filters: values } : { listing: str(a, 'listing') }) };
      const r = await call<MangaPageResult>('manga.list', args);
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
    case 'manga.chapters': {
      const list = await call<MangaChapterWithState[]>('manga.chapters', { sourceId, manga: entryOf(a) });
      return list.map((c): MangaChapter => {
        const { read, page: at, ...plain } = c;
        chapters.set(`${ref(sourceId, key)}\u0001${c.key}`, plain);
        return {
          key: c.key,
          title: chapterTitle(c),
          ...(c.number !== undefined ? { number: c.number } : {}),
          ...(c.volume !== undefined ? { volume: c.volume } : {}),
          ...(c.date !== undefined ? { date: c.date } : {}),
          ...(c.scanlators?.length ? { scanlator: c.scanlators.join(', ') } : {}),
          ...(c.locked ? { locked: true } : {}),
          ...(read ? { read: true } : {}),
          ...(at !== undefined && !read ? { lastPage: at } : {}),
        };
      });
    }
    case 'manga.pages': {
      const pages = await call<MangaPage[]>('manga.pages', { sourceId, manga: entryOf(a), chapter: chapterOf(a) });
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
        }),
      );
    case 'manga.updates.check':
      return call('manga.updates.check');
    case 'manga.add':
      return call('manga.add', str(a, 'url') ? { url: str(a, 'url') } : undefined);
    case 'manga.remove':
      return call('manga.remove', { sourceId });
    case 'manga.verify':
      return call('manga.verify', { sourceId });
    default:
      return call(method, raw);
  }
}
