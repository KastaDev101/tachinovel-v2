/**
 * One show, not seven (owner, 2026-12-12: "Attack on Titan is one, not 7 different things"). Sites list every season,
 * split cour, "Final Season Part N", movie and OVA of a show as its own title; this groups them into one show. Pure
 * (no IO), so the engine (service.ts) and the screens use the same rules.
 *
 * How a grouping is decided, strongest first (each member records the strongest evidence that tied it in; a group's
 * `by` is the weakest one it needed, so it is never over-claimed):
 *   site      the site's own show grouping on its list items (anime site 1: show_cluster_id, adapter `cluster`)
 *   seasons   the site's own season list on a series page (details.seasons)
 *   library   seasons the user's library already merged (library entries' `members`, synced and in backups)
 *   tvdb      the same TVDB series id (TVDB keeps one series per show, all seasons inside it)
 *   tmdb      the same TMDB TV id (likewise)
 *   relation  a sequel / prequel / parent / side-story MOVIE, OVA, special or ONA in the site's related list
 *   title     fallback only: the same title once season words are stripped ("Season 2", "2nd Season", "Part 2",
 *             "Final Season", "Cour 2", roman numerals, "... Arc"), and only when at least one of the two carried such
 *             words (two plain identical titles, e.g. a 1969 and a 2019 remake, never merge by title)
 * Never merged: two groups that each carry a TVDB (or TMDB) id and share none, unless the site itself says so (site,
 * seasons, library): different shows that happen to share words stay apart.
 */
import type { AnimeFormat, AnimeGroupBasis, AnimeGroupTag, AnimeIds, AnimeSeasonKind, AnimeTitle } from './contract.ts';

export const GROUP_BASES: readonly AnimeGroupBasis[] = ['site', 'seasons', 'library', 'tvdb', 'tmdb', 'relation', 'title'];
const rank = (b: AnimeGroupBasis): number => GROUP_BASES.indexOf(b);
/** The site said it itself: merges even across different TVDB/TMDB ids. */
const FORCED: ReadonlySet<AnimeGroupBasis> = new Set(['site', 'seasons', 'library']);
/** Relations that make a movie/OVA/special part of the same show. */
const SAME_SHOW_RELATIONS: ReadonlySet<string> = new Set(['SEQUEL', 'PREQUEL', 'PARENT', 'SIDE_STORY']);
const EXTRA_FORMATS: ReadonlySet<AnimeFormat> = new Set(['MOVIE', 'OVA', 'SPECIAL', 'ONA', 'TV_SHORT']);
/** Keys listed in a group tag (the screens' de-duplication across pages). */
export const TAG_KEYS_MAX = 60;
/** Shows remembered on this device (the oldest seen go first; library shows are observed again on every load). */
export const FRANCHISE_MAX = 4000;

// ---- titles ----

const ROMAN = 'II|III|IV|V|VI|VII|VIII|IX|X';
const ORD = '\\d+(?:st|nd|rd|th)';
const WORDNUM = 'One|Two|Three|Four|Five|Six';
/** Season words at the END of a title, applied until nothing more comes off. */
const TAIL: RegExp[] = [
  // "(Season 2)", "(2nd Season)", "[Part 2]"
  new RegExp(`\\s*[([](?:(?:Season|Series|Cour|Part)\\s*\\d+|${ORD}\\s+(?:Season|Cour|Part))[)\\]]$`, 'i'),
  // "The Final Season Part 2", "Final Season: Kanketsu-hen", "Final Season THE FINAL CHAPTERS"
  /(?:\s*:\s*|\s+[-–—]\s*|\s+)(?:The\s+)?Final\s+(?:Season|Chapters?)(?:\b.*)?$/i,
  // "... Arc", "... -hen" (a named part: "Entertainment District Arc", "Yuukaku-hen")
  /\s*[:\-–—]\s*[^:\-–—]*\b(?:Arc|Saga)$/i,
  /\s*[:\-–—]?\s*\S+-hen$/i,
  // "Season 2", "Season 2 Part 2", "S2", "Series 3"
  /(?:\s*:\s*|\s+[-–—]\s*|\s+)(?:Season|Series)\s*\d+(?:\s+(?:Part|Cour)\s*(?:\d+|[IVX]+))?$/i,
  /(?:\s*:\s*|\s+[-–—]\s*|\s+)S\d{1,2}$/i,
  // "2nd Season", "3rd Season Part 2", "2nd Cour", "2nd Part"
  new RegExp(`(?:\\s*:\\s*|\\s+[\\-–—]\\s*|\\s+)${ORD}\\s+(?:Season|Cour|Part)(?:\\s+(?:Part|Cour)\\s*\\d+)?$`, 'i'),
  // "Part 2", "Part II", "Part Two", "Cour 2"
  new RegExp(`(?:\\s*:\\s*|\\s+[\\-–—]\\s*|\\s+)(?:Part|Cour)\\s*(?:\\d+|${ROMAN}|${WORDNUM})$`, 'i'),
  // a movie / OVA / specials label: "the Movie: Mugen Train", "Movie 2", "OVA", "Specials", "Recap"
  /(?:\s*:\s*|\s+[-–—]\s*|\s+)(?:the\s+)?Movie(?:\s*\d+)?(?:\s*[:\-–—].*)?$/i,
  /(?:\s*:\s*|\s+[-–—]\s*|\s+)(?:OVA|OAD|ONA|Specials?|Recap|Picture Drama)s?$/i,
  // a trailing roman numeral ("Overlord IV") or a single digit 2-9 ("Yuru Camp 2")
  new RegExp(`\\s+(?:${ROMAN})$`),
  /\s+[2-9]$/,
];

/** A title with its season words removed: `base` keeps the casing (a show's name), `marked` = something came off. */
export function stripSeason(title: string): { base: string; rest: string; marked: boolean } {
  const original = title.trim();
  let base = original;
  for (let guard = 0; guard < 6; guard++) {
    let changed = false;
    for (const re of TAIL) {
      const next = base.replace(re, '').trim();
      // Never strip a title down to nothing (or a lone word fragment): "86", "Movie" stay as they are.
      if (next !== base && next.replace(/[^\p{L}\p{N}]/gu, '').length >= 2) {
        base = next;
        changed = true;
      }
    }
    if (!changed) break;
  }
  base = base.replace(/[\s:,]+$/, '').trim();
  const rest = original.slice(base.length).replace(/^[\s:\-–—,]+/, '').trim();
  return { base, rest, marked: base !== original };
}

/** Lowercase, accents and punctuation dropped, "×" as "x", spaces collapsed, a leading "the" dropped. */
export function normTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[×✕]/g, 'x')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^the /, '');
}

const shown = (t: AnimeTitle | undefined): string => t?.english || t?.romaji || t?.native || '';

// ---- the index ----

/** One show as the engine last saw it, with the evidence that ties it to others. Stored on the device. */
export interface FranchiseMember {
  sid: string;
  key: string;
  title: AnimeTitle;
  cover?: string;
  year?: number;
  format?: AnimeFormat;
  /** Season number (the site's season list). */
  number?: number;
  episodes?: number;
  /** The site's own show grouping and the position in it. */
  site?: string;
  pos?: number;
  tvdb?: number;
  tmdb?: number;
  /** Keys this one is tied to by the site's season list, its related list or the library. */
  links?: [string, AnimeGroupBasis][];
  /** Last seen (epoch ms): the oldest go first past FRANCHISE_MAX. */
  at: number;
}

export interface FranchiseFile {
  schemaVersion: 1;
  members: Record<string, FranchiseMember>;
}

export interface FranchiseGroup {
  id: string;
  name: string;
  by: AnimeGroupBasis;
  members: (FranchiseMember & { by: AnimeGroupBasis })[];
}

const mkey = (sid: string, key: string): string => `k|${sid}|${key}`;

/** The entry facts the index keeps (an AnimeEntry, a library entry or a season link fits). */
export interface ObservedShow {
  key: string;
  title?: AnimeTitle;
  cover?: string;
  year?: number;
  format?: AnimeFormat;
  episodes?: number;
  ids?: AnimeIds;
  cluster?: { id: string; position?: number };
  number?: number;
}

export class FranchiseIndex {
  private readonly file: FranchiseFile;
  private dirty = true;
  private parent = new Map<string, string>();
  private tv = new Map<string, Set<number>>();
  private tm = new Map<string, Set<number>>();
  private memberBy = new Map<string, AnimeGroupBasis>();
  private groups = new Map<string, string[]>();
  /** Something changed since the file was saved. */
  changed = false;

  constructor(file?: FranchiseFile | null) {
    this.file = file && file.schemaVersion === 1 && file.members && typeof file.members === 'object' ? file : { schemaVersion: 1, members: {} };
  }

  toJSON(): FranchiseFile {
    return this.file;
  }

  /** Remember a show (from a list, a series page, the library). Returns its member key. */
  observe(sid: string, e: ObservedShow, now: number): string {
    const k = mkey(sid, e.key);
    const old = this.file.members[k];
    const m: FranchiseMember = { ...(old ?? { sid, key: e.key, title: {} }), at: now };
    if (e.title && shown(e.title)) m.title = e.title;
    if (e.cover) m.cover = e.cover;
    if (e.year) m.year = e.year;
    if (e.format) m.format = e.format;
    if (e.episodes) m.episodes = e.episodes;
    if (typeof e.number === 'number' && e.number > 0) m.number = e.number;
    if (e.cluster?.id) {
      m.site = String(e.cluster.id);
      if (typeof e.cluster.position === 'number') m.pos = e.cluster.position;
    }
    const tvdb = e.ids?.tvdb;
    const tmdb = e.ids?.tmdb;
    if (typeof tvdb === 'number' && tvdb > 0) m.tvdb = tvdb;
    if (typeof tmdb === 'number' && tmdb > 0) m.tmdb = tmdb;
    // Only a new show or new facts need saving (and a rebuild); "seen again" alone is kept in memory.
    if (!old || JSON.stringify(old) !== JSON.stringify({ ...m, at: old.at })) {
      this.dirty = true;
      this.changed = true;
    }
    this.file.members[k] = m;
    return k;
  }

  /** Tie two shows of one source (`by`: the site's season list, its related list, or the library). */
  link(sid: string, a: string, b: string, by: AnimeGroupBasis): void {
    if (a === b) return;
    const ma = this.file.members[mkey(sid, a)] ?? (this.file.members[mkey(sid, a)] = { sid, key: a, title: {}, at: 0 });
    const links = (ma.links ??= []);
    const have = links.find((l) => l[0] === b);
    if (have && rank(have[1]) <= rank(by)) return;
    if (have) have[1] = by;
    else links.push([b, by]);
    if (links.length > 200) links.splice(0, links.length - 200);
    this.dirty = true;
    this.changed = true;
  }

  /** The site's season list of a series page: every season tied to the others. */
  observeSeasons(sid: string, key: string, seasons: readonly ObservedShow[], now: number): void {
    if (seasons.length < 2) return;
    this.observe(sid, { key }, now);
    for (const s of seasons) {
      if (!s.key) continue;
      this.observe(sid, s, now);
      if (s.key !== key) this.link(sid, key, s.key, 'seasons');
    }
  }

  /** The site's related list: sequel / prequel / parent / side-story movies, OVAs and specials join the show. */
  observeRelated(sid: string, key: string, related: readonly (ObservedShow & { relation?: string })[], now: number): void {
    for (const r of related) {
      if (!r.key || !r.relation || !SAME_SHOW_RELATIONS.has(r.relation.toUpperCase()) || !r.format || !EXTRA_FORMATS.has(r.format)) continue;
      this.observe(sid, r, now);
      this.link(sid, key, r.key, 'relation');
    }
  }

  /** Drops the shows seen longest ago past `max` (never one in `keep`). */
  trim(max = FRANCHISE_MAX, keep: ReadonlySet<string> = new Set()): void {
    const all = Object.entries(this.file.members);
    if (all.length <= max) return;
    all.sort((a, b) => a[1].at - b[1].at);
    let drop = all.length - max;
    for (const [k] of all) {
      if (drop <= 0) break;
      if (keep.has(k)) continue;
      delete this.file.members[k];
      drop--;
    }
    this.dirty = true;
    this.changed = true;
  }

  // ---- union-find, rebuilt from the members when something changed ----

  private find(x: string): string {
    let r = x;
    for (let p = this.parent.get(r); p !== undefined && p !== r; p = this.parent.get(r)) r = p;
    // path halving on the way back
    let y = x;
    while (y !== r) {
      const p = this.parent.get(y) as string;
      this.parent.set(y, r);
      y = p;
    }
    return r;
  }

  private node(x: string): void {
    if (this.parent.has(x)) return;
    this.parent.set(x, x);
    const m = /^tvdb\|.*\|(\d+)$/.exec(x);
    if (m) this.tv.set(x, new Set([Number(m[1])]));
    const n = /^tmdb\|.*\|(\d+)$/.exec(x);
    if (n) this.tm.set(x, new Set([Number(n[1])]));
  }

  private static clash(a: Set<number> | undefined, b: Set<number> | undefined): boolean {
    if (!a?.size || !b?.size) return false;
    for (const x of a) if (b.has(x)) return false;
    return true;
  }

  /** Joins two sets; refused (false) when both carry TVDB/TMDB ids and share none, unless the site said so. */
  private union(a: string, b: string, by: AnimeGroupBasis): boolean {
    this.node(a);
    this.node(b);
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return true;
    if (!FORCED.has(by) && (FranchiseIndex.clash(this.tv.get(ra), this.tv.get(rb)) || FranchiseIndex.clash(this.tm.get(ra), this.tm.get(rb)))) return false;
    // The smaller token stays the root (a stable id as long as the same shows are in it).
    const [root, child] = ra < rb ? [ra, rb] : [rb, ra];
    this.parent.set(child, root);
    for (const map of [this.tv, this.tm]) {
      const c = map.get(child);
      if (!c) continue;
      const r = map.get(root) ?? new Set<number>();
      for (const v of c) r.add(v);
      map.set(root, r);
      map.delete(child);
    }
    return true;
  }

  private note(k: string, by: AnimeGroupBasis): void {
    const had = this.memberBy.get(k);
    if (!had || rank(by) < rank(had)) this.memberBy.set(k, by);
  }

  private rebuild(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.parent = new Map();
    this.tv = new Map();
    this.tm = new Map();
    this.memberBy = new Map();
    const members = Object.entries(this.file.members);
    for (const [k] of members) this.node(k);
    // Forced evidence first (the site's own word), then ids, relations, and the title fallback last.
    const bySite = new Map<string, string>();
    for (const [k, m] of members) {
      if (!m.site) continue;
      const g = `g|${m.sid}|${m.site}`;
      const first = bySite.get(g);
      if (first) {
        this.union(k, g, 'site');
        this.note(k, 'site');
        this.note(first, 'site');
      } else {
        bySite.set(g, k);
        this.union(k, g, 'site');
      }
    }
    const linked = (kinds: ReadonlySet<AnimeGroupBasis>): void => {
      for (const [k, m] of members)
        for (const [other, by] of m.links ?? []) {
          if (!kinds.has(by)) continue;
          const o = mkey(m.sid, other);
          if (!this.file.members[o]) continue;
          if (this.union(k, o, by)) {
            this.note(k, by);
            this.note(o, by);
          }
        }
    };
    linked(FORCED);
    for (const kind of ['tvdb', 'tmdb'] as const) {
      // Within one source: the same show on two sources stays two entries (each source's own keys and episodes).
      const seen = new Map<string, string>();
      for (const [k, m] of members) {
        const id = m[kind];
        if (!id) continue;
        const tok = `${kind}|${m.sid}|${id}`;
        const first = seen.get(tok);
        if (this.union(k, tok, kind) && first) {
          this.note(k, kind);
          this.note(first, kind);
        }
        if (!first) seen.set(tok, k);
      }
    }
    linked(new Set<AnimeGroupBasis>(['relation']));
    // Title fallback: same stripped title within a source, one of them marked, the marked one not older.
    const buckets = new Map<string, { k: string; m: FranchiseMember; marked: boolean }[]>();
    for (const [k, m] of members) {
      if (m.format === 'MUSIC') continue;
      const seenBase = new Set<string>();
      for (const t of [m.title.english, m.title.romaji]) {
        if (!t) continue;
        const s = stripSeason(t);
        const b = `${m.sid}|${normTitle(s.base)}`;
        if (!normTitle(s.base) || seenBase.has(b)) continue;
        seenBase.add(b);
        const list = buckets.get(b) ?? [];
        list.push({ k, m, marked: s.marked });
        buckets.set(b, list);
      }
    }
    for (const list of buckets.values()) {
      if (list.length < 2 || list.length > 80) continue;
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i] as (typeof list)[number];
          const b = list[j] as (typeof list)[number];
          if (!a.marked && !b.marked) continue;
          // An unmarked title is the first season: a "Season 2" listed as older than it is a different show.
          const plain = !a.marked ? a : !b.marked ? b : null;
          const marked = plain === a ? b : a;
          if (plain && plain.m.year && marked.m.year && marked.m.year < plain.m.year) continue;
          if (this.union(a.k, b.k, 'title')) {
            this.note(a.k, 'title');
            this.note(b.k, 'title');
          }
        }
    }
    this.groups = new Map();
    for (const [k] of members) {
      const r = this.find(k);
      const g = this.groups.get(r) ?? [];
      g.push(k);
      this.groups.set(r, g);
    }
  }

  /** The show a title belongs to (null when the index has never seen it). */
  group(sid: string, key: string): FranchiseGroup | null {
    this.rebuild();
    const k = mkey(sid, key);
    if (!this.file.members[k]) return null;
    const keys = this.groups.get(this.find(k)) ?? [k];
    const members = keys.map((x) => ({ ...(this.file.members[x] as FranchiseMember), by: this.memberBy.get(x) ?? 'title' }));
    const by = members.length < 2 ? 'site' : members.reduce<AnimeGroupBasis>((w, m) => (rank(m.by) > rank(w) ? m.by : w), 'site');
    return { id: this.find(k), name: franchiseName(members), by, members };
  }

  /** The screens' tag: only for a title that is one of several (a lone show needs none). */
  tag(sid: string, key: string): AnimeGroupTag | undefined {
    const g = this.group(sid, key);
    if (!g || g.members.length < 2) return undefined;
    // Split cours and "Part 2"s of one season count once ("Season 3" and "Season 3 Part 2" are one season).
    const order = orderSeasons(g.members);
    const seasons = new Set(order.filter((m) => m.kind === 'season').map((m) => m.label)).size;
    const extras = order.filter((m) => m.kind !== 'season').length;
    return { id: g.id, name: g.name, by: g.by, count: g.members.length, seasons, extras, keys: g.members.slice(0, TAG_KEYS_MAX).map((m) => m.key) };
  }
}

/** The show's name: its first TV season's title with the season words off. */
export function franchiseName(members: readonly Pick<FranchiseMember, 'title' | 'format' | 'number' | 'year' | 'pos'>[]): string {
  const titled = members.filter((m) => shown(m.title));
  const order = [...titled].sort((a, b) => {
    const tv = (m: (typeof members)[number]): number => (m.format === 'TV' || m.format === 'ONA' || m.format === 'TV_SHORT' || !m.format ? 0 : 1);
    return tv(a) - tv(b) || (a.number ?? 99) - (b.number ?? 99) || (a.pos ?? 999) - (b.pos ?? 999) || (a.year ?? 9999) - (b.year ?? 9999) || shown(a.title).length - shown(b.title).length;
  });
  const first = order[0];
  return first ? stripSeason(shown(first.title)).base || shown(first.title) : '';
}

export function seasonKind(format: AnimeFormat | undefined): AnimeSeasonKind {
  if (format === 'MOVIE') return 'movie';
  if (format === 'OVA') return 'ova';
  if (format === 'SPECIAL' || format === 'MUSIC') return 'special';
  return 'season';
}

const KIND_ORDER: Record<AnimeSeasonKind, number> = { season: 0, movie: 1, ova: 2, special: 3 };
const KIND_LABEL: Record<Exclude<AnimeSeasonKind, 'season'>, string> = { movie: 'Movie', ova: 'OVA', special: 'Special' };

const ROMAN_VALUE: Record<string, number> = { II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };

/** The season number a title says ("Season 3 Part 2" → 3, "2nd Season" → 2, "Overlord IV" → 4), if any. */
export function seasonNumberOf(title: string): number | undefined {
  const t = title.trim();
  const m = /\b(?:Season|Series)\s*(\d{1,2})\b/i.exec(t) ?? /\b(\d{1,2})(?:st|nd|rd|th)\s+Season\b/i.exec(t) ?? /\(Season\s*(\d{1,2})\)/i.exec(t);
  if (m) return Number(m[1]);
  // A roman numeral after the name ("Overlord IV"), never a part's ("... Part II").
  const r = /\b(?:Part|Cour)\s+[IVX]+$/i.test(t) ? null : new RegExp(`\\s(${ROMAN})(?:\\s+(?:Part|Cour)\\s*\\S+)?$`).exec(t);
  if (r) return ROMAN_VALUE[r[1] as string];
  const d = /\b(?:Part|Cour)\s+\d+$/i.test(t) ? null : /\s([2-9])$/.exec(t);
  return d ? Number(d[1]) : undefined;
}

/** "The Final Season Part 2" → "the final season": parts and cours of one season share it. */
const seasonStem = (detail: string): string => normTitle(detail.replace(new RegExp(`\\s*(?:Part|Cour)\\s*(?:\\d+|${ROMAN}|${WORDNUM})$`, 'i'), ''));

/** Picker order: seasons by number (else the site's order, else year), then movies, OVAs and specials by year. */
export function orderSeasons<T extends Pick<FranchiseMember, 'format' | 'number' | 'pos' | 'year' | 'title'>>(items: readonly T[]): (T & { kind: AnimeSeasonKind; label: string; detail: string })[] {
  // The season number the site gave (its season list), else the one the title says.
  const num = (m: T): number | undefined => m.number ?? seasonNumberOf(shown(m.title));
  const sorted = [...items].sort((a, b) => {
    const ka = KIND_ORDER[seasonKind(a.format)];
    const kb = KIND_ORDER[seasonKind(b.format)];
    // Season numbers when both have one, else the year (every list item has one), else the site's own order.
    if (ka !== kb) return ka - kb;
    const na = num(a);
    const nb = num(b);
    if (na && nb && na !== nb) return na - nb;
    if (a.year && b.year && a.year !== b.year) return a.year - b.year;
    return (a.pos ?? 999) - (b.pos ?? 999) || (a.number ?? 999) - (b.number ?? 999) || shown(a.title).localeCompare(shown(b.title));
  });
  // Unnumbered seasons count on from the one before; a "Part 2" of the same season keeps its number.
  let last = 0;
  let lastStem: string | null = null;
  const name = franchiseName(items);
  return sorted.map((it) => {
    const kind = seasonKind(it.format);
    const full = shown(it.title);
    // What sets this one apart from the show's name ("The Final Season Part 2", "Mugen Train").
    const detail = name && normTitle(full).startsWith(normTitle(name)) ? full.slice(Math.min(full.length, name.length)).replace(/^[\s:\-–—,]+/, '').trim() : full;
    if (kind === 'season') {
      const stem = seasonStem(detail);
      const n = num(it) ?? (lastStem !== null && stem === lastStem ? last : last + 1);
      last = Math.max(last, n);
      lastStem = stem;
      return { ...it, kind, label: `Season ${n}`, detail };
    }
    return { ...it, kind, label: KIND_LABEL[kind], detail: detail || full };
  });
}
