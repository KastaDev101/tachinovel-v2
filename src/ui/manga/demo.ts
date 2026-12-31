/**
 * Demo provider for the Manhwa section: answers the `manga.*` contract (types.ts) from generated data while the core
 * has no manga engine. Three fake sources (a webtoon one, a right-to-left manga one with two-page spreads, an 18+
 * full-colour one), deterministic series and chapters, and pages drawn as SVG (no network, never a real site).
 * Library, categories, reading progress and history persist on this device (localStorage), so a reload keeps them.
 */
import type { MangaCategory, MangaChapter, MangaDetails, MangaHistoryEntry, MangaLibrary, MangaLibraryEntry, MangaListPage, MangaPageImage, MangaSource, MangaSummary, MangaUpdate, MangaViewer } from './types.ts';
import type { MangaChapter as CoreChapter, MangaChapterProgress, MangaPage } from '../../core/manga/contract.ts';
import { demoDownloads, resetDemoDownloads } from './demo-downloads.ts';
import { moveHistory, planMigration } from '../../core/manga/migrate.ts';
import type { MangaMigrateSummary } from './types.ts';

const KEY = 'tachinovel.v2.manga.demo';
const DAY = 86_400_000;
const PER_PAGE = 20;
const SERIES_PER_SOURCE = 36;

const GENRES = ['Action', 'Fantasy', 'Regression', 'Murim', 'System', 'Academy', 'Romance', 'Comedy', 'Drama', 'Thriller'];
const A = ['Solo', 'Return of the', 'The Shadow', 'Infinite', 'Reborn', 'The Last', 'Crimson', 'Heavenly', 'Silent', 'Eternal', 'Iron', 'Moonlit'];
const B = ['Hunter', 'Swordmaster', 'Necromancer', 'Archmage', 'Tower Climber', 'Academy Genius', 'Demon King', 'Regressor', 'Blacksmith', 'Healer', 'Duke', 'Assassin'];

const SOURCES: MangaSource[] = [
  { id: 'demo-webtoon', name: 'Demo Webtoons', lang: 'en', listings: [{ id: 'popular', name: 'Popular' }, { id: 'latest', name: 'Latest' }], viewer: 'webtoon', version: '1.0', repo: 'Demo Sources', kind: 'demo' },
  { id: 'demo-manga', name: 'Demo Manga', lang: 'ja', listings: [{ id: 'popular', name: 'Popular' }, { id: 'latest', name: 'Latest' }], viewer: 'rtl', version: '1.0', repo: 'Demo Sources', kind: 'demo', groups: ['manga'] },
  { id: 'demo-color', name: 'Demo Full Color', lang: 'ko', nsfw: true, listings: [{ id: 'popular', name: 'Popular' }, { id: 'latest', name: 'Latest' }], viewer: 'webtoon', version: '1.0', repo: 'Demo Sources', kind: 'demo', groups: ['romance'] },
].map((s) => ({
  ...s,
  filters: [
    { id: 'sort', name: 'Sort', type: 'sort', options: [{ value: 'views', label: 'Most Viewed' }, { value: 'updated', label: 'Recently Updated' }, { value: 'title', label: 'Title' }] },
    { id: 'status', name: 'Status', type: 'select', options: [{ value: '', label: 'Any' }, { value: 'ongoing', label: 'Ongoing' }, { value: 'completed', label: 'Completed' }] },
    // The demo really filters by each series' genres (list() below). Demo Full Color's filter stays unaudited, so its
    // genre grids open each series' details first (genre-grid.ts), like a source the live genre audit hasn't seen.
    { id: 'genres', name: 'Genres', type: 'multi', options: GENRES.map((g) => ({ value: g, label: g })), ...(s.id === 'demo-color' ? {} : { verified: true }) },
  ],
})) as MangaSource[];

/**
 * Two made-up candidate sources (trial: Keep / Drop in Settings › Manhwa), only while localStorage
 * tachinovel.v2.manga.demoCandidates is '1' (the sweeps turn it on), so the usual three demo sources stay as they are.
 */
export const DEMO_CANDIDATES_KEY = 'tachinovel.v2.manga.demoCandidates';
const CANDIDATES: MangaSource[] = [
  { ...(SOURCES[0] as MangaSource), id: 'demo-cand-b', name: 'Demo Candidate B', trial: true, trialRank: 2 },
  { ...(SOURCES[0] as MangaSource), id: 'demo-cand-a', name: 'Demo Candidate A', trial: true, trialRank: 1 },
];
function allSources(): MangaSource[] {
  try {
    return localStorage.getItem(DEMO_CANDIDATES_KEY) === '1' ? [...SOURCES, ...CANDIDATES] : SOURCES;
  } catch {
    return SOURCES;
  }
}
/** Demo verdicts (kept for this run). */
const demoVerdicts: Record<string, 'keep' | 'drop'> = {};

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
  const src = allSources().find((s) => s.id === sourceId);
  const g1 = GENRES[h % GENRES.length] as string;
  const g2 = GENRES[(h >>> 4) % GENRES.length] as string;
  // Varied counts for the chapter-count filter: most 18-157, every 7th a long one (200-899).
  const chapters = index % 7 === 5 ? 200 + ((h >>> 3) % 700) : 18 + ((h >>> 3) % 140);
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

// ---------- self-healing test hooks ----------

/**
 * Demo trouble for the self-healing tests (src/ui/heal), set in localStorage tachinovel.v2.manga.demoHealth as
 * { down?: sourceIds, gone?: "sourceId:key" }: a down source fails every call like a site that stopped answering; a
 * gone series is "not found" on its source and turns up on another demo source (same title, author and chapters,
 * key m-<sourceId>-<key>), so a move can find it. Nothing set: the demo behaves as always.
 */
export const DEMO_HEALTH_KEY = 'tachinovel.v2.manga.demoHealth';

function demoHealth(): { down: string[]; gone: string[] } {
  // Test data only (the shell tests write it); no storage (unit tests): nothing set.
  try {
    return { down: [], gone: [], ...(JSON.parse(localStorage.getItem(DEMO_HEALTH_KEY) ?? '{}') as object) };
  } catch {
    return { down: [], gone: [] };
  }
}

/** A gone series' copy on `sourceId` (the first other all-ages demo source that is not down), or undefined. */
function mirror(sourceId: string, fromSource: string, fromKey: string): Series | undefined {
  const h = demoHealth();
  const n = +fromKey.slice(1);
  const on = allSources().find((s) => s.id !== fromSource && !s.nsfw && !s.trial && !h.down.includes(s.id));
  if (on?.id !== sourceId || !h.gone.includes(`${fromSource}:${fromKey}`) || !(n < SERIES_PER_SOURCE)) return undefined;
  return { ...series(fromSource, n), sourceId, key: `m-${fromSource}-${fromKey}`, viewer: on.viewer ?? 'webtoon', index: SERIES_PER_SOURCE + n };
}

const mirrorsOn = (sourceId: string): Series[] =>
  demoHealth()
    .gone.map((g) => mirror(sourceId, g.slice(0, g.indexOf(':')), g.slice(g.indexOf(':') + 1)))
    .filter((m): m is Series => !!m);

function find(sourceId: string, key: string): Series {
  const mk = /^m-(.+)-(s\d+)$/.exec(key);
  if (mk) {
    const m = mirror(sourceId, mk[1] as string, mk[2] as string);
    if (m) return m;
  }
  const i = Number(key.replace(/^s/, ''));
  if (!allSources().some((s) => s.id === sourceId) || !Number.isInteger(i) || i < 0 || i >= SERIES_PER_SOURCE) throw Object.assign(new Error('Not found on this source'), { code: 'NOT_FOUND' });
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
  library: Record<string, { addedAt: number; categoryIds: string[]; title?: string; cover?: string }>;
  categories: MangaCategory[];
  read: Record<string, Record<string, ReadMark>>;
  history: { sourceId: string; key: string; chapterKey: string; at: number }[];
  /** Bookmarked chapter keys per series (absent in states saved before bookmarks). */
  bookmarks?: Record<string, string[]>;
  /** Series whose last-opened chapter was marked unread (like the core: Resume / Continue start over until the next read). */
  forgot?: string[];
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
  // Page counts as the reader will find them (pageCountOf), so the list and the reader agree.
  const s0 = series('demo-webtoon', 0);
  marks['demo-webtoon:s0'] = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`c${i + 1}`, { page: i < 6 ? 0 : 3, pageCount: pageCountOf(s0, i + 1), read: i < 6 }]));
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
  resetDemoDownloads();
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing stored
  }
}

// ---------- chapters & pages ----------

function chapterList(s: Series): MangaChapter[] {
  const marks = load().read[`${s.sourceId}:${s.key}`] ?? {};
  const books = new Set(load().bookmarks?.[`${s.sourceId}:${s.key}`] ?? []);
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
      ...(books.has(key) ? { bookmarked: true } : {}),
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
  if (!allSources().some((s) => s.id === sourceId)) throw Object.assign(new Error('Unknown source'), { code: 'NOT_FOUND' });
  const page = Math.max(1, Number(a.page) || 1);
  const q = str(a, 'query').trim().toLowerCase();
  const f = (a.filters ?? {}) as Record<string, string | string[]>;
  let all = Array.from({ length: SERIES_PER_SOURCE }, (_, i) => series(sourceId, i));
  // A gone series' copy here is found by search only (like a series another site carries under the same name).
  if (q) all = [...all, ...mirrorsOn(sourceId)];
  if (q) all = all.filter((s) => s.title.toLowerCase().includes(q) || (s.author ?? '').toLowerCase().includes(q));
  if (typeof f.status === 'string' && f.status) all = all.filter((s) => s.status === f.status);
  const genres = Array.isArray(f.genres) ? f.genres : [];
  if (genres.length) all = all.filter((s) => genres.every((g) => s.genres?.includes(g)));
  const sort = typeof f.sort === 'string' && f.sort ? f.sort : str(a, 'listing') === 'latest' ? 'updated' : 'views';
  all.sort(sort === 'title' ? (x, y) => x.title.localeCompare(y.title) : sort === 'updated' ? (x, y) => y.updated - x.updated : (x, y) => y.views - x.views);
  // Demo Manga's list says each series' chapter count (like the sites whose list gives it); the other demo sources
  // don't, so the count filter counts theirs in the background (manga.chapterCount).
  const counted = sourceId === 'demo-manga';
  const items = all.slice((page - 1) * PER_PAGE, page * PER_PAGE).map((s) => (counted ? { ...summary(s), chapterCount: s.chapters } : summary(s)));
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
      // Its source is gone (like the core: the series and its progress stay; the library shows "Source removed").
      entries.push({ sourceId, key, title: e.title ?? key, ...(e.cover ? { cover: e.cover } : {}), addedAt: e.addedAt, categoryIds: e.categoryIds, unread: 0 });
      continue;
    }
    const marks = st.read[id] ?? {};
    const readCount = Object.values(marks).filter((m) => m.read).length;
    const last = st.history.find((h) => h.sourceId === sourceId && h.key === key);
    const forgot = st.forgot?.includes(id) === true;
    entries.push({
      ...summary(s),
      addedAt: e.addedAt,
      categoryIds: e.categoryIds,
      unread: Math.max(0, s.chapters - readCount),
      chapterCount: s.chapters,
      updatedAt: s.updated,
      ...(s.status ? { status: s.status } : {}),
      ...(last ? { lastReadAt: last.at, ...(forgot ? {} : { lastChapterKey: last.chapterKey }), lastChapterTitle: `Chapter ${last.chapterKey.slice(1)}` } : {}),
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

const SERIES_CALLS = /^manga\.(details|chapters|chapterCount|pages)$/;

function handle(method: string, a: Args): unknown {
  const st = load();
  const id = `${str(a, 'sourceId')}:${str(a, 'key')}`;
  const h = demoHealth();
  if (SERIES_CALLS.test(method) || /^manga\.(list|filters|probe)$/.test(method)) {
    if (h.down.includes(str(a, 'sourceId'))) throw Object.assign(new Error('Site down'), { code: 'NETWORK', reason: 'site-down' });
    if (SERIES_CALLS.test(method) && h.gone.includes(id)) throw Object.assign(new Error('Not on the site'), { code: 'NOT_FOUND', reason: 'not-found' });
  }
  switch (method) {
    case 'manga.sources':
      return allSources();
    case 'manga.filters':
      return allSources().find((x) => x.id === str(a, 'sourceId'))?.filters ?? [];
    case 'manga.trial.verdicts':
      return { ...demoVerdicts };
    case 'manga.trial.set': {
      const sid = str(a, 'sourceId');
      const v = (a as { verdict?: unknown }).verdict;
      if (v === 'keep' || v === 'drop') demoVerdicts[sid] = v;
      else delete demoVerdicts[sid];
      return { verdicts: { ...demoVerdicts }, disabled: [] };
    }
    case 'manga.list':
      return list(a);
    case 'manga.details': {
      const s = find(str(a, 'sourceId'), str(a, 'key'));
      const { views: _v, chapters: _c, updated: _u, index: _i, ...d } = s;
      return d satisfies MangaDetails;
    }
    case 'manga.chapters':
      return chapterList(find(str(a, 'sourceId'), str(a, 'key')));
    case 'manga.chapterCount':
      return { count: find(str(a, 'sourceId'), str(a, 'key')).chapters };
    case 'manga.pages': {
      const s = find(str(a, 'sourceId'), str(a, 'key'));
      const n = Number(str(a, 'chapterKey').replace(/^c/, ''));
      if (!Number.isInteger(n) || n < 1 || n > s.chapters) throw Object.assign(new Error('Chapter not found'), { code: 'NOT_FOUND' });
      if (n === s.chapters && s.index % 5 === 1) throw Object.assign(new Error('This chapter is locked on the site'), { code: 'LOCKED' });
      // The reader speed harness (tools/perf-manga-reader.ts) swaps in very tall generated strips (blob: images).
      const perf = (globalThis as { __TN_PERF__?: { mangaPages?: (sourceId: string, key: string, chapter: number) => MangaPageImage[] | undefined } }).__TN_PERF__?.mangaPages;
      return perf?.(s.sourceId, s.key, n) ?? pages(s, n);
    }
    case 'manga.library.get':
      return libraryEntries();
    case 'manga.library.add':
      find(str(a, 'sourceId'), str(a, 'key'));
      // Title and cover kept with the entry, like the core (they stay when the source goes).
      st.library[id] ??= { addedAt: Date.now(), categoryIds: Array.isArray(a.categoryIds) ? (a.categoryIds as string[]) : [], ...(str(a, 'title') ? { title: str(a, 'title') } : {}), ...(str(a, 'cover') ? { cover: str(a, 'cover') } : {}) };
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
      if (st.forgot) st.forgot = st.forgot.filter((x) => x !== id);
      save();
      return { ok: true };
    }
    case 'manga.progress.mark': {
      const marks = (st.read[id] ??= {});
      const keys = Array.isArray(a.chapterKeys) ? (a.chapterKeys as string[]) : [];
      for (const ck of keys) marks[ck] = { page: 0, pageCount: marks[ck]?.pageCount ?? 1, read: a.read !== false };
      const lastKey = st.history.find((h) => `${h.sourceId}:${h.key}` === id)?.chapterKey;
      if (a.read === false && lastKey && keys.includes(lastKey) && !st.forgot?.includes(id)) (st.forgot ??= []).push(id);
      save();
      return { ok: true };
    }
    case 'manga.bookmarks.set': {
      const all = (st.bookmarks ??= {});
      const set = new Set(all[id] ?? []);
      let changed = 0;
      for (const ck of Array.isArray(a.chapterKeys) ? (a.chapterKeys as string[]) : []) {
        if (set.has(ck) === (a.bookmarked === true)) continue;
        if (a.bookmarked === true) set.add(ck);
        else set.delete(ck);
        changed++;
      }
      if (set.size) all[id] = [...set];
      else delete all[id];
      save();
      return { changed };
    }
    case 'manga.migrate':
      return migrate(a);
    case 'manga.migrateUndo':
      return migrateUndo(a.undo);
    case 'manga.probe':
      return { ok: true };
    case 'manga.clearCheck':
      // Demo sources never show a site check.
      return { ran: false };
    case 'manga.progress.last': {
      const h = st.forgot?.includes(id) ? undefined : st.history.find((x) => x.sourceId === str(a, 'sourceId') && x.key === str(a, 'key'));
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
    case 'manga.prefetch':
      // Like the core: a chapter's page list comes back (the reader warms its first images; the loading harness,
      // tools/perf-loading.ts, serves the pages slowly). Lists and series: nothing to warm.
      if (str(a, 'kind') !== 'chapter') return { queued: 0, pages: null };
      return Promise.resolve()
        .then(() => handle('manga.pages', a))
        .then(
          (pages) => ({ queued: 1, pages }),
          () => ({ queued: 0, pages: null }),
        );
    case 'manga.add':
    case 'manga.remove':
      throw Object.assign(new Error('Demo Sources are built in. Turn Demo Sources off in Settings › Manhwa to add real ones.'), { code: 'INVALID_ARGS' });
    default:
      throw Object.assign(new Error(`The demo has no ${method}`), { code: 'INVALID_ARGS' });
  }
}

/** manga.migrate on the demo state, with the core's own matching (core/manga/migrate.ts). */
function migrate(a: Args): MangaMigrateSummary {
  const st = load();
  const from = (a.from ?? {}) as Args;
  const to = (a.to ?? {}) as Args;
  const fromId = `${str(from, 'sourceId')}:${str(from, 'key')}`;
  const target = find(str(to, 'sourceId'), str(to, 'key'));
  const toId = `${target.sourceId}:${target.key}`;
  if (fromId === toId) throw Object.assign(new Error('That is the same series'), { code: 'INVALID_ARGS' });
  let oldList: MangaChapter[] | null = null;
  try {
    oldList = chapterList(find(str(from, 'sourceId'), str(from, 'key')));
  } catch {
    // its source is gone: the read marks' own keys stand in
  }
  const progressOf_ = (sid: string) => {
    const last = st.history.find((h) => `${h.sourceId}:${h.key}` === sid)?.chapterKey;
    return {
      chapters: Object.fromEntries(Object.entries(st.read[sid] ?? {}).map(([k, m]) => [k, { read: m.read, page: m.page, pages: m.pageCount, at: 0 }])),
      ...(last ? { lastChapterKey: last } : {}),
      ...(st.bookmarks?.[sid]?.length ? { bookmarks: st.bookmarks[sid] } : {}),
    };
  };
  const newList = chapterList(target);
  const plan = planMigration(progressOf_(fromId), oldList, newList, progressOf_(toId));
  const resume = plan.progress.lastChapterKey;
  const summary: MangaMigrateSummary = {
    chapters: newList.length,
    read: plan.read,
    carried: plan.carried,
    bookmarks: plan.bookmarks,
    bookmarksCarried: plan.bookmarksCarried,
    ...(resume ? { resume: { key: resume, title: `Chapter ${resume.slice(1)}` } } : {}),
  };
  if (a.dryRun === true) return summary;
  const undo = a.undoable === true ? { demo: 1, from: { sourceId: str(from, 'sourceId'), key: str(from, 'key') }, to: { sourceId: target.sourceId, key: target.key } } : undefined;
  st.read[toId] = Object.fromEntries(Object.entries(plan.progress.chapters).map(([k, p]) => [k, { read: p.read, page: p.page, pageCount: p.pages ?? 1 }]));
  delete st.read[fromId];
  const books = (st.bookmarks ??= {});
  if (plan.progress.bookmarks?.length) books[toId] = plan.progress.bookmarks;
  delete books[fromId];
  const old = st.library[fromId];
  if (old) {
    const had = st.library[toId];
    st.library[toId] = { addedAt: Math.min(old.addedAt, had?.addedAt ?? old.addedAt), categoryIds: [...new Set([...(had?.categoryIds ?? []), ...old.categoryIds])] };
    delete st.library[fromId];
  }
  const [fs, fk] = [str(from, 'sourceId'), str(from, 'key')];
  const rows = st.history.map((h) => ({ ...h, title: '', page: 0 }));
  st.history = moveHistory(rows, { sourceId: fs, key: fk }, { sourceId: target.sourceId, key: target.key, title: target.title }, plan.map, newList).map((h) => ({ sourceId: h.sourceId, key: h.key, chapterKey: h.chapterKey, at: h.at }));
  save();
  const entry = libraryEntries().entries.find((e) => e.sourceId === target.sourceId && e.key === target.key);
  return { ...summary, ...(entry ? { entry } : {}), ...(undo ? { undo } : {}) };
}

/**
 * The demo's Undo of a move (manga.migrate with undoable): the same move back. Demo copies share chapter keys and
 * numbers, so reads, position, bookmarks, categories and history come back exactly (the core keeps a real snapshot).
 */
function migrateUndo(token: unknown): { restored: true } {
  const u = token as { demo?: unknown; from?: Args; to?: Args } | null;
  if (u?.demo !== 1 || !u.from || !u.to) throw Object.assign(new Error('Nothing to undo'), { code: 'INVALID_ARGS' });
  migrate({ from: u.to, to: u.from });
  return { restored: true };
}

// ---------- downloads (the core's engine on browser storage, demo-downloads.ts) ----------

/** manga.pages for the engine: the chapter's pages as the core gives them (locked refused, like the site). */
function dlPages(sourceId: string, key: string, chapter: CoreChapter): MangaPage[] {
  return (handle('manga.pages', { sourceId, key, chapterKey: chapter.key }) as MangaPageImage[]).map((p) => ({ index: p.index, url: p.url }));
}

const dl = () => demoDownloads(dlPages);

/** The demo's read marks as the core's progress (delete-after-read). */
function progressOf(id: string): Record<string, MangaChapterProgress> {
  // The demo keeps no read times: newer chapters count as read more recently.
  const out: Record<string, MangaChapterProgress> = {};
  for (const [k, m] of Object.entries(load().read[id] ?? {})) out[k] = { read: m.read, page: m.page, pages: m.pageCount, at: 0, number: Number(k.slice(1)) };
  return out;
}

async function downloads(method: string, a: Args): Promise<unknown> {
  const e = dl();
  switch (method) {
    case 'manga.downloads.add': {
      const s = find(str(a, 'sourceId'), str(a, 'key'));
      // In the order asked (the real path keeps it too: core-adapter.ts).
      const byKey = new Map(chapterList(s).map((c) => [c.key, c]));
      const chapters = (Array.isArray(a.chapterKeys) ? (a.chapterKeys as string[]) : []).flatMap((k): CoreChapter[] => {
        const c = byKey.get(k);
        return c ? [{ key: c.key, title: c.title, ...(c.number !== undefined ? { number: c.number } : {}), ...(c.locked ? { locked: true } : {}) }] : [];
      });
      return e.add({ sourceId: s.sourceId, manga: { key: s.key, title: s.title, ...(s.cover ? { cover: s.cover } : {}) }, chapters });
    }
    case 'manga.downloads.list':
      return e.list();
    case 'manga.downloads.series':
      return e.series(str(a, 'sourceId'), str(a, 'key'));
    case 'manga.downloads.start':
      return e.start(a);
    case 'manga.downloads.recover':
      return e.recover(a.active);
    case 'manga.downloads.progress':
      return e.progress(a.id, a.saved, a.bytes);
    case 'manga.downloads.fill':
      return e.fill(a.id);
    case 'manga.downloads.finish':
      return e.finish(a);
    case 'manga.downloads.pause':
      return e.pause(a.ids);
    case 'manga.downloads.resume':
      return e.resume(a.ids);
    case 'manga.downloads.retry':
      return e.retry(a.ids);
    case 'manga.downloads.cancel':
      return e.cancel(a.ids);
    case 'manga.downloads.reorder':
      return e.reorder(a.ids);
    case 'manga.downloads.delete':
      return e.remove(a);
    case 'manga.downloads.local':
      return e.local(str(a, 'sourceId'), str(a, 'key'), str(a, 'chapterKey'));
    case 'manga.downloads.image':
      return e.image(a.id, a.name);
    case 'manga.downloads.settings':
      return e.settings(a);
    default:
      throw Object.assign(new Error(`The demo has no ${method}`), { code: 'INVALID_ARGS' });
  }
}

/** handle() plus the downloads' part of the answers (chapter flags, library counts, delete after reading). */
async function answer(method: string, a: Args): Promise<unknown> {
  if (method.startsWith('manga.downloads.')) return downloads(method, a);
  const r = handle(method, a);
  const hooks = dl().hooks();
  if (method === 'manga.chapters') {
    const saved = await hooks.savedKeys(str(a, 'sourceId'), str(a, 'key'));
    return (r as MangaChapter[]).map((c) => (saved.has(c.key) ? { ...c, downloaded: true } : c));
  }
  if (r && typeof r === 'object' && Array.isArray((r as MangaLibrary).entries) && method.startsWith('manga.library.')) {
    const counts = await hooks.counts();
    const lib = r as MangaLibrary;
    return { ...lib, entries: lib.entries.map((x) => (counts.get(`${x.sourceId}\u0001${x.key}`) ? { ...x, downloaded: counts.get(`${x.sourceId}\u0001${x.key}`) } : x)) };
  }
  if (method === 'manga.progress.set' || method === 'manga.progress.mark') {
    const id = `${str(a, 'sourceId')}:${str(a, 'key')}`;
    await hooks.chaptersRead(str(a, 'sourceId'), str(a, 'key'), progressOf(id), method === 'manga.progress.set' ? str(a, 'chapterKey') : undefined);
  }
  return r;
}

/**
 * The made-up network delay of one call: none for the speed harness (tools/perf-ui.ts, `__TN_PERF__.noDemoDelay`), a
 * realistic site's for tools/time-taps.ts (`__TN_PERF__.demoDelay`).
 */
function demoDelayMs(method: string): number {
  const perf = (globalThis as { __TN_PERF__?: { noDemoDelay?: boolean; demoDelay?: (what: string, ms: number) => number } }).__TN_PERF__;
  const ms = method === 'manga.chapterCount' ? 350 : 40;
  return perf?.noDemoDelay ? 0 : perf?.demoDelay ? perf.demoDelay(method, ms) : ms;
}

/** Answers like the core would (async, a short delay so loading states show in dev). */
export function demoCall<T>(method: string, args?: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      answer(method, (args ?? {}) as Args).then(
        (r) => resolve(r as T),
        (err: unknown) => reject(err instanceof Error ? err : new Error(String(err))),
      );
      // Counting a series fetches its whole chapter list: slower, so "Counting…" shows like on a real source.
      // The speed harness (tools/perf-ui.ts, `__TN_PERF__`) times the app without the made-up network delay.
    }, demoDelayMs(method));
  });
}

export const DEMO_SOURCE_IDS = SOURCES.map((s) => s.id);
export type { MangaViewer };
