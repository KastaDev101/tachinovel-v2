/**
 * The Anime demo: made-up shows on a fake site, so tests, sweeps and screenshots never reach a real one. It runs the
 * REAL anime engine (src/core/anime/service.ts: library, progress, history, prefs, settings, AniSkip fallback,
 * subtitle conversion) on a browser store, with a generated source in place of an adapter and a fake network that
 * answers only https://demo.invalid/ (subtitles, seek sprites) and the AniSkip API (canned answers). Streams point
 * at demo.invalid too: the web player plays them on a clock with generated frames (no video is loaded).
 */
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type {
  AnimeAiring,
  AnimeDetails,
  AnimeEntry,
  AnimeEpisode,
  AnimeFilterDef,
  AnimeFilters,
  AnimeFormat,
  AnimePage,
  AnimeSeason,
  AnimeShelf,
  AnimeSource,
  AnimeSourceInfo,
  AnimeSources,
  AnimeStatus,
  AnimeVariant,
} from '../../core/anime/contract.ts';
import { AnimeError, AnimeService } from '../../core/anime/service.ts';
import { animeWireError } from '../../core/anime/wire.ts';
import { AnimeSourceError } from '../../core/anime/errors.ts';
import type { MediaHttpResponse } from '../../core/media/contract.ts';
import { clearDemoStore, DEMO_FS_PREFIX as FS_PREFIX } from './demo-store.ts';
import { callCore } from '../capacitor-client.ts';

export const DEMO_HOST = 'https://demo.invalid';
const EP_SECONDS = 24 * 60;

// ---- art: generated SVGs ----

const svg = (w: number, h: number, body: string): string => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`)}`;
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

function hueOf(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
  return h;
}

function coverArt(name: string): string {
  const h = hueOf(name);
  const words = name.split(' ');
  return svg(
    300,
    450,
    `<defs><linearGradient id="g" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="hsl(${h},70%,58%)"/><stop offset="1" stop-color="hsl(${(h + 50) % 360},65%,22%)"/></linearGradient></defs><rect width="300" height="450" fill="url(#g)"/><circle cx="220" cy="120" r="70" fill="hsl(${(h + 180) % 360},80%,75%)" opacity="0.35"/><path d="M0 330 L90 250 L160 300 L240 220 L300 260 L300 450 L0 450Z" fill="hsl(${h},50%,12%)" opacity="0.7"/>${words
      .map((w, i) => `<text x="22" y="${360 + i * 34}" font-family="-apple-system,Helvetica" font-weight="800" font-size="30" fill="#fff">${esc(w)}</text>`)
      .join('')}`,
  );
}

function bannerArt(name: string): string {
  const h = hueOf(name);
  return svg(
    1200,
    500,
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h},65%,45%)"/><stop offset="1" stop-color="hsl(${(h + 70) % 360},60%,16%)"/></linearGradient></defs><rect width="1200" height="500" fill="url(#g)"/><circle cx="930" cy="170" r="140" fill="hsl(${(h + 180) % 360},80%,75%)" opacity="0.3"/><path d="M0 380 L220 250 L420 340 L640 200 L880 320 L1200 230 L1200 500 L0 500Z" fill="hsl(${h},45%,10%)" opacity="0.75"/>`,
  );
}

export function stillArt(name: string, ep: number, at = 0.5): string {
  const h = (hueOf(name) + ep * 23 + Math.round(at * 90)) % 360;
  return svg(
    640,
    360,
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h},55%,42%)"/><stop offset="1" stop-color="hsl(${(h + 40) % 360},55%,14%)"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><circle cx="${120 + Math.round(at * 400)}" cy="140" r="60" fill="hsl(${(h + 180) % 360},80%,78%)" opacity="0.4"/><path d="M0 280 L160 200 L300 250 L460 180 L640 240 L640 360 L0 360Z" fill="hsl(${h},40%,9%)" opacity="0.8"/><text x="24" y="330" font-family="-apple-system,Helvetica" font-weight="700" font-size="26" fill="#fff" opacity="0.85">EP ${ep}</text>`,
  );
}

/** A demo.invalid picture address → its generated picture (the web player's seek sprite); anything else as is. */
export function demoAsset(url: string): string {
  const m = /^https:\/\/demo\.invalid\/sprite\/([^/]+)\/(\d+)\.svg$/.exec(url);
  if (!m) return url;
  const key = decodeURIComponent(m[1] as string);
  const ep = Number(m[2]);
  const show = SHOWS.find((s) => s.key === key);
  const tiles: string[] = [];
  for (let i = 0; i < 100; i++) {
    const x = (i % 10) * 160;
    const y = Math.floor(i / 10) * 90;
    const h = (hueOf(show?.name ?? key) + ep * 23 + Math.round((i / 100) * 90)) % 360;
    tiles.push(`<rect x="${x}" y="${y}" width="160" height="90" fill="hsl(${h},55%,35%)"/><circle cx="${x + 30 + Math.round((i / 100) * 100)}" cy="${y + 36}" r="16" fill="hsl(${(h + 180) % 360},80%,78%)" opacity="0.45"/>`);
  }
  return svg(1600, 900, tiles.join(''));
}

// ---- the made-up catalogue ----

interface Show {
  key: string;
  name: string;
  romaji: string;
  genres: string[];
  format: AnimeFormat;
  status: AnimeStatus;
  season: AnimeSeason;
  year: number;
  episodes: number;
  /** Episodes out so far (RELEASING). */
  aired: number;
  dub: boolean;
  score: number;
  /** No skip times from the "site": the AniSkip fallback answers. */
  aniskip?: boolean;
  /** Removed by the site (shows as removed). */
  removed?: boolean;
  filler?: number[];
  seasonOf?: string;
  seasonNo?: number;
  mal: number;
  /** Listed by the second demo site only. */
  secondOnly?: boolean;
  /** The site's own show grouping on its list items (like anime site 1's show_cluster_id) and the position in it. */
  cluster?: string;
  pos?: number;
  tvdb?: number;
  /** Listed on its own in the catalogue (each season of a long show is, on real sites). */
  listed?: boolean;
  /** How it relates to the show it belongs to (the series page's related list). */
  relation?: string;
}

const NAMES: [string, string, string[]][] = [
  ['Starfall Academy', 'Hoshifuri Gakuen', ['Action', 'Fantasy', 'School']],
  ['Iron Lantern', 'Tetsu no Chouchin', ['Action', 'Supernatural']],
  ['Hollow Crown Knights', 'Utsuro no Kanmuri', ['Action', 'Fantasy']],
  ['Midnight Relay', 'Mayonaka Relay', ['Thriller', 'Mystery']],
  ['Glass Garden Protocol', 'Garasu Teien', ['Sci-Fi', 'Thriller']],
  ['Ember Road', 'Hinoko Kaidou', ['Action', 'Adventure', 'Fantasy']],
  ['The Ninth Gate Clinic', 'Kyuuban Mon', ['Horror', 'Mystery']],
  ['Paper Moon Detective', 'Kami no Tsuki Tantei', ['Mystery', 'Comedy']],
  ['Ashen Dungeon Diary', 'Hai no Meikyuu Nikki', ['Action', 'Fantasy', 'Adventure']],
  ['Signal of the Deep', 'Shinkai Shingou', ['Sci-Fi', 'Horror']],
  ['Crimson Rook', 'Akai Rook', ['Action', 'Thriller']],
  ['Clockwork Shrine', 'Haguruma Jinja', ['Fantasy', 'Supernatural']],
  ['Rival Arc Highschool', 'Raibaru Koukou', ['School', 'Comedy', 'Action']],
  ['Last Train to Veyl', 'Saishuu Ressha', ['Adventure', 'Drama']],
  ['Moonlit Blade Academy', 'Tsukiyo Ken Gakuen', ['Action', 'School', 'Fantasy']],
  ['Static Ghosts', 'Seiden Yuurei', ['Horror', 'Supernatural']],
  ['The Quiet Arsenal', 'Shizuka na Heikoku', ['Action', 'Military']],
  ['Dragon Ledger', 'Ryuu no Daichou', ['Fantasy', 'Comedy']],
  ['Neon Wardens', 'Neon Keibi', ['Sci-Fi', 'Action']],
  ['Thousand Floor Tower', 'Sengai no Tou', ['Action', 'Fantasy', 'Adventure']],
  ['Black Tide Requiem', 'Kuroshio Requiem', ['Thriller', 'Drama']],
  ['Spirit Courier', 'Rei no Haitatsu', ['Supernatural', 'Comedy']],
  ['Frost Sigil', 'Shimo no Monshou', ['Action', 'Fantasy']],
  ['Hunter Rank Zero', 'Ryoushi Rank Zero', ['Action', 'Fantasy', 'Thriller']],
];

const FORMATS: AnimeFormat[] = ['TV', 'TV', 'TV', 'ONA', 'TV', 'MOVIE', 'TV', 'OVA'];
const SEASONS: AnimeSeason[] = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];

const SHOWS: Show[] = NAMES.map(([name, romaji, genres], i) => {
  const format = FORMATS[i % FORMATS.length] as AnimeFormat;
  const releasing = i % 3 === 0;
  const episodes = format === 'MOVIE' ? 1 : format === 'OVA' ? 4 : i % 4 === 1 ? 24 : 12;
  return {
    key: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    name,
    romaji,
    genres,
    format,
    status: releasing ? 'RELEASING' : 'FINISHED',
    season: SEASONS[i % 4] as AnimeSeason,
    year: 2026 - (i % 5),
    episodes,
    aired: releasing ? Math.max(1, Math.round(episodes * 0.6)) : episodes,
    dub: i % 2 === 0,
    score: 62 + ((i * 7) % 30),
    mal: 900000 + i,
    ...(i === 1 ? { aniskip: true } : {}),
    ...(i === 23 ? { removed: true } : {}),
    ...(i === 8 ? { filler: [5, 6] } : {}),
  };
});
// A second season of the first show (the series page's season picker).
// Shows only the second demo site lists (one of them is a villainess romance: never in Recommended).
const SECOND_ONLY: [string, string, string[]][] = [
  ['Abyss Academy Ranker', 'Shin\'en Gakuen Ranker', ['Action', 'Fantasy', 'School']],
  ['Gutter Saint', 'Dobu no Seijo', ['Horror', 'Thriller']],
  ['Velvet Ronin', 'Birodo Ronin', ['Action', 'Adventure']],
  ['Villainess Tea Party', 'Akuyaku Reijou no Ochakai', ['Romance', 'Comedy']],
];
SECOND_ONLY.forEach(([name, romaji, genres], j) => {
  SHOWS.push({
    key: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    name,
    romaji,
    genres,
    format: 'TV',
    status: j % 2 ? 'FINISHED' : 'RELEASING',
    season: SEASONS[j % 4] as AnimeSeason,
    year: 2026 - j,
    episodes: 12,
    aired: j % 2 ? 12 : 7,
    dub: j % 2 === 0,
    score: 70 + j * 5,
    mal: 900200 + j,
    secondOnly: true,
  });
});
SHOWS.push({ ...(SHOWS[0] as Show), key: 'starfall-academy-2', name: 'Starfall Academy Season 2', romaji: 'Hoshifuri Gakuen 2', year: 2026, status: 'RELEASING', episodes: 12, aired: 6, seasonOf: 'starfall-academy', seasonNo: 2, mal: 900100 });
(SHOWS[0] as Show).seasonNo = 1;

/**
 * A long show the way real sites list it (owner, 2026-12-12: "Attack on Titan is one, not 7 different things"): every
 * season, split cour, final season part, a movie and an OVA as its own catalogue title, each carrying the site's show
 * grouping (cluster) and the show's TVDB id, so the app folds them into one show with a season picker. The second
 * demo site lists some of them WITHOUT the grouping (TVDB id only), and "Skybreaker Academy" is a different show that
 * shares a word (its own TVDB id): it must stay apart.
 */
const SKY: [string, string, AnimeFormat, number, number, number?][] = [
  ['Skybreaker', 'Sorawari', 'TV', 2019, 25, 1],
  ['Skybreaker Season 2', 'Sorawari 2nd Season', 'TV', 2020, 12, 2],
  ['Skybreaker Season 3', 'Sorawari Season 3', 'TV', 2021, 12, 3],
  ['Skybreaker Season 3 Part 2', 'Sorawari Season 3 Part 2', 'TV', 2022, 10, 3],
  ['Skybreaker: The Final Season', 'Sorawari: The Final Season', 'TV', 2023, 16, 4],
  ['Skybreaker: The Final Season Part 2', 'Sorawari: The Final Season Part 2', 'TV', 2024, 12, 4],
  ['Skybreaker the Movie: Ember Gate', 'Sorawari Movie: Hinoko no Mon', 'MOVIE', 2022, 1],
  ['Skybreaker OVA', 'Sorawari OVA', 'OVA', 2021, 3],
];
SKY.forEach(([name, romaji, format, year, episodes, seasonNo], j) => {
  SHOWS.push({
    key: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, ''),
    name,
    romaji,
    genres: ['Action', 'Drama', 'Fantasy'],
    format,
    status: j === 5 ? 'RELEASING' : 'FINISHED',
    season: SEASONS[j % 4] as AnimeSeason,
    year,
    episodes,
    aired: j === 5 ? 8 : episodes,
    dub: true,
    score: 88 - j,
    mal: 900300 + j,
    cluster: 'sky',
    pos: j + 1,
    tvdb: 70001,
    listed: true,
    ...(seasonNo ? { seasonNo } : {}),
    ...(format === 'MOVIE' ? { relation: 'SEQUEL' } : format === 'OVA' ? { relation: 'SIDE_STORY' } : {}),
  });
});
SHOWS.push({ key: 'skybreaker-academy', name: 'Skybreaker Academy', romaji: 'Sorawari Gakuen', genres: ['Comedy', 'School'], format: 'TV', status: 'FINISHED', season: 'SPRING', year: 2024, episodes: 12, aired: 12, dub: false, score: 71, mal: 900400, tvdb: 70099, listed: true });
// A show with no grouping or ids at all: only the title fallback ("2nd Season") ties its seasons.
SHOWS.push({ ...(SHOWS.find((x) => x.key === 'hollow-crown-knights') as Show), key: 'hollow-crown-knights-2nd-season', name: 'Hollow Crown Knights 2nd Season', romaji: 'Utsuro no Kanmuri 2nd Season', year: 2025, format: 'TV', episodes: 12, aired: 12, mal: 900500, listed: true });

const showOf = (key: string): Show => {
  const s = SHOWS.find((x) => x.key === key);
  if (!s) throw new AnimeError('Not on the site anymore', 'NOT_FOUND');
  return s;
};

function entryOf(s: Show): AnimeEntry {
  return {
    key: s.key,
    title: { english: s.name, romaji: s.romaji },
    cover: coverArt(s.name),
    banner: bannerArt(s.name),
    color: `#${((hueOf(s.name) * 2731) & 0xffffff).toString(16).padStart(6, '0')}`,
    format: s.format,
    status: s.status,
    season: s.season,
    year: s.year,
    score: s.score,
    popularity: 1000 + s.score * 37,
    episodes: s.episodes,
    counts: { sub: s.aired, ...(s.dub ? { dub: Math.max(0, s.aired - 2) } : {}) },
    duration: s.format === 'MOVIE' ? 110 : 24,
    ids: { mal: s.mal, anilist: s.mal - 800000, ...(s.tvdb ? { tvdb: s.tvdb } : {}) },
    ...(s.cluster ? { cluster: { id: s.cluster, ...(s.pos ? { position: s.pos } : {}) } } : {}),
    // Lists name each title's genres (like anime site 1's): genre grids check them (genre-match.ts).
    genres: [...s.genres],
    ...(s.status === 'RELEASING' ? { nextAiring: { episode: s.aired + 1, at: Math.floor(Date.now() / 1000) + 3 * 86400 } } : {}),
  };
}

const FILTERS: AnimeFilterDef[] = [
  { id: 'sort', name: 'Sort', kind: 'sort', default: 'trending', options: [{ id: 'trending', name: 'Trending' }, { id: 'score', name: 'Score' }, { id: 'newest', name: 'Newest' }, { id: 'title', name: 'Title' }] },
  // Really filters by each title's genres (filtered() below), as the live genre audit would confirm.
  { id: 'genres', name: 'Genres', kind: 'multi', verified: true, options: [...new Set(SHOWS.flatMap((s) => s.genres))].sort().map((g) => ({ id: g, name: g })) },
  { id: 'season', name: 'Season', kind: 'select', options: SEASONS.map((s) => ({ id: s, name: s[0] + s.slice(1).toLowerCase() })) },
  { id: 'year', name: 'Year', kind: 'range', min: 2020, max: 2026 },
  { id: 'format', name: 'Format', kind: 'select', options: [{ id: 'TV', name: 'TV' }, { id: 'MOVIE', name: 'Movie' }, { id: 'OVA', name: 'OVA' }, { id: 'ONA', name: 'ONA' }] },
  { id: 'status', name: 'Status', kind: 'select', options: [{ id: 'RELEASING', name: 'Airing' }, { id: 'FINISHED', name: 'Finished' }] },
];

const PAGE = 10;

function filtered(shows: readonly Show[], query: string, f: AnimeFilters): Show[] {
  const q = query.toLowerCase();
  // A taken-down title drops off the lists and shelves; a search by its name still finds it (a stale index), so its
  // series page shows the Removed state.
  let list = shows.filter((s) => (q ? true : (!s.seasonOf || s.listed) && !s.removed));
  if (q) list = list.filter((s) => s.name.toLowerCase().includes(q) || s.romaji.toLowerCase().includes(q) || s.genres.some((g) => g.toLowerCase() === q));
  const genres = f['genres'];
  if (Array.isArray(genres) && genres.length) list = list.filter((s) => (genres as string[]).every((g) => s.genres.includes(g)));
  if (typeof f['season'] === 'string') list = list.filter((s) => s.season === f['season']);
  if (typeof f['format'] === 'string') list = list.filter((s) => s.format === f['format']);
  if (typeof f['status'] === 'string') list = list.filter((s) => s.status === f['status']);
  const year = f['year'];
  if (Array.isArray(year) && year.length === 2 && typeof year[0] === 'number') list = list.filter((s) => s.year >= (year[0] as number) && s.year <= (year[1] as number));
  const sort = typeof f['sort'] === 'string' ? f['sort'] : 'trending';
  if (sort === 'score') list = [...list].sort((a, b) => b.score - a.score);
  else if (sort === 'newest') list = [...list].sort((a, b) => b.year - a.year);
  else if (sort === 'title') list = [...list].sort((a, b) => a.name.localeCompare(b.name));
  return list;
}

function page(list: Show[], next: string): AnimePage<AnimeEntry> {
  const start = Number(next) || 0;
  const items = list.slice(start, start + PAGE).map(entryOf);
  const hasNext = start + PAGE < list.length;
  return { items, hasNext, ...(hasNext ? { next: String(start + PAGE) } : {}) };
}

/** The made-up site's network delay; the speed harness (tools/perf-ui.ts, `__TN_PERF__`) times the app without it. */
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, (globalThis as { __TN_PERF__?: { noDemoDelay?: boolean } }).__TN_PERF__?.noDemoDelay ? 0 : ms));
/** The site's own answer time: tools/time-taps.ts puts a realistic one on each kind of call (`__TN_PERF__.demoDelay`). */
const siteSleep = (ms: number, what: 'page' | 'stream' = 'page'): Promise<void> => {
  const perf = (globalThis as { __TN_PERF__?: { demoDelay?: (what: string, ms: number) => number } }).__TN_PERF__;
  return perf?.demoDelay ? new Promise((r) => setTimeout(r, perf.demoDelay?.(`anime.${what}`, ms) ?? ms)) : sleep(ms);
};

/**
 * The two made-up sites. The second lists every other show of the first (same AniList ids, so Browse and search
 * merge them into one) plus a few of its own, so the discovery home really merges two sources.
 */
const SITES = {
  'demo-anime': { name: 'Demo Anime', shows: (): Show[] => SHOWS.filter((s) => !s.secondOnly) },
  // Its copies of the long show carry no site grouping (TVDB ids only): the ids tie them.
  'demo-anime-2': { name: 'Demo Anime Two', shows: (): Show[] => SHOWS.filter((s, i) => s.secondOnly || (!s.seasonOf && i % 2 === 1)).map(({ cluster: _site, ...s }) => s) },
} as const;
type SiteId = keyof typeof SITES;
export const DEMO_SOURCE_IDS = Object.keys(SITES) as SiteId[];

/** The generated source (an AnimeSource, like an evaluated adapter). Answers after a short pause, like a site. */
class DemoSource implements AnimeSource {
  private readonly shows: Show[];
  readonly info: Omit<AnimeSourceInfo, 'addedAt'>;

  constructor(id: SiteId) {
    this.shows = SITES[id].shows();
    this.info = {
      id,
      name: SITES[id].name,
      kind: 'js',
    version: '1.0.0',
    lang: 'en',
    site: DEMO_HOST,
      adult: false,
      filters: FILTERS,
      can: { home: true, schedule: true, recent: true, findByIds: true },
    };
  }
  readonly rate = { maxConcurrent: 4, minGapMs: 0 };

  async home(): Promise<AnimeShelf[]> {
    await siteSleep(60);
    const shows = this.shows.filter((s) => !s.removed);
    return [
      { id: 'trending', name: 'Trending Now', items: shows.filter((s) => !s.seasonOf).slice(0, 8).map(entryOf) },
      { id: 'airing', name: 'Airing This Season', items: shows.filter((s) => s.status === 'RELEASING').map(entryOf) },
      { id: 'top', name: 'Top Rated', items: [...shows].sort((a, b) => b.score - a.score).slice(0, 8).map(entryOf) },
    ];
  }

  async catalogue(next: string, filters: AnimeFilters): Promise<AnimePage<AnimeEntry>> {
    await siteSleep(80);
    return page(filtered(this.shows, '', filters), next);
  }

  async search(query: string, next: string, filters: AnimeFilters): Promise<AnimePage<AnimeEntry>> {
    await siteSleep(80);
    return page(filtered(this.shows, query, filters), next);
  }

  async schedule(): Promise<AnimeAiring[]> {
    await siteSleep(40);
    return this.shows.filter((s) => s.status === 'RELEASING').map((s, i) => ({ key: s.key, title: { english: s.name }, cover: coverArt(s.name), episode: s.aired + 1, at: Math.floor(Date.now() / 1000) + (i + 1) * 86400, ids: { mal: s.mal } }));
  }

  async recent(): Promise<AnimeAiring[]> {
    await siteSleep(40);
    const now = Math.floor(Date.now() / 1000);
    return this.shows.filter((s) => s.status === 'RELEASING').flatMap((s, i) => [
      { key: s.key, title: { english: s.name }, cover: coverArt(s.name), episode: s.aired, at: now - (i + 1) * 3600, audio: 'sub' as const, ids: { mal: s.mal } },
      { key: s.key, title: { english: s.name }, cover: coverArt(s.name), episode: s.aired - 1, at: now - (i + 1) * 3600 - 7 * 86400, audio: 'sub' as const, ids: { mal: s.mal } },
    ]);
  }

  async details(key: string): Promise<AnimeDetails> {
    await siteSleep(60);
    const s = showOf(key);
    if (s.removed) throw new AnimeSourceError('REMOVED', 'The site removed this title');
    const family = s.cluster
      ? this.shows.filter((x) => x.cluster === s.cluster && x.format === 'TV' && !x.removed)
      : SHOWS.filter((x) => x.key === s.key || x.key === s.seasonOf || x.seasonOf === (s.seasonOf ?? s.key));
    const related = s.cluster ? this.shows.filter((x) => x.cluster === s.cluster && x.relation && x.key !== s.key).map((x) => ({ ...entryOf(x), relation: x.relation as string })) : [];
    return {
      ...entryOf(s),
      description: `${s.name} is a made-up show from the app's demo source. Nothing here comes from a real site.\n\nIt exists so the series page, the episode list and the player can be tried without a network.`,
      genres: s.genres,
      studios: ['Demo Studio'],
      startDate: `${s.year}-04-05`,
      ...(family.length > 1 ? { seasons: family.map((x) => ({ key: x.key, title: { english: x.name }, cover: coverArt(x.name), year: x.year, number: x.seasonNo ?? 1 })) } : {}),
      ...(related.length ? { related } : {}),
      recommendations: SHOWS.filter((x) => x.key !== s.key && x.genres.some((g) => s.genres.includes(g)) && !x.removed)
        .slice(0, 6)
        .map(entryOf),
    };
  }

  async episodes(key: string): Promise<AnimeEpisode[]> {
    await siteSleep(60);
    const s = showOf(key);
    if (s.removed) throw new AnimeSourceError('REMOVED', 'The site removed this title');
    return Array.from({ length: s.aired }, (_, i) => ({
      number: i + 1,
      title: s.format === 'MOVIE' ? s.name : `Episode ${i + 1}: ${['The First Step', 'Rivals', 'Under the Gate', 'A Quiet Night', 'Breaking Point', 'Old Friends', 'The Long Road', 'Signal Fire', 'Ashes', 'Turnabout', 'The Tower', 'Homecoming'][i % 12]}`,
      image: stillArt(s.name, i + 1),
      duration: s.format === 'MOVIE' ? 110 * 60 : EP_SECONDS,
      airDate: `${s.year}-04-${String(5 + (i % 20)).padStart(2, '0')}`,
      ...(s.filler?.includes(i + 1) ? { filler: true } : {}),
    }));
  }

  async sources(key: string, episode: number): Promise<AnimeSources> {
    await siteSleep(60, 'stream');
    const s = showOf(key);
    const base = `${DEMO_HOST}/stream/${encodeURIComponent(key)}/${episode}`;
    const subs = [
      { url: `${DEMO_HOST}/subs/${encodeURIComponent(key)}/${episode}/en.vtt`, lang: 'en', label: 'English', format: 'vtt' as const, default: true },
      { url: `${DEMO_HOST}/subs/${encodeURIComponent(key)}/${episode}/es.vtt`, lang: 'es', label: 'Español', format: 'vtt' as const },
    ];
    const streams = [
      { url: `${base}/sub/master.m3u8`, type: 'hls' as const, headers: { Referer: `${DEMO_HOST}/` } },
      { url: `${base}/sub/720.m3u8`, type: 'hls' as const, height: 720, headers: { Referer: `${DEMO_HOST}/` } },
    ];
    const variants: AnimeVariant[] = [
      { audio: 'sub', subs: 'soft', provider: 'Demo', servers: [{ name: 'Main', streams }], subtitles: subs, thumbnailsVtt: `${DEMO_HOST}/thumbs/${encodeURIComponent(key)}/${episode}.vtt` },
    ];
    if (s.dub && episode <= Math.max(0, s.aired - 2))
      variants.push({ audio: 'dub', subs: 'soft', provider: 'Demo', servers: [{ name: 'Main', streams: [{ url: `${base}/dub/master.m3u8`, type: 'hls', headers: { Referer: `${DEMO_HOST}/` } }] }], subtitles: [{ ...subs[0], url: subs[0]!.url.replace('/en.vtt', '/en-forced.vtt'), label: 'English (signs)', forced: true }] as AnimeVariant['subtitles'] });
    const skips = s.aniskip
      ? []
      : [
          { kind: 'intro' as const, start: 60, end: 150 },
          { kind: 'outro' as const, start: EP_SECONDS - 110, end: EP_SECONDS - 20 },
        ];
    return { number: episode, variants, skips };
  }

  findByIds(): Promise<string | null> {
    return Promise.resolve(null);
  }
}

// ---- the fake network ----

const pad = (n: number, w = 2): string => String(Math.floor(n)).padStart(w, '0');
const srtTime = (t: number): string => `${pad(t / 3600)}:${pad((t % 3600) / 60)}:${pad(t % 60)},${pad(Math.round((t % 1) * 1000), 3)}`;

/** The site's ".vtt" that is really SRT with {\an8} tags (as many sites serve them): the converter's job. */
function demoSubtitles(lang: string, forced: boolean): string {
  const out: string[] = [];
  const words = lang === 'es' ? ['Vamos', 'Cuidado', 'Ya llegan', '¿Estás bien?', 'No te rindas'] : ['Let’s go', 'Watch out', 'They’re here', 'Are you okay?', 'Don’t give up'];
  let n = 1;
  for (let t = 4; t < EP_SECONDS - 10; t += forced ? 120 : 5) {
    const top = n % 9 === 0;
    const italic = n % 7 === 0;
    const text = forced ? `[Sign: Gate ${n}]` : `${words[n % words.length]} (${Math.floor(t / 60)}:${pad(t % 60)})`;
    out.push(String(n), `${srtTime(t)} --> ${srtTime(t + 3.5)}`, `${top || forced ? '{\\an8}' : ''}${italic ? `<i>${text}</i>` : text}`, '');
    n++;
  }
  return out.join('\n');
}

function demoThumbs(key: string, ep: number): string {
  const lines = ['WEBVTT', ''];
  const step = EP_SECONDS / 100;
  const vtt = (t: number): string => `${pad(t / 3600)}:${pad((t % 3600) / 60)}:${pad(t % 60)}.${pad(Math.round((t % 1) * 1000), 3)}`;
  for (let i = 0; i < 100; i++) lines.push(`${vtt(i * step)} --> ${vtt((i + 1) * step)}`, `/sprite/${encodeURIComponent(key)}/${ep}.svg#xywh=${(i % 10) * 160},${Math.floor(i / 10) * 90},160,90`, '');
  return lines.join('\n');
}

/** The demo's HTTP: demo.invalid and canned AniSkip answers only; anything else is refused (never the network). */
export function demoGet(url: string): Promise<MediaHttpResponse> {
  return Promise.resolve(demoAnswer(url));
}

function demoAnswer(url: string): MediaHttpResponse {
  const ok = (text: string): MediaHttpResponse => ({ status: 200, url, text, headers: {} });
  let m = /^https:\/\/demo\.invalid\/subs\/([^/]+)\/(\d+)\/([a-z-]+)\.vtt$/.exec(url);
  if (m) return ok(demoSubtitles((m[3] as string).slice(0, 2), (m[3] as string).endsWith('forced')));
  m = /^https:\/\/demo\.invalid\/thumbs\/([^/]+)\/(\d+)\.vtt$/.exec(url);
  if (m) return ok(demoThumbs(decodeURIComponent(m[1] as string), Number(m[2])));
  m = /^https:\/\/api\.aniskip\.com\/v2\/skip-times\/(\d+)\/(\d+)/.exec(url);
  if (m)
    return ok(
      JSON.stringify({
        found: true,
        results: [
          { skipType: 'op', interval: { startTime: 30, endTime: 119 } },
          { skipType: 'ed', interval: { startTime: EP_SECONDS - 100, endTime: EP_SECONDS - 10 } },
        ],
      }),
    );
  return { status: 404, url, text: '', headers: {} };
}

// ---- a FileStore on localStorage ----

function browserStore(prefix: string): FileStore {
  const k = (p: string): string => `${FS_PREFIX}${prefix}/${p}`;
  const get = (p: string): string | null => {
    try {
      return localStorage.getItem(k(p));
    } catch {
      return null;
    }
  };
  const keys = (): string[] => {
    const out: string[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(`${FS_PREFIX}${prefix}/`)) out.push(key.slice(`${FS_PREFIX}${prefix}/`.length));
      }
    } catch {
      // nothing stored
    }
    return out;
  };
  return {
    root: `demo:${prefix}`,
    isSynced: prefix === 'synced',
    readText: (p) => Promise.resolve(get(p)),
    writeText: (p, text) => {
      try {
        localStorage.setItem(k(p), text);
      } catch {
        // full: kept nowhere (demo only)
      }
      return Promise.resolve();
    },
    readBase64: () => Promise.resolve(null),
    writeBase64: () => Promise.resolve(),
    exists: (p) => get(p) !== null,
    remove: (p) => {
      try {
        localStorage.removeItem(k(p));
      } catch {
        // gone already
      }
    },
    move: (from, to) => {
      const v = get(from);
      if (v === null) return;
      localStorage.setItem(k(to), v);
      localStorage.removeItem(k(from));
    },
    list: (dir) => [...new Set(keys().filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1).split('/')[0] as string))],
    size: (p) => (get(p) ?? '').length,
    modifiedAt: () => null,
    mkdirp: () => undefined,
    absolute: (p) => `demo:${prefix}/${p}`,
  };
}

/** Clears the demo's library, progress, history and settings (tests start clean). */
export function resetDemo(): void {
  clearDemoStore();
  service = null;
}

let service: Promise<AnimeService> | null = null;

function demoService(): Promise<AnimeService> {
  service ??= (async () => {
    const svc = new AnimeService({
      local: browserStore('local'),
      synced: browserStore('synced'),
      build: (code) => new DemoSource(code.includes('demo-anime-2') ? 'demo-anime-2' : 'demo-anime'),
      get: (url) => demoGet(url),
      pickFile: () => Promise.resolve(null),
      readAbsolute: () => null,
      confirm: () => Promise.resolve(true),
      log: () => undefined,
      now: () => Date.now(),
      sleep,
      timer: { set: (ms, cb) => window.setTimeout(cb, ms), clear: (id) => window.clearTimeout(id) },
    });
    const have = new Set((await svc.sources()).map((s) => s.id));
    for (const id of DEMO_SOURCE_IDS) if (!have.has(id)) await svc.add({ code: `// ${id}` }, { silent: true });
    return svc;
  })();
  return service;
}

type Args = Record<string, unknown> & { sourceId: string; key: string };

/** The anime.* methods, answered by the engine on the demo store (same names and shapes as the core). */
export async function demoCall<T>(method: string, raw: unknown): Promise<T> {
  const a = (raw ?? {}) as Args;
  const s = await demoService();
  const table: Record<string, () => Promise<unknown>> = {
    'anime.sources': () => s.sources(),
    'anime.add': () => Promise.resolve(null),
    'anime.remove': () => Promise.resolve({ removed: false }),
    'anime.home': () => s.home(a.sourceId),
    'anime.list': () => s.list(a),
    'anime.schedule': () => s.schedule(a.sourceId, a['week'] as number),
    'anime.details': () => s.details(a.sourceId, a.key),
    'anime.franchise': () => s.franchise(a.sourceId, a.key),
    'anime.groupsOf': () => s.groupsOf(a['refs']),
    'anime.episodes': () => s.episodes(a.sourceId, a.key),
    'anime.streams': () => s.streams(a as never),
    'anime.subtitle': () => s.subtitle(a.sourceId, a['url'] as string, a['headers'] as Record<string, string>),
    'anime.thumbnails': () => s.thumbnails(a.sourceId, a['url'] as string, a['headers'] as Record<string, string>),
    'anime.library.get': () => s.libraryGet(),
    'anime.library.add': () => s.libraryAdd(a.sourceId, a['entry'], a['list']),
    'anime.library.setList': () => s.setList(a.sourceId, a.key, a['list']),
    'anime.library.setLists': () => s.setLists(a['lists'], a['moveTo']),
    'anime.library.remove': () => s.libraryRemove(a.sourceId, a.key),
    'anime.progress.set': () => s.progressSet(a as never),
    'anime.progress.get': () => s.progressGet(a.sourceId, a.key),
    'anime.progress.mark': () => s.progressMark(a.sourceId, a.key, a['episodes'], a['watched'] === true),
    'anime.bookmarks.set': () => s.bookmarksSet(a.sourceId, a.key, a['episodes'], a['bookmarked'] === true),
    'anime.migrate': () => s.migrate(raw as never),
    'anime.history.list': () => s.historyList(a['limit'] as number),
    'anime.history.remove': () => s.historyRemove(a),
    'anime.updates.list': () => s.updates(a['refresh'] === true),
    // Settings › Anime › Update Checks apply to the demo's check too (ongoing only, skip unstarted / episodes left).
    'anime.updates.check': async () => {
      const set = await callCore<{ ongoingOnly?: boolean; skipUnstarted?: boolean; skipUnread?: boolean }>('updates.sections.get', { section: 'anime' }).catch(() => null);
      return s.checkNow({ ongoingOnly: set?.ongoingOnly === true, skip: { skipUnstarted: set?.skipUnstarted === true, skipUnread: set?.skipUnread === true } });
    },
    'anime.prefs.get': () => s.prefsGet(a.sourceId, a.key),
    'anime.prefs.set': () => s.prefsSet(a.sourceId, a.key, a['prefs']),
    'anime.settings.get': () => s.settings(),
    'anime.settings.set': () => s.setSettings(raw),
    'anime.downloads.list': () => s.downloads.list(),
    'anime.downloads.add': () => s.downloads.add(raw),
    'anime.downloads.start': () => s.downloads.start(a['id']),
    'anime.downloads.progress': () => s.downloads.progress(a['id'], a['progress'], a['bytes']),
    'anime.downloads.finish': () => s.downloads.finish(raw),
    'anime.downloads.pause': () => s.downloads.pause(a['ids']),
    'anime.downloads.resume': () => s.downloads.resume(a['ids'], a['running']),
    'anime.downloads.remove': () => s.downloads.remove(a['ids']),
    'anime.downloads.local': () => s.downloads.local(a.sourceId, a.key, a['episode']),
    'anime.downloads.autoNew': () => s.downloads.autoNew(raw),
    'anime.downloads.sweep': () => s.downloads.sweep(raw),
  };
  const run = table[method];
  if (!run) throw Object.assign(new Error(`Unknown method ${method}`), { code: 'UNKNOWN_METHOD' });
  try {
    return (await run()) as T;
  } catch (err) {
    throw animeWireError(err);
  }
}
