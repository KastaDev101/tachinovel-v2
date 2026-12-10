/**
 * Search matching for the galleries: how well a title or name matches what was typed. Accent- and case-blind,
 * word based, tolerant of one typo in longer words, so "cosplya" still finds "Cosplay". Used to put the best
 * matches first inside each source's results (sites often rank loosely) and to find genres, followed people and
 * watched posts that match the search on this phone.
 */

export function norm(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function words(s: string): string[] {
  return norm(s).split(' ').filter(Boolean);
}

/** Edit distance counting a swap of two neighbouring letters as one typo; returns cap + 1 once clearly further. */
function dist(a: string, b: string, cap: number): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let prev2: number[] = [];
  let prevBest = 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, (prev2[j - 2] ?? 0) + 1);
      cur.push(v);
      if (v < best) best = v;
    }
    if (best > cap && prevBest > cap) return cap + 1; // a swap can only reach back one row
    prevBest = best;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length] ?? cap + 1;
}

/** One typed word against one text word: 1 exact, 0.8 prefix (3+ letters), 0.6 one typo (5+ letters), else 0. */
/** Short forms that count as their full word ("cos" finds "cosplay" as a full match); same list as the core's. */
const SHORT_FORMS: Record<string, string> = { cos: 'cosplay' };

function wordScore(q: string, w: string): number {
  if (q === w || SHORT_FORMS[q] === w) return 1;
  if (q.length >= 3 && w.startsWith(q)) return 0.8;
  if (q.length >= 5 && w.length >= 4 && dist(q, w, 1) <= 1) return 0.6;
  return 0;
}

/**
 * 0 (no match) .. 4 (the text is exactly the query). 3 = the whole phrase appears, 2 + share = every word found,
 * below 2 = only some words found (share of the typed words, weighted by how well each matched).
 */
export function matchScore(text: string, query: string): number {
  return scoreNorm(norm(text), norm(query));
}

/** matchScore on text and query already normalised (norm): lists matched on every search normalise once. */
function scoreNorm(t: string, q: string): number {
  if (!t || !q) return 0;
  if (t === q) return 4;
  if (` ${t} `.includes(` ${q} `)) return 3;
  const tw = t.split(' ');
  const qw = q.split(' ');
  let sum = 0;
  let all = true;
  for (const w of qw) {
    let best = 0;
    for (const x of tw) best = Math.max(best, wordScore(w, x));
    if (best === 0) all = false;
    sum += best;
  }
  const share = sum / qw.length;
  return all ? 2 + share * 0.9 : share * 1.5;
}

/**
 * Best matches first, keeping the site's own order among equals (a stable sort on rounded scores), so a strong
 * title match is lifted above loose site hits but nothing is dropped.
 */
export function rankByMatch<T>(items: T[], query: string, textOf: (x: T) => string): T[] {
  if (!norm(query)) return items;
  const band = (s: number): number => (s >= 3 ? 3 : s >= 2 ? 2 : s > 0 ? 1 : 0);
  return items
    .map((x, i) => ({ x, i, s: band(matchScore(textOf(x), query)) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((r) => r.x);
}

/** Entries whose name (or any alias) matches the query well (every word found), best first. */
export function bestMatches<T>(items: T[], query: string, namesOf: (x: T) => string[], min = 2, limit = 8): T[] {
  return items
    .map((x) => ({ x, s: Math.max(0, ...namesOf(x).map((n) => matchScore(n, query))) }))
    .filter((r) => r.s >= min)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((r) => r.x);
}

/**
 * bestMatches over names normalised ahead of time (`names[i]` = norm() of item i's name and aliases): a long genre
 * list is normalised once instead of on every search.
 */
export function bestMatchesNorm<T>(items: T[], names: string[][], query: string, min = 2, limit = 8): T[] {
  const q = norm(query);
  if (!q) return [];
  const hits: { x: T; s: number }[] = [];
  for (let i = 0; i < items.length; i++) {
    let s = 0;
    for (const n of names[i] ?? []) {
      const v = scoreNorm(n, q);
      if (v > s) s = v;
    }
    if (s >= min) hits.push({ x: items[i] as T, s });
  }
  return hits
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((r) => r.x);
}

/** "Did you mean": the closest known name when the query is one or two typos away from it (and isn't it). */
export function didYouMean(query: string, names: string[], normed?: string[]): string | null {
  const q = norm(query);
  if (q.length < 4) return null;
  let best: { n: string; d: number } | null = null;
  for (let i = 0; i < names.length; i++) {
    const n = names[i] as string;
    // `normed[i]` = norm(names[i]) when the caller has it already (a long genre list).
    const k = normed?.[i] ?? norm(n);
    if (!k || k === q) continue;
    const cap = q.length >= 8 ? 2 : 1;
    const d = dist(q, k, cap);
    if (d <= cap && (!best || d < best.d)) best = { n, d };
  }
  return best?.n ?? null;
}

export const _test = { words, dist };
