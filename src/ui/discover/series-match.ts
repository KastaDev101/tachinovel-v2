/**
 * Is it the same series? Pure, no app imports (unit-tested in tests/series-match.test.ts). The merged Manhwa homes,
 * search and genre grids (src/ui/manga/discover.tsx), the library's "already in your library" check and Migrate
 * (src/ui/migrate) all match through here, so a series listed under slightly different titles on two sources is one
 * tile, one library entry and one migration target:
 *
 *   "Foo Bar" = "Foo Bar: Infinite Quest" = "FOO BAR (Official)" = "Foo Bar [Remake]" = "Foo Bar Season 2" = "Foo-Bar"
 *
 * How (parseTitle → titleScore → sameSeries):
 *   - normalize: accents, case, punctuation, bracketed edition tags, "official"/"remake"/... at the end, season/part
 *     markers (kept aside as a number), a leading "the", romanization quirks (ou/oo → o, uu → u, "wo" → "o"), roman
 *     numerals II-IX as digits;
 *   - compare the whole title, the main title (before ": ", " - ", "–", "|", "~") and every alt title, token-set
 *     similarity (typos of one letter in long words allowed) and letter pairs;
 *   - guards that keep different series apart: different numbers ("2" vs "3", "Foo 2" vs "Foo"), different seasons,
 *     a novel vs a comic, short generic titles ("Hero") only on an exact match AND something that agrees, a different
 *     author when both are known (Latin names only: "Chugong" vs a Hangul spelling is not a contradiction);
 *   - tie-breakers when the titles alone are borderline: author, chapter-count closeness, the covers' dHash.
 * The AniList-id rule stays: same id = same series, different ids = different.
 */

// ---------------------------------------------------------------- normalizing

export interface ParsedTitle {
  /** Normalized: edition tags and season markers out, words single-spaced. */
  full: string;
  /** `full` without spaces ("re birth" = "rebirth"). */
  compact: string;
  /** Normalized main title (before a subtitle separator), '' when there is no subtitle. */
  main: string;
  mainCompact: string;
  /** Words without little ones (the, of, a...). */
  words: string[];
  mainWords: string[];
  /** Numbers in the title (years left out), and in the main title. */
  nums: string[];
  mainNums: string[];
  /** "Season 2", "Part II", "2nd Season". */
  season?: number;
  /** A novel ("(Novel)", "[LN]", "Web Novel"), never the same as its comic. */
  novel: boolean;
  /** Too short or too common to match on its own words ("Hero", "Boss", "Love"). */
  generic: boolean;
  mainGeneric: boolean;
}

const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'on', 'and', 'at', 'for', 'with', 'is', 's', 'no', 'ga', 'wa', 'o', 'de']);
const GENERIC = new Set(['love', 'hero', 'heroes', 'boss', 'god', 'gods', 'king', 'queen', 'devil', 'demon', 'monster', 'angel', 'dragon', 'my', 'me', 'you', 'girl', 'boy', 'lady', 'lord', 'master', 'player', 'hunter', 'villain', 'princess', 'prince', 'magic', 'sword', 'level', 'life', 'world', 'return', 'secret', 'school', 'academy']);
/** Edition words dropped from the end of a title (and "official" from the start). */
const EDITION = /\s+(?:official|remake|remastered|uncensored|censored|uncut|raw|raws|colou?red|full colou?r|webtoon|manhwa|manhua|manga|comic|comics|english|eng|hd|digital|scan|scans|scanlation|complete|completed|ongoing)$/;
const ROMAN: Record<string, string> = { ii: '2', iii: '3', iv: '4', vi: '6', vii: '7', viii: '8', ix: '9' };
const SEASON_RE = /\b(?:season|series|part|book|arc|vol(?:ume)?)\s*[.:#-]?\s*(\d+|[ivx]{1,4})\b|\b(\d+)(?:st|nd|rd|th)\s+(?:season|part)\b|\bs(\d{1,2})\b/;
const NOVEL_RE = /\b(?:light\s+novel|web\s*novel|novel|ln|wn)\b/;
const SEPARATOR = /\s*(?::|\||｜|–|—|~|～|・)\s*|\s+-\s+/;

function romanToNum(s: string): number {
  if (/^\d+$/.test(s)) return Number(s);
  const v: Record<string, number> = { i: 1, v: 5, x: 10 };
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const a = v[s[i] as string] ?? 0;
    const b = v[s[i + 1] as string] ?? 0;
    n += a < b ? -a : a;
  }
  return n;
}

/** Accents, case, ×, &, apostrophes; brackets kept (they are removed later, after the season and novel checks). */
function baseClean(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[×✕]/g, ' x ')
    .replace(/&/g, ' and ')
    .replace(/[’'`´]/g, '')
    .replace(/[「」『』“”"]/g, ' ');
}

/** Words of a cleaned string: punctuation out, roman numerals as digits, edition words and a leading "the" dropped. */
function wordsOf(raw: string): string[] {
  let s = raw
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .map((w) => ROMAN[w] ?? w)
    .join(' ');
  for (let prev = ''; prev !== s; ) {
    prev = s;
    s = s.replace(EDITION, '').replace(/^official\s+/, '');
  }
  s = s.replace(/^the\s+/, '');
  return s ? s.split(' ') : [];
}

/** Romanization evened out (ou/oo → o, uu → u, "wo" → "o"), so "Kyuukyoku" = "Kyūkyoku" = "Kyukyoku". */
const romanize = (words: readonly string[]): string =>
  words.map((w) => (w === 'wo' ? 'o' : /^\d/.test(w) ? w : w.replace(/ou/g, 'o').replace(/oo/g, 'o').replace(/uu/g, 'u').replace(/aa/g, 'a').replace(/ii/g, 'i'))).join(' ');

const isYear = (n: string): boolean => /^(?:19|20)\d\d$/.test(n);
const numsOf = (words: readonly string[]): string[] => words.filter((w) => /^\d+$/.test(w) && !isYear(w)).map((w) => String(Number(w)));

function isGeneric(compact: string, words: readonly string[]): boolean {
  if (compact.length < 6) return true;
  if (words.length <= 1 && compact.length < 9) return true;
  return words.length > 0 && words.every((w) => GENERIC.has(w) || STOP.has(w));
}

const parsed = new Map<string, ParsedTitle>();

/** A title taken apart for matching (cached: the same titles come back on every merge). */
export function parseTitle(raw: string): ParsedTitle {
  const hit = parsed.get(raw);
  if (hit) return hit;
  let s = baseClean(raw);
  const novel = NOVEL_RE.test(s);
  let season: number | undefined;
  const m = SEASON_RE.exec(s);
  if (m) {
    const n = romanToNum(m[1] ?? m[2] ?? m[3] ?? '');
    if (n > 0) season = n;
    s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length);
  }
  // Bracketed tags: "(Official)", "[Remake]", "(2011)", "【完结】", an alt title in brackets.
  s = s.replace(/[[(（{【][^\])）}】]*[\])）}】]/g, ' ');
  if (novel) s = s.replace(NOVEL_RE, ' ');
  // The main title: before the first separator whose left side is a real title (not "Re" in "Re:Zero").
  let mainRaw = '';
  const sep = SEPARATOR.exec(s);
  if (sep && sep.index > 0) {
    const left = s.slice(0, sep.index);
    const leftWords = wordsOf(left);
    if (leftWords.join('').length >= 4 && !(leftWords.length === 1 && leftWords[0] === 're')) mainRaw = left;
  }
  const rawWords = wordsOf(s);
  const full = romanize(rawWords);
  const fullWords = full ? full.split(' ') : [];
  const rawMain = mainRaw ? wordsOf(mainRaw) : [];
  const main = romanize(rawMain);
  const mainWords = main ? main.split(' ') : [];
  const out: ParsedTitle = {
    full,
    compact: full.replace(/ /g, ''),
    main: main && main !== full ? main : '',
    mainCompact: main && main !== full ? main.replace(/ /g, '') : '',
    words: fullWords.filter((w) => !STOP.has(w)),
    mainWords: mainWords.filter((w) => !STOP.has(w)),
    nums: numsOf(fullWords),
    mainNums: numsOf(mainWords),
    ...(season !== undefined ? { season } : {}),
    novel,
    mainGeneric: rawMain.length > 0 && isGeneric(rawMain.join(''), rawMain),
    generic: isGeneric(rawWords.join(''), rawWords),
  };
  if (parsed.size > 4000) parsed.clear();
  parsed.set(raw, out);
  return out;
}

// ---------------------------------------------------------------- string similarity

/** Edit distance (two swapped letters count as one edit), or `max + 1` once it is known to be more than `max`. */
export function editDistance(a: string, b: string, max = 2): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min((prev[j] as number) + 1, (cur[j - 1] as number) + 1, (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, (prev2[j - 2] as number) + 1);
      cur.push(v);
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length] as number;
}

/** Same word, or a typo of it: one letter off in 5+ letter words, two in 9+. Numbers never fuzzy. */
export function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (/\d/.test(a) || /\d/.test(b)) return false;
  const n = Math.min(a.length, b.length);
  if (n < 5) return false;
  return editDistance(a, b, n >= 9 ? 2 : 1) <= (n >= 9 ? 2 : 1);
}

/** How many words of `a` find a partner in `b` (each partner used once). */
function matchedWords(a: readonly string[], b: readonly string[]): number {
  const used = new Array<boolean>(b.length).fill(false);
  let m = 0;
  for (const w of a) {
    let i = b.findIndex((x, k) => !used[k] && x === w);
    if (i < 0) i = b.findIndex((x, k) => !used[k] && sameWord(w, x));
    if (i >= 0) {
      used[i] = true;
      m++;
    }
  }
  return m;
}

/** Letter-pair (Dice) similarity of two compact strings. */
export function dice(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const pairs = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const g = a.slice(i, i + 2);
    pairs.set(g, (pairs.get(g) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const g = b.slice(i, i + 2);
    const n = pairs.get(g) ?? 0;
    if (n > 0) {
      overlap++;
      pairs.set(g, n - 1);
    }
  }
  return (2 * overlap) / (a.length - 1 + b.length - 1);
}

/** 0..1 for two word lists (with their compact strings). */
function wordScore(aw: readonly string[], bw: readonly string[], ac: string, bc: string): number {
  if (ac === bc) return 1;
  if (!aw.length || !bw.length) return dice(ac, bc) * 0.8;
  const m = matchedWords(aw, bw);
  if (m === aw.length && m === bw.length) return Math.max(0.93, dice(ac, bc)); // same words, spelt a little differently
  const small = Math.min(aw.length, bw.length);
  // One title is the other plus a few words (a subtitle without a separator): borderline, needs something that agrees.
  if (m === small && small >= 2 && Math.min(ac.length, bc.length) >= 6 && Math.max(aw.length, bw.length) - small <= 3) return 0.8;
  const jac = m / (aw.length + bw.length - m);
  return Math.min(0.84, 0.55 * jac + 0.45 * dice(ac, bc));
}

const sameNums = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',');

/** Thresholds: at or above MERGE it is the same series; from MAYBE up the covers / author / chapters decide. */
export const MERGE = 0.85;
export const MAYBE = 0.7;
/** Migrate's "Match" mark (the same scale as v1's migrate-match). */
export const STRONG_MATCH = 0.82;

/**
 * 0..1 for two titles: 1 = the same normalized title; 0.9 = one is the other's main title (a subtitle on one side);
 * 0.93+ = the same words spelt slightly differently; 0.8 = same main title with different subtitles, or one title is
 * the other plus a few words (borderline). Guards cap the score below MAYBE / MERGE.
 */
export function titleScore(a: ParsedTitle, b: ParsedTitle): number {
  if (!a.compact || !b.compact) return 0;
  let score: number;
  let nums: [readonly string[], readonly string[]] = [a.nums, b.nums];
  if (a.compact === b.compact) score = 1;
  else {
    score = wordScore(a.words, b.words, a.compact, b.compact);
    // A subtitle on one side: its main title against the other's whole title.
    const viaMain = (x: ParsedTitle, y: ParsedTitle): number => {
      if (!x.mainCompact || x.mainWords.length === 0) return 0;
      const target = y.mainCompact && y.mainCompact === x.mainCompact ? 0.8 : x.mainCompact === y.compact ? 0.9 : 0.9 * wordScore(x.mainWords, y.words, x.mainCompact, y.compact);
      return x.mainGeneric ? Math.min(target, 0.6) : target;
    };
    const am = viaMain(a, b);
    const bm = viaMain(b, a);
    if (am > score) {
      score = am;
      nums = [a.mainNums, b.mainCompact === a.mainCompact ? b.mainNums : b.nums];
    }
    if (bm > score) {
      score = bm;
      nums = [a.mainCompact === b.mainCompact ? a.mainNums : a.nums, b.mainNums];
    }
    // Short generic titles match only exactly.
    if (a.generic || b.generic) score = Math.min(score, 0.6);
  }
  if (!sameNums(nums[0], nums[1])) score = Math.min(score, 0.6);
  if (a.season !== undefined && b.season !== undefined && a.season !== b.season) score = Math.min(score, 0.6);
  if (a.novel !== b.novel) score = Math.min(score, 0.5);
  return score;
}

/** The plain two-title score (Migrate ranks another source's results with it). */
export function titleSimilarity(a: string, b: string): number {
  return titleScore(parseTitle(a), parseTitle(b));
}

/** Items sorted by title score against `title` (ties keep their order), each with its score (Migrate). */
export function rankMatches<T extends { name: string }>(title: string, items: readonly T[]): (T & { score: number })[] {
  const p = parseTitle(title);
  return items
    .map((it, i) => ({ it: { ...it, score: titleScore(p, parseTitle(it.name)) }, i }))
    .sort((a, b) => b.it.score - a.it.score || a.i - b.i)
    .map((x) => x.it);
}

/** The best-scoring item if it is a strong enough title match, else null (batch Migrate never guesses). */
export function bestMatch<T extends { name: string }>(title: string, items: readonly T[], threshold = STRONG_MATCH): (T & { score: number }) | null {
  const top = rankMatches(title, items)[0];
  return top && top.score >= threshold ? top : null;
}

// ---------------------------------------------------------------- same series

export interface SeriesView {
  title: string;
  altTitles?: readonly string[] | undefined;
  author?: string | undefined;
  /** Chapters, when known (library entries, the series page). */
  chapters?: number | undefined;
  anilist?: number | undefined;
}

const NO_AUTHOR = /^(?:unknown|n\/?a|none|updating|tba|tbd|-+|\?+|anonymous)$/;

/** Names of an author line ("A, B / C & D"), Latin-script only; null when there is nothing comparable. */
function authorNames(s: string | undefined): string[] | null {
  if (!s) return null;
  const names = s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\b(?:author|artist|story|art|original|by)\s*[:.]?\s*/g, ' ')
    .split(/[,/&;|]|\band\b/)
    .map((n) => n.replace(/[^\p{L}\p{N}]+/gu, ''))
    .filter((n) => n.length >= 2 && !NO_AUTHOR.test(n));
  if (!names.length) return null;
  // A name in another script (Hangul, kana, Han...) can't be told apart from a romanized one: not comparable.
  if (names.some((n) => /[^a-z0-9]/.test(n))) return null;
  return names;
}

/** true / false when both sides name authors in Latin script, null when either doesn't. */
export function sameAuthors(a: string | undefined, b: string | undefined): boolean | null {
  const x = authorNames(a);
  const y = authorNames(b);
  if (!x || !y) return null;
  return x.some((n) => y.some((m) => n === m || (Math.min(n.length, m.length) >= 5 && (n.includes(m) || m.includes(n))) || sameWord(n, m)));
}

export function closeChapterCounts(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(5, 0.1 * Math.max(a, b));
}

export type Verdict = 'same' | 'maybe' | 'different';

const titlesOf = (v: SeriesView): string[] => {
  const out = [v.title];
  for (const t of v.altTitles ?? []) if (t && out.length < 8 && !out.includes(t)) out.push(t);
  return out;
};

/**
 * Whether two listings are the same series. `coverDistance`: bits different between the two covers' dHashes (0-64),
 * when both could be read. 'maybe': borderline titles and nothing decided it (checking the covers might).
 */
export function sameSeries(a: SeriesView, b: SeriesView, coverDistance?: number): { verdict: Verdict; score: number } {
  if (a.anilist && b.anilist) return a.anilist === b.anilist ? { verdict: 'same', score: 1 } : { verdict: 'different', score: 0 };
  let best = 0;
  let generic = false;
  for (const x of titlesOf(a)) {
    const px = parseTitle(x);
    for (const y of titlesOf(b)) {
      const py = parseTitle(y);
      const s = titleScore(px, py);
      if (s > best) {
        best = s;
        generic = px.generic && py.generic;
      }
    }
  }
  if (best < 0.5) return { verdict: 'different', score: best };
  let score = best;
  let agree = 0;
  const auth = sameAuthors(a.author, b.author);
  if (auth === false) return { verdict: 'different', score: Math.min(score, 0.5) };
  if (auth === true) {
    score += 0.06;
    agree++;
  }
  if (a.chapters && b.chapters) {
    if (closeChapterCounts(a.chapters, b.chapters)) {
      score += 0.05;
      agree++;
    } else if (Math.max(a.chapters, b.chapters) >= 2 * Math.min(a.chapters, b.chapters) && Math.abs(a.chapters - b.chapters) >= 30) score -= 0.12;
  }
  // Covers only settle borderline titles (and a short generic one): sites often use different art for one series.
  if (coverDistance !== undefined && (best < MERGE || generic)) {
    if (coverDistance <= 10) {
      score += 0.12;
      agree++;
    } else if (coverDistance >= 22) score -= 0.2;
  }
  // The same short generic title ("Hero") from two sources: only with something else that agrees.
  if (generic && best >= 1 && agree === 0) score = Math.min(score, 0.8);
  if (score >= MERGE) return { verdict: 'same', score };
  return { verdict: score >= MAYBE && coverDistance === undefined ? 'maybe' : 'different', score };
}

// ---------------------------------------------------------------- the merged list

export interface MergedSeries<T> {
  /** Stable: the id of the listing that started the group (a tile's key never changes as sources join). */
  key: string;
  /** Every listing of it, in arrival order. */
  items: T[];
  /** The one the tile shows (pinned → preferred source → most chapters → first to answer). */
  shown: T;
  tier: number;
}

export interface MergerOptions<T> {
  view: (item: T) => SeriesView;
  id: (item: T) => string;
  sourceId: (item: T) => string;
  /** Owner's Preferred sources (Settings › Manhwa › Sources ★). */
  preferred?: (sourceId: string) => boolean;
  /** Always the shown listing of its group (a library entry). */
  pin?: (item: T) => boolean;
  /** Where a new group goes while the list is not frozen: lower first (library, exact title, preferred, others). */
  tier?: (item: T) => number;
  /** A cover's URL, for the borderline check. */
  cover?: (item: T) => string | undefined;
  /** The cover-hash cache: a hash, null (unreadable), or undefined (not looked at yet). */
  coverHash?: (url: string) => string | null | undefined;
}

/** Bits that differ between two hex hashes of the same length. */
export function hamming(a: string, b: string): number {
  let d = 0;
  for (let i = 0; i < a.length; i += 4) {
    let x = parseInt(a.slice(i, i + 4), 16) ^ parseInt(b.slice(i, i + 4), 16);
    while (x) {
      d += x & 1;
      x >>>= 1;
    }
  }
  return d;
}

/**
 * Difference hash of a grayscale picture `w` pixels wide (default 9x8 → 64 bits, 16 hex digits): each bit says whether
 * a pixel is brighter than its right-hand neighbour. Survives resizing, recompression and small crops.
 */
export function dhashFromGray(gray: ArrayLike<number>, w = 9, h = 8): string {
  let hex = '';
  let nibble = 0;
  let bits = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w - 1; x++) {
      nibble = (nibble << 1) | ((gray[y * w + x] as number) > (gray[y * w + x + 1] as number) ? 1 : 0);
      if (++bits === 4) {
        hex += nibble.toString(16);
        nibble = 0;
        bits = 0;
      }
    }
  return hex;
}

interface Group<T> extends MergedSeries<T> {
  views: SeriesView[];
  seq: number;
}

/**
 * Merges listings from many sources as they arrive, one group per series. Stable: a group keeps its key and place;
 * only its shown listing can change (a preferred source joined). While not frozen, a new group goes after the last
 * group of its tier or a better one (the first answers settle into library / exact / preferred / others); once frozen
 * (the user may be looking) new groups go to the end, so nothing on screen moves.
 */
export class SeriesMerger<T> {
  private readonly groups: Group<T>[] = [];
  private readonly order: Group<T>[] = [];
  private readonly byWord = new Map<string, Set<Group<T>>>();
  private readonly byId = new Map<string, Group<T>>();
  private pendingItems: T[] = [];
  private seq = 0;
  private frozen = false;

  private readonly o: MergerOptions<T>;

  constructor(o: MergerOptions<T>) {
    this.o = o;
  }

  /** The group a listing belongs to, without adding it (its own group, or one that is surely the same series). */
  match(item: T): MergedSeries<T> | undefined {
    const own = this.byId.get(this.o.id(item));
    if (own) return own;
    const view = this.o.view(item);
    let best: Group<T> | undefined;
    let bestScore = 0;
    for (const g of this.candidates(view))
      for (let i = 0; i < g.items.length; i++) {
        const r = sameSeries(view, g.views[i] as SeriesView, this.coverDistance(item, g.items[i] as T));
        if (r.verdict === 'same' && r.score > bestScore) {
          bestScore = r.score;
          best = g;
        }
      }
    return best;
  }

  /** Adds one listing: it joins a group, starts one, or waits for its cover check ('pending', see `pending`). */
  add(item: T): 'joined' | 'new' | 'pending' | 'known' {
    const id = this.o.id(item);
    if (this.byId.has(id)) return 'known';
    const view = this.o.view(item);
    let maybe = false;
    let bestGroup: Group<T> | null = null;
    let bestScore = 0;
    for (const g of this.candidates(view)) {
      for (let i = 0; i < g.items.length; i++) {
        const dist = this.coverDistance(item, g.items[i] as T);
        const r = sameSeries(view, g.views[i] as SeriesView, dist);
        if (r.verdict === 'same' && r.score > bestScore) {
          bestScore = r.score;
          bestGroup = g;
        } else if (r.verdict === 'maybe' && this.o.coverHash && this.o.cover) {
          // Worth a cover check only while one of the two hashes is still unknown.
          const a = this.o.cover(item);
          const b = this.o.cover(g.items[i] as T);
          if (a && b && (this.o.coverHash(a) === undefined || this.o.coverHash(b) === undefined)) maybe = true;
        }
      }
    }
    if (bestGroup) {
      this.join(bestGroup, item, view);
      return 'joined';
    }
    if (maybe) {
      this.pendingItems.push(item);
      return 'pending';
    }
    this.start(item, view);
    return 'new';
  }

  addAll(items: readonly T[]): void {
    for (const it of items) this.add(it);
  }

  /** Listings waiting for a cover check, and the cover URLs that would settle them. */
  pending(): { items: readonly T[]; covers: string[] } {
    const covers = new Set<string>();
    for (const it of this.pendingItems) {
      const view = this.o.view(it);
      const a = this.o.cover?.(it);
      if (a && this.o.coverHash?.(a) === undefined) covers.add(a);
      for (const g of this.candidates(view))
        for (const other of g.items) {
          const b = this.o.cover?.(other);
          if (b && this.o.coverHash?.(b) === undefined) covers.add(b);
        }
    }
    return { items: this.pendingItems, covers: [...covers] };
  }

  /** Tries the waiting listings again (cover hashes arrived); `force`: decide now, unknown covers as "different". */
  settle(force = false): void {
    const items = this.pendingItems;
    this.pendingItems = [];
    for (const it of items) {
      const r = this.add(it);
      if (r === 'pending' && force) {
        this.pendingItems = this.pendingItems.filter((x) => x !== it);
        this.start(it, this.o.view(it));
      }
    }
  }

  /** From now on new groups go to the end. */
  freeze(): void {
    this.frozen = true;
  }

  /** The groups in display order. */
  list(): MergedSeries<T>[] {
    return this.order;
  }

  /** The group a listing is in (by its id), if any. */
  groupOf(id: string): MergedSeries<T> | undefined {
    return this.byId.get(id);
  }

  get size(): number {
    return this.order.length;
  }

  private coverDistance(a: T, b: T): number | undefined {
    if (!this.o.cover || !this.o.coverHash) return undefined;
    const x = this.o.cover(a);
    const y = this.o.cover(b);
    if (!x || !y) return undefined;
    if (x === y) return 0;
    const hx = this.o.coverHash(x);
    const hy = this.o.coverHash(y);
    return hx && hy && hx.length === hy.length ? hamming(hx, hy) : undefined;
  }

  private wordsFor(view: SeriesView): string[] {
    const keys = new Set<string>();
    for (const t of titlesOf(view)) {
      const p = parseTitle(t);
      if (p.compact) keys.add(`#${p.compact.slice(0, 5)}`);
      if (p.mainCompact) keys.add(`#${p.mainCompact.slice(0, 5)}`);
      for (const w of p.words) if (w.length >= 3 || /\d/.test(w)) keys.add(w);
      // A typo'd word still meets its partner through its first and last four letters.
      for (const w of p.words)
        if (w.length >= 5) {
          keys.add(`<${w.slice(0, 4)}`);
          keys.add(`>${w.slice(-4)}`);
        }
    }
    return [...keys];
  }

  private candidates(view: SeriesView): Set<Group<T>> {
    const out = new Set<Group<T>>();
    for (const k of this.wordsFor(view)) {
      const s = this.byWord.get(k);
      if (!s || s.size > 400) continue; // a word in every other title tells nothing
      for (const g of s) out.add(g);
    }
    if (view.anilist) for (const g of this.groups) if (g.views.some((v) => v.anilist === view.anilist)) out.add(g);
    return out;
  }

  private index(g: Group<T>, view: SeriesView): void {
    for (const k of this.wordsFor(view)) {
      let s = this.byWord.get(k);
      if (!s) this.byWord.set(k, (s = new Set()));
      s.add(g);
    }
  }

  private rankOf(item: T, view: SeriesView, seq: number): [number, number, number, number] {
    return [this.o.pin?.(item) ? 0 : 1, this.o.preferred?.(this.o.sourceId(item)) ? 0 : 1, -(view.chapters ?? 0), seq];
  }

  private pick(g: Group<T>): void {
    let best = 0;
    let bestRank = this.rankOf(g.items[0] as T, g.views[0] as SeriesView, 0);
    for (let i = 1; i < g.items.length; i++) {
      const r = this.rankOf(g.items[i] as T, g.views[i] as SeriesView, i);
      for (let k = 0; k < 4; k++) {
        if ((r[k] as number) === (bestRank[k] as number)) continue;
        if ((r[k] as number) < (bestRank[k] as number)) {
          best = i;
          bestRank = r;
        }
        break;
      }
    }
    g.shown = g.items[best] as T;
  }

  private join(g: Group<T>, item: T, view: SeriesView): void {
    g.items.push(item);
    g.views.push(view);
    this.byId.set(this.o.id(item), g);
    this.index(g, view);
    this.pick(g);
  }

  private start(item: T, view: SeriesView): void {
    const tier = this.o.tier?.(item) ?? 0;
    const g: Group<T> = { key: this.o.id(item), items: [item], views: [view], shown: item, tier, seq: this.seq++ };
    this.groups.push(g);
    this.byId.set(g.key, g);
    this.index(g, view);
    if (this.frozen) this.order.push(g);
    else {
      let at = this.order.length;
      while (at > 0 && (this.order[at - 1] as Group<T>).tier > tier) at--;
      this.order.splice(at, 0, g);
    }
  }
}

/**
 * Interleaved merge (one listing from each source in turn, so no source fills a row) through a SeriesMerger: the
 * groups in order, up to `limit`. `lists` in priority order (preferred sources first).
 */
export function mergeSeriesInterleaved<T>(lists: readonly (readonly T[])[], opts: MergerOptions<T>, limit = Infinity, merger = new SeriesMerger<T>(opts)): MergedSeries<T>[] {
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i++) {
    for (const l of lists) {
      const it = l[i];
      if (it !== undefined) merger.add(it);
    }
    if (merger.size >= limit) break;
  }
  merger.settle(true);
  return merger.list().slice(0, limit);
}

// ---------------------------------------------------------------- search

/** Is `title` an exact hit for the typed query (whole title, main title or an alt title)? */
export function exactTitleHit(query: string, view: SeriesView): boolean {
  const q = parseTitle(query);
  if (!q.compact) return false;
  return titlesOf(view).some((t) => {
    const p = parseTitle(t);
    return p.compact === q.compact || (p.mainCompact !== '' && p.mainCompact === q.compact);
  });
}

/**
 * Typo-tolerant "does this title answer the query" (the library matches in search): the query inside the title, or
 * every query word found in the title as a word, the start of a word (3+ letters) or a word one or two letters off.
 */
export function queryMatches(query: string, title: string): boolean {
  const q = parseTitle(query);
  const t = parseTitle(title);
  if (!q.compact || !t.compact) return false;
  if (t.compact.includes(q.compact) || t.full.includes(q.full)) return true;
  const qWords = q.full.split(' ').filter((w) => w && !STOP.has(w));
  const tWords = t.full.split(' ');
  if (!qWords.length) return false;
  return qWords.every((w) =>
    tWords.some((x) => {
      if (x === w || (w.length >= 3 && x.startsWith(w))) return true;
      if (/\d/.test(w) || w.length < 4) return false;
      const max = w.length >= 8 ? 2 : 1;
      return editDistance(w, x, max) <= max || (x.length > w.length && editDistance(w, x.slice(0, w.length), max) <= max);
    }),
  );
}

/** The candidate that is surely the same series as `view` (best score first), e.g. a library twin on another source. */
export function findSameSeries<T>(view: SeriesView, candidates: readonly T[], toView: (c: T) => SeriesView): T | null {
  let best: T | null = null;
  let bestScore = 0;
  for (const c of candidates) {
    const r = sameSeries(view, toView(c));
    if (r.verdict === 'same' && r.score > bestScore) {
      best = c;
      bestScore = r.score;
    }
  }
  return best;
}
