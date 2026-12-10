/**
 * Demo provider for the Manhwa section: answers the `manga.*` contract (types.ts) from generated data while the core
 * has no manga engine. Three fake sources (a webtoon one, a right-to-left manga one with two-page spreads, an 18+
 * full-colour one), deterministic series and chapters, and pages drawn as SVG (no network, never a real site).
 * Library, categories, reading progress and history persist on this device (localStorage), so a reload keeps them.
 */
import type { MangaCategory, MangaChapter, MangaDetails, MangaHistoryEntry, MangaLibrary, MangaLibraryEntry, MangaListPage, MangaPageImage, MangaSource, MangaSummary, MangaUpdate, MangaViewer } from './types.ts';

const KEY = 'tachinovel.v2.manga.demo';
const DAY = 86_400_000;
const PER_PAGE = 20;
const SERIES_PER_SOURCE = 36;

const GENRES = ['Action', 'Fantasy', 'Regression', 'Murim', 'System', 'Academy', 'Romance', 'Comedy', 'Drama', 'Thriller'];
const A = ['Solo', 'Return of the', 'The Shadow', 'Infinite', 'Reborn', 'The Last', 'Crimson', 'Heavenly', 'Silent', 'Eternal', 'Iron', 'Moonlit'];
const B = ['Hunter', 'Swordmaster', 'Necromancer', 'Archmage', 'Tower Climber', 'Academy Genius', 'Demon King', 'Regressor', 'Blacksmith', 'Healer', 'Duke', 'Assassin'];

const SOURCES: MangaSource[] = [
  { id: 'demo-webtoon', name: 'Demo Webtoons', lang: 'en', listings: [{ id: 'popular', name: 'Popular' }, { id: 'latest', name: 'Latest' }], viewer: 'webtoon', version: '1.0', repo: 'Demo Sources', kind: 'demo' },
  { id: 'demo-manga', name: 'Demo Manga', lang: 'ja', listings: [{ id: 'popular', name: 'Popular' }, { id: 'latest', name: 'Latest' }], viewer: 'rtl', version: '1.0', repo: 'Demo Sources', kind: 'demo' },
  { id: 'demo-color', name: 'Demo Full Color', lang: 'ko', nsfw: true, listings: [{ id: 'popular', name: 'Popular' }, { id: 'latest', name: 'Latest' }], viewer: 'webtoon', version: '1.0', repo: 'Demo Sources', kind: 'demo' },
].map((s) => ({
  ...s,
  filters: [
    { id: 'sort', name: 'Sort', type: 'sort', options: [{ value: 'views', label: 'Most Viewed' }, { value: 'updated', label: 'Recently Updated' }, { value: 'title', label: 'Title' }] },
    { id: 'status', name: 'Status', type: 'select', options: [{ value: '', label: 'Any' }, { value: 'ongoing', label: 'Ongoing' }, { value: 'completed', label: 'Completed' }] },
    { id: 'genres', name: 'Genres', type: 'multi', options: GENRES.map((g) => ({ value: g, label: g })) },
  ],
})) as MangaSource[];

interface Series extends MangaDetails {
  views: number;
  chapters: number;
  updated: number;
  index: number;
}

const hash = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
const svg = (w: number, h: number, body: string): string => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`)}`;

function cover(title: string, hue: number): string {
  const words = title.split(' ');
  const mid = Math.ceil(words.length / 2);
  const lines = [words.slice(0, mid).join(' '), words.slice(mid).join(' ')].filter(Boolean);
  return svg(
    300,
    450,
    `<defs><linearGradient id="g" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="hsl(${hue},70%,58%)"/><stop offset="1" stop-color="hsl(${(hue + 50) % 360},65%,22%)"/></linearGradient></defs><rect width="300" height="450" fill="url(#g)"/><circle cx="220" cy="120" r="70" fill="hsla(${(hue + 180) % 360},80%,75%,.35)"/><path d="M0 330 L120 250 L210 310 L300 240 V450 H0z" fill="rgba(0,0,0,.35)"/>${lines.map((l, i) => `<text x="22" y="${372 + i * 34}" font-family="-apple-system,Helvetica,Arial" font-size="27" font-weight="700" fill="#fff">${esc(l)}</text>`).join('')}`,
  );
}

const cache = new Map<string, Series>();

function series(sourceId: string, index: number): Series {
  const id = `${sourceId}#${index}`;
  const hit = cache.get(id);
  if (hit) return hit;
  const h = hash(id);
  const title = `${A[h % A.length]} ${B[(h >>> 8) % B.length]}${index >= A.length ? ` ${['II', 'Saga', 'Origins'][index % 3]}` : ''}`;
  const src = SOURCES.find((s) => s.id === sourceId);
  const g1 = GENRES[h % GENRES.length] as string;
  const g2 = GENRES[(h >>> 4) % GENRES.length] as string;
  const chapters = 18 + ((h >>> 3) % 140);
  const s: Series = {
    sourceId,
    key: `s${index}`,
    title,
    cover: cover(title, h % 360),
    author: `Author ${String.fromCharCode(65 + (h % 26))}.`,
    artist: `Studio ${String.fromCharCode(65 + ((h >>> 5) % 26))}`,
    description: `${title} is a demo series for testing the reader. A ${g1.toLowerCase()} story with ${g2.toLowerCase()} on the side, ${chapters} chapters so far.\nGenerated on this phone: no site is contacted.`,
    genres: [...new Set(['Action', g1, g2])],
    status: h % 4 === 0 ? 'completed' : 'ongoing',
    viewer: src?.viewer ?? 'webtoon',
    ...(src?.nsfw ? { nsfw: true } : {}),
    views: (h >>> 2) % 100000,
    chapters,
    updated: Date.now() - ((h >>> 6) % 20) * DAY - index * 3_600_000,
    index,
  };
  cache.set(id, s);
  return s;
}

function find(sourceId: string, key: string): Series {
  const i = Number(key.replace(/^s/, ''));
  if (!SOURCES.some((s) => s.id === sourceId) || !Number.isInteger(i) || i < 0 || i >= SERIES_PER_SOURCE) throw Object.assign(new Error('Not found on this source'), { code: 'NOT_FOUND' });
  return series(sourceId, i);
}

const summary = (s: Series): MangaSummary => ({ sourceId: s.sourceId, key: s.key, title: s.title, ...(s.cover ? { cover: s.cover } : {}), ...(s.author ? { author: s.author } : {}), ...(s.nsfw ? { nsfw: true } : {}) });

// ---------- state ----------

interface ReadMark {
  page: number;
  pageCount: number;
  read: boolean;
}

interface State {
  library: Record<string, { addedAt: number; categoryIds: string[] }>;
  categories: MangaCategory[];
  read: Record<string, Record<string, ReadMark>>;
  history: { sourceId: string; key: string; chapterKey: string; at: number }[];
}

let state: State | null = null;

function seed(): State {
  const now = Date.now();
  const st: State = {
    library: {
      'demo-webtoon:s0': { addedAt: now - 9 * DAY, categoryIds: ['reading'] },
      'demo-webtoon:s1': { addedAt: now - 7 * DAY, categoryIds: ['reading'] },
      'demo-webtoon:s2': { addedAt: now - 5 * DAY, categoryIds: [] },
      'demo-manga:s0': { addedAt: now - 3 * DAY, categoryIds: ['later'] },
      'demo-manga:s3': { addedAt: now - 2 * DAY, categoryIds: [] },
    },
    categories: [
      { id: 'reading', name: 'Reading' },
      { id: 'later', name: 'Plan to Read' },
    ],
    read: {},
    history: [],
  };
  const marks = st.read;
  marks['demo-webtoon:s0'] = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`c${i + 1}`, { page: 0, pageCount: 8, read: true }]));
  (marks['demo-webtoon:s0'])['c7'] = { page: 3, pageCount: 8, read: false };
  st.history.push({ sourceId: 'demo-webtoon', key: 's0', chapterKey: 'c7', at: now - 2 * 3_600_000 });
  return st;
}

function load(): State {
  if (state) return state;
  try {
    const raw = localStorage.getItem(KEY);
    state = raw ? (JSON.parse(raw) as State) : seed();
  } catch {
    state = seed();
  }
  return state;
}

function save(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(load()));
  } catch {
    // storage full: the demo state lives until the app closes
  }
}

/** For tests: forget everything (the next call seeds again). */
export function resetDemo(): void {
  state = null;
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing stored
  }
}

// ---------- chapters & pages ----------

function chapterList(s: Series): MangaChapter[] {
  const marks = load().read[`${s.sourceId}:${s.key}`] ?? {};
  const out: MangaChapter[] = [];
  for (let n = s.chapters; n >= 1; n--) {
    const key = `c${n}`;
    const m = marks[key];
    out.push({
      key,
      title: `Chapter ${n}`,
      number: n,
      date: s.updated - (s.chapters - n) * 4 * DAY,
      scanlator: 'Demo Scans',
      ...(n === s.chapters && s.index % 5 === 1 ? { locked: true } : {}),
      ...(m?.read ? { read: true } : {}),
      ...(m && !m.read && m.page > 0 ? { lastPage: m.page, pageCount: m.pageCount } : {}),
    });
  }
  return out;
}

function pageCountOf(s: Series, n: number): number {
  return 6 + (hash(`${s.sourceId}${s.key}${n}`) % 6);
}

function pages(s: Series, n: number): MangaPageImage[] {
  const count = pageCountOf(s, n);
  const hue = hash(s.title) % 360;
  const webtoon = s.viewer === 'webtoon';
  return Array.from({ length: count }, (_, i) => {
    // Manga: every 4th chapter has a two-page spread in the middle (double-page mode keeps it whole).
    const spread = !webtoon && n % 4 === 0 && i === Math.floor(count / 2);
    const w = spread ? 1600 : 800;
    const hgt = webtoon ? 1400 : 1150;
    const shade = (hue + i * 23) % 360;
    const body = `<rect width="${w}" height="${hgt}" fill="hsl(${shade},35%,${webtoon ? 86 : 94}%)"/><rect x="40" y="40" width="${w - 80}" height="${hgt * 0.42}" rx="18" fill="hsl(${shade},55%,62%)"/><rect x="40" y="${hgt * 0.42 + 70}" width="${w / 2 - 60}" height="${hgt * 0.5 - 110}" rx="18" fill="hsl(${(shade + 40) % 360},50%,70%)"/><rect x="${w / 2 + 20}" y="${hgt * 0.42 + 70}" width="${w / 2 - 60}" height="${hgt * 0.5 - 110}" rx="18" fill="hsl(${(shade + 80) % 360},45%,55%)"/><text x="${w / 2}" y="${hgt * 0.22}" text-anchor="middle" font-family="-apple-system,Helvetica,Arial" font-size="64" font-weight="800" fill="#fff">${esc(s.title)}</text><text x="${w / 2}" y="${hgt * 0.22 + 80}" text-anchor="middle" font-family="-apple-system,Helvetica,Arial" font-size="44" fill="#fff">Chapter ${n} · Page ${i + 1}${spread ? ' (spread)' : ''}</text>`;
    return { index: i, url: svg(w, hgt, body), width: w, height: hgt };
  });
}

// ---------- the contract ----------

type Args = Record<string, unknown>;
const str = (a: Args, k: string): string => (typeof a[k] === 'string' ? (a[k]) : '');

function list(a: Args): MangaListPage {
  const sourceId = str(a, 'sourceId');
  if (!SOURCES.some((s) => s.id === sourceId)) throw Object.assign(new Error('Unknown source'), { code: 'NOT_FOUND' });
  const page = Math.max(1, Number(a.page) || 1);
  const q = str(a, 'query').trim().toLowerCase();
  const f = (a.filters ?? {}) as Record<string, string | string[]>;
  let all = Array.from({ length: SERIES_PER_SOURCE }, (_, i) => series(sourceId, i));
  if (q) all = all.filter((s) => s.title.toLowerCase().includes(q) || (s.author ?? '').toLowerCase().includes(q));
  if (typeof f.status === 'string' && f.status) all = all.filter((s) => s.status === f.status);
  const genres = Array.isArray(f.genres) ? f.genres : [];
  if (genres.length) all = all.filter((s) => genres.every((g) => s.genres?.includes(g)));
  const sort = typeof f.sort === 'string' && f.sort ? f.sort : str(a, 'listing') === 'latest' ? 'updated' : 'views';
  all.sort(sort === 'title' ? (x, y) => x.title.localeCompare(y.title) : sort === 'updated' ? (x, y) => y.updated - x.updated : (x, y) => y.views - x.views);
  const items = all.slice((page - 1) * PER_PAGE, page * PER_PAGE).map(summary);
  return { items, hasNext: page * PER_PAGE < all.length };
}

function libraryEntries(): MangaLibrary {
  const st = load();
  const entries: MangaLibraryEntry[] = [];
  for (const [id, e] of Object.entries(st.library)) {
    const [sourceId, key] = id.split(':') as [string, string];
    let s: Series;
    try {
      s = find(sourceId, key);
    } catch {
      continue;
    }
    const marks = st.read[id] ?? {};
    const readCount = Object.values(marks).filter((m) => m.read).length;
    const last = st.history.find((h) => h.sourceId === sourceId && h.key === key);
    entries.push({
      ...summary(s),
      addedAt: e.addedAt,
      categoryIds: e.categoryIds,
      unread: Math.max(0, s.chapters - readCount),
      chapterCount: s.chapters,
      updatedAt: s.updated,
      ...(s.status ? { status: s.status } : {}),
      ...(last ? { lastReadAt: last.at, lastChapterKey: last.chapterKey, lastChapterTitle: `Chapter ${last.chapterKey.slice(1)}` } : {}),
    });
  }
  return { entries, categories: st.categories };
}

function updates(limit: number): MangaUpdate[] {
  const st = load();
  const out: MangaUpdate[] = [];
  for (const id of Object.keys(st.library)) {
    const [sourceId, key] = id.split(':') as [string, string];
    let s: Series;
    try {
      s = find(sourceId, key);
    } catch {
      continue;
    }
    const n = 1 + (s.index % 3);
    for (let k = 0; k < n; k++) {
      const c = s.chapters - k;
      out.push({ ...summary(s), chapterKey: `c${c}`, chapterTitle: `Chapter ${c}`, foundAt: s.updated - k * 4 * DAY, read: st.read[id]?.[`c${c}`]?.read === true });
    }
  }
  return out.sort((x, y) => y.foundAt - x.foundAt).slice(0, limit);
}

function history(limit: number): MangaHistoryEntry[] {
  const st = load();
  const out: MangaHistoryEntry[] = [];
  for (const h of st.history.slice(0, limit)) {
    let s: Series;
    try {
      s = find(h.sourceId, h.key);
    } catch {
      continue;
    }
    const m = st.read[`${h.sourceId}:${h.key}`]?.[h.chapterKey];
    out.push({ ...summary(s), chapterKey: h.chapterKey, chapterTitle: `Chapter ${h.chapterKey.slice(1)}`, page: m?.page ?? 0, pageCount: m?.pageCount ?? pageCountOf(s, Number(h.chapterKey.slice(1))), at: h.at });
  }
  return out;
}

function handle(method: string, a: Args): unknown {
  const st = load();
  const id = `${str(a, 'sourceId')}:${str(a, 'key')}`;
  switch (method) {
    case 'manga.sources':
      return SOURCES;
    case 'manga.filters':
      return SOURCES.find((x) => x.id === str(a, 'sourceId'))?.filters ?? [];
    case 'manga.list':
      return list(a);
    case 'manga.details': {
      const s = find(str(a, 'sourceId'), str(a, 'key'));
      const { views: _v, chapters: _c, updated: _u, index: _i, ...d } = s;
      return d satisfies MangaDetails;
    }
    case 'manga.chapters':
      return chapterList(find(str(a, 'sourceId'), str(a, 'key')));
    case 'manga.pages': {
      const s = find(str(a, 'sourceId'), str(a, 'key'));
      const n = Number(str(a, 'chapterKey').replace(/^c/, ''));
      if (!Number.isInteger(n) || n < 1 || n > s.chapters) throw Object.assign(new Error('Chapter not found'), { code: 'NOT_FOUND' });
      if (n === s.chapters && s.index % 5 === 1) throw Object.assign(new Error('This chapter is locked on the site'), { code: 'LOCKED' });
      return pages(s, n);
    }
    case 'manga.library.get':
      return libraryEntries();
    case 'manga.library.add':
      find(str(a, 'sourceId'), str(a, 'key'));
      st.library[id] ??= { addedAt: Date.now(), categoryIds: Array.isArray(a.categoryIds) ? (a.categoryIds as string[]) : [] };
      save();
      return libraryEntries();
    case 'manga.library.remove':
      delete st.library[id];
      save();
      return libraryEntries();
    case 'manga.library.setCategory': {
      const e = st.library[id];
      if (e) e.categoryIds = Array.isArray(a.categoryIds) ? (a.categoryIds as string[]).filter((c) => st.categories.some((x) => x.id === c)) : [];
      save();
      return libraryEntries();
    }
    case 'manga.library.setCategories': {
      const next: MangaCategory[] = [];
      for (const c of Array.isArray(a.categories) ? (a.categories as Partial<MangaCategory>[]) : []) {
        const name = typeof c.name === 'string' ? c.name.trim().slice(0, 40) : '';
        if (!name || name.toLowerCase() === 'default' || next.some((x) => x.name.toLowerCase() === name.toLowerCase())) continue;
        const known = typeof c.id === 'string' && st.categories.some((x) => x.id === c.id);
        next.push({ id: known ? (c.id as string) : `c${Date.now().toString(36)}${next.length}`, name });
      }
      st.categories = next;
      for (const e of Object.values(st.library)) e.categoryIds = e.categoryIds.filter((c) => next.some((x) => x.id === c));
      save();
      return libraryEntries();
    }
    case 'manga.history.remove': {
      const n = st.history.length;
      st.history = a.all === true ? [] : st.history.filter((h) => !(h.sourceId === str(a, 'sourceId') && h.key === str(a, 'key')));
      save();
      return { removed: n - st.history.length };
    }
    case 'manga.progress.set': {
      const ck = str(a, 'chapterKey');
      const marks = (st.read[id] ??= {});
      const pageCount = Math.max(1, Number(a.pageCount) || 1);
      const page = Math.min(pageCount - 1, Math.max(0, Number(a.page) || 0));
      const read = a.read === true || (a.read !== false && marks[ck]?.read === true);
      marks[ck] = { page, pageCount, read };
      st.history = [{ sourceId: str(a, 'sourceId'), key: str(a, 'key'), chapterKey: ck, at: Date.now() }, ...st.history.filter((h) => !(h.sourceId === str(a, 'sourceId') && h.key === str(a, 'key')))].slice(0, 200);
      save();
      return { ok: true };
    }
    case 'manga.progress.mark': {
      const marks = (st.read[id] ??= {});
      for (const ck of Array.isArray(a.chapterKeys) ? (a.chapterKeys as string[]) : []) marks[ck] = { page: 0, pageCount: marks[ck]?.pageCount ?? 1, read: a.read !== false };
      save();
      return { ok: true };
    }
    case 'manga.progress.last': {
      const h = st.history.find((x) => x.sourceId === str(a, 'sourceId') && x.key === str(a, 'key'));
      return h ? { chapterKey: h.chapterKey } : {};
    }
    case 'manga.history.list':
      return history(Math.max(1, Number(a.limit) || 100));
    case 'manga.updates.list':
      return updates(Math.max(1, Number(a.limit) || 100));
    case 'manga.updates.check':
      return { checked: Object.keys(st.library).length, newChapters: 0, failed: 0 };
    case 'manga.image':
      return { dataUrl: str(a, 'url') };
    case 'manga.verify':
      return { passed: true };
    case 'manga.add':
    case 'manga.remove':
      throw Object.assign(new Error('Demo Sources are built in. Turn Demo Sources off in Settings › Manhwa to add real ones.'), { code: 'INVALID_ARGS' });
    default:
      throw Object.assign(new Error(`The demo has no ${method}`), { code: 'INVALID_ARGS' });
  }
}

/** Answers like the core would (async, a short delay so loading states show in dev). */
export function demoCall<T>(method: string, args?: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        resolve(handle(method, (args ?? {}) as Args) as T);
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    }, 40);
  });
}

export const DEMO_SOURCE_IDS = SOURCES.map((s) => s.id);
export type { MangaViewer };
