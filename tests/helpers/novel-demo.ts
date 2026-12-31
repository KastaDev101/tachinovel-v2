/**
 * Made-up Web Novels sources for PC shell tests and screenshots (no site is contacted): LNReader-format plugins (the
 * personal flavor's JS plugin host) whose "sites" are answered from memory by `novelDemoRouter`. Each source has a
 * genre filter (so genre search, Genres and For You have something real to search), Popular/Latest/search, novel
 * pages with chapters and chapter text. Covers are SVG data URLs (title on a gradient), like the Manhwa demo's.
 */
import type { NativeHttpRequest } from '../../src/core/native-api.ts';
import type { Route } from './native-mock.ts';

export const NOVEL_DEMO_GENRES = ['Action', 'Fantasy', 'Romance', 'Mystery', 'Sci-Fi', 'Slice of Life', 'Horror', 'Adventure'] as const;

export interface DemoNovelSource {
  id: string;
  name: string;
  site: string;
  hue: number;
  titles: string[];
}

export const NOVEL_DEMO_SOURCES: DemoNovelSource[] = [
  {
    id: 'demo-lantern',
    name: 'Lantern Library',
    site: 'https://lantern.example.test/',
    hue: 18,
    titles: ['Ashes of the Ninth Gate', 'The Clockwork Heir', 'Moonlit Cartographer', 'Seven Swords Rising', 'A Quiet Inn at the Edge', 'Starfall Academy', 'The Last Lighthouse', 'Crimson Ledger', 'Echoes Under Glass', 'Second Life as a Blacksmith', 'River of Paper Cranes', 'The Hollow Crown Debt'],
  },
  {
    id: 'demo-willow',
    name: 'Willow Reads',
    site: 'https://willow.example.test/',
    hue: 200,
    titles: ['Signal From Europa', 'The Tea Witch of Harrow Lane', 'Blade of the Returning Sun', 'Library of Lost Doors', 'Iron Saint Regression', 'Winter Court Letters', 'Neon Monk', 'Orchard of Small Gods', 'The Thousandth Loop', 'Salt and Static'],
  },
  {
    id: 'demo-ember',
    name: 'Ember Archive',
    site: 'https://ember.example.test/',
    hue: 290,
    titles: ['Ghost Train to Arden', 'The Dragon Accountant', 'Pale Harbor', 'Glass Garden Murders', 'Heir of the Broken Sky', 'Under the Copper Moon', 'Skyship Courier', 'The Archivist’s Apprentice'],
  },
];

const slug = (t: string): string => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

function cover(title: string, hue: number): string {
  const words = title.split(' ');
  const mid = Math.ceil(words.length / 2);
  const lines = [words.slice(0, mid).join(' '), words.slice(mid).join(' ')].filter(Boolean);
  const body = `<defs><linearGradient id="g" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="hsl(${hue},62%,56%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},60%,18%)"/></linearGradient></defs><rect width="300" height="450" fill="url(#g)"/><circle cx="210" cy="130" r="80" fill="hsla(${(hue + 160) % 360},80%,78%,.3)"/><path d="M0 330 L110 260 L200 320 L300 250 V450 H0z" fill="rgba(0,0,0,.35)"/>${lines.map((l, i) => `<text x="22" y="${372 + i * 32}" font-family="-apple-system,Helvetica,Arial" font-size="25" font-weight="700" fill="#fff">${esc(l)}</text>`).join('')}`;
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450" viewBox="0 0 300 450">${body}</svg>`)}`;
}

interface Novel {
  path: string;
  name: string;
  cover: string;
  genres: string[];
  rank: number;
  updated: number;
}

function catalog(s: DemoNovelSource): Novel[] {
  return s.titles.map((name, i) => ({
    path: `novel/${slug(name)}`,
    name,
    cover: cover(name, (s.hue + i * 23) % 360),
    // Two genres each, spread so every genre has novels on every source.
    genres: [NOVEL_DEMO_GENRES[i % NOVEL_DEMO_GENRES.length] as string, NOVEL_DEMO_GENRES[(i * 3 + 1) % NOVEL_DEMO_GENRES.length] as string].filter((g, j, a) => a.indexOf(g) === j),
    rank: i,
    // Latest order differs from popular order.
    updated: (i * 5 + 3) % s.titles.length,
  }));
}

/** The plugin code for one made-up source (installed with core `sources.install { code }`). */
export function novelDemoPlugin(s: DemoNovelSource): string {
  const options = NOVEL_DEMO_GENRES.map((g) => ({ label: g, value: slug(g) }));
  return `
const { fetchApi } = require('@libs/fetch');
const { FilterTypes } = require('@libs/filterInputs');
const SITE = ${JSON.stringify(s.site)};
const get = async (p) => (await fetchApi(SITE + p)).json();
exports.default = {
  id: ${JSON.stringify(s.id)},
  name: ${JSON.stringify(s.name)},
  site: SITE,
  version: '1.0.0',
  icon: '',
  filters: { genres: { type: FilterTypes.CheckboxGroup, label: 'Genres', value: [], options: ${JSON.stringify(options)} } },
  async popularNovels(page, opts) {
    const g = (opts && opts.filters && opts.filters.genres && opts.filters.genres.value) || [];
    return get('api/list?sort=' + (opts && opts.showLatestNovels ? 'latest' : 'popular') + '&page=' + page + '&genres=' + g.join(','));
  },
  async searchNovels(q, page) {
    return get('api/search?q=' + encodeURIComponent(q) + '&page=' + page);
  },
  async parseNovel(path) {
    return get('api/' + path);
  },
  async parseChapter(path) {
    return (await get('api/' + path)).html;
  },
};
`;
}

const PAGE = 6;

function json(v: unknown): Route {
  return { body: JSON.stringify(v), headers: { 'content-type': 'application/json' } };
}

/** A made-up novel's genres (as its page lists them), for checking genre rows against each item's own data. */
export function novelDemoGenres(s: DemoNovelSource, path: string): string[] | undefined {
  return catalog(s).find((n) => n.path === path)?.genres;
}

/** Answers every made-up site's API from memory (plus `extra` made-up sources); undefined for other URLs. */
export function novelDemoRouter(req: NativeHttpRequest, extra: readonly DemoNovelSource[] = []): Route | undefined {
  const s = [...NOVEL_DEMO_SOURCES, ...extra].find((x) => req.url.startsWith(x.site));
  if (!s) return undefined;
  const url = new URL(req.url);
  const p = url.pathname.replace(/^\/api\//, '');
  const all = catalog(s);
  const summary = (n: Novel): { name: string; path: string; cover: string } => ({ name: n.name, path: n.path, cover: n.cover });
  const page = Math.max(1, Number(url.searchParams.get('page') ?? '1'));
  const slice = (list: Novel[]): { name: string; path: string; cover: string }[] => list.slice((page - 1) * PAGE, page * PAGE).map(summary);
  if (p === 'list') {
    const genres = (url.searchParams.get('genres') ?? '').split(',').filter(Boolean);
    const list = all.filter((n) => genres.every((g) => n.genres.some((x) => slug(x) === g)));
    list.sort(url.searchParams.get('sort') === 'latest' ? (a, b) => a.updated - b.updated : (a, b) => a.rank - b.rank);
    return json(slice(list));
  }
  if (p === 'search') {
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    return json(slice(all.filter((n) => n.name.toLowerCase().includes(q))));
  }
  const ch = /^(novel\/[a-z0-9-]+)\/(\d+)$/.exec(p);
  if (ch) {
    const n = all.find((x) => x.path === ch[1]);
    if (!n) return { status: 404, body: 'not found' };
    return json({ html: `<p>Chapter ${ch[2]} of ${esc(n.name)}.</p><p>The made-up story goes on, quietly, for a few more lines.</p><p>Nothing here is real.</p>` });
  }
  const n = all.find((x) => x.path === p);
  if (!n) return { status: 404, body: 'not found' };
  return json({
    path: n.path,
    name: n.name,
    cover: n.cover,
    author: 'A. Demo Writer',
    summary: `${n.name} is a made-up novel on a made-up site, for tests.`,
    status: 'Ongoing',
    genres: n.genres.join(','),
    chapters: Array.from({ length: 5 }, (_, i) => ({ name: `Chapter ${i + 1}`, path: `${n.path}/${i + 1}`, releaseTime: `2026-12-0${i + 1}` })),
  });
}
