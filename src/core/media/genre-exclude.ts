/**
 * Genre tags the app never shows, for any source (owner 2026-12-11): leaked / stolen material, hidden-camera and
 * voyeur material, and minor- or teen-styled age tags. Adults only, consent only. A tag that matches is never a genre
 * chip, a genre page, a genre in Search All or a tag on a post, and a post carrying one is left out of every list.
 *
 * Matching is by whole words after the same normalising as genreKey (case, accents, punctuation, plurals), so
 * "Leaked", "leaks", "leaked-onlyfans", "Hidden Cam (fake)" and "SpyCam" all match, while "Younger Man" or
 * "Kidnapping" do not. The bundled genre map (media-sources/genre-map.json) can add entries with its "exclude" list
 * and excludes single spellings with -1.
 */

/** Bumped whenever BUILT_IN changes (part of the merged genre list's version, so a UI never keeps a stale list). */
export const EXCLUDE_RULES_VERSION = 1;

/** Built-in entries: one word, or a phrase whose words must appear next to each other. */
const BUILT_IN: readonly string[] = [
  // leaked / stolen / revenge material
  'leak', 'leaked', 'leaking', 'revenge', 'stolen',
  // hidden camera and voyeur material
  'voyeur', 'voyeurism', 'voyeuristic', 'hidden cam', 'hidden camera', 'hiddencam', 'spy cam', 'spy camera', 'spycam',
  'spy x family', 'upskirt', 'downblouse', 'creep', 'creepshot', 'peeping', 'peep cam', 'candid cam',
  // minor- or teen-styled age tags
  'teen', 'teenager', 'teenie', 'young', 'school', 'schoolgirl', 'schoolboy', 'loli', 'lolicon', 'lolita', 'shota',
  'shotacon', 'underage', 'minor', 'child', 'kid', 'preteen', 'jailbait', 'barely legal',
  // no consent
  'rape', 'nonconsensual', 'non consensual', 'non consent',
];

function singular(w: string): string {
  if (w.length <= 3 || /(ss|us|is|ous)$/.test(w)) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(ches|shes|xes|zes|sses)$/.test(w)) return w.slice(0, -2);
  return w.endsWith('s') ? w.slice(0, -1) : w;
}

/** A name's words, normalised like genreKey (no filler removal: "porn" is just another word here). */
export function genreWords(name: string): string[] {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map(singular);
}

/** Entries as word lists (strings that normalise to nothing are dropped). */
export function excludeRules(entries: readonly unknown[]): string[][] {
  const out: string[][] = [];
  for (const e of entries) {
    if (typeof e !== 'string' || e.length > 80) continue;
    const w = genreWords(e);
    if (w.length) out.push(w);
  }
  return out;
}

const BUILT_IN_RULES = excludeRules(BUILT_IN);

function matches(words: string[], rule: string[]): boolean {
  for (let i = 0; i + rule.length <= words.length; i++) {
    let ok = true;
    for (let j = 0; j < rule.length; j++)
      if (words[i + j] !== rule[j]) {
        ok = false;
        break;
      }
    if (ok) return true;
  }
  return false;
}

/** Whether a genre/tag name (or a search query) is one the app never shows; `extra` = the bundled map's entries. */
export function isExcludedGenre(name: string, extra: readonly string[][] = []): boolean {
  const words = genreWords(name);
  if (!words.length) return false;
  return BUILT_IN_RULES.some((r) => matches(words, r)) || extra.some((r) => matches(words, r));
}

/** Whether a post carries an excluded genre tag. */
export function hasExcludedGenre(post: { groups?: { kind: string; id?: string; name: string }[] }, extra: readonly string[][] = []): boolean {
  return (post.groups ?? []).some((g) => g.kind === 'genre' && (isExcludedGenre(g.name, extra) || (g.id !== undefined && isExcludedGenre(g.id, extra))));
}
