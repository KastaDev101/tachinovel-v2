/**
 * The anime player's rules (pure; the core, the UI's web player and the tests share them; the native player in
 * ios/App/App/Native/Anime follows the same numbers, which the UI hands it precomputed):
 *   - watched at 90% of the length, or once the outro starts;
 *   - a Skip pill while inside an intro/recap/outro range (site times first, AniSkip as the backup);
 *   - the "Next episode" card counts down from the outro start, or 20 s before the end;
 *   - resume a few seconds before where it stopped, from the start when watched or barely begun;
 *   - the variant: the series' remembered audio (starting on sub), soft subtitles before burned-in ones.
 */
import type { AnimeAudio, AnimeEpisodeWithState, AnimeQuality, AnimeSkip, AnimeSubtitle, AnimeVariant } from './contract.ts';

export const WATCHED_FRACTION = 0.9;
/** Seconds before the end the next-episode card shows when there is no outro time. */
export const NEXT_LEAD = 20;
/** Positions this close to the start resume from 0. */
const RESUME_MIN = 15;
const RESUME_BACK = 3;

export function isWatched(position: number, duration: number, outroStart?: number): boolean {
  if (!(duration > 0) || !(position >= 0)) return false;
  if (position >= duration * WATCHED_FRACTION) return true;
  // An outro that starts in the last third counts as the end of the episode (an early "outro" is bad data).
  return outroStart !== undefined && outroStart > duration * 0.66 && position >= outroStart;
}

/** Ranges sorted, each kind once per overlapping stretch (sites sometimes list one range twice), sane lengths. */
export function cleanSkips(list: readonly AnimeSkip[]): AnimeSkip[] {
  const out: AnimeSkip[] = [];
  for (const s of [...list].sort((a, b) => a.start - b.start)) {
    if (!(s.end > s.start) || s.start < 0 || s.end - s.start > 600) continue;
    const dup = out.find((o) => o.kind === s.kind && s.start < o.end && s.end > o.start);
    if (dup) {
      dup.start = Math.min(dup.start, s.start);
      dup.end = Math.max(dup.end, s.end);
    } else out.push({ kind: s.kind, start: s.start, end: s.end });
  }
  return out;
}

/** The skippable range playing at `t` (its last second shows nothing: nothing left to skip). */
export function activeSkip(skips: readonly AnimeSkip[], t: number): AnimeSkip | null {
  return skips.find((s) => t >= s.start && t < s.end - 1) ?? null;
}

export function skipLabel(kind: AnimeSkip['kind']): string {
  return kind === 'intro' ? 'Skip Intro' : kind === 'outro' ? 'Skip Credits' : 'Skip Recap';
}

/** Where the next-episode countdown starts (seconds), or null for an unknown length. */
export function nextCardAt(duration: number, skips: readonly AnimeSkip[]): number | null {
  if (!(duration > 0)) return null;
  const outro = skips.find((s) => s.kind === 'outro' && s.start > duration * 0.66);
  return outro ? outro.start : Math.max(0, duration - NEXT_LEAD);
}

export function outroStart(skips: readonly AnimeSkip[], duration?: number): number | undefined {
  const o = skips.find((s) => s.kind === 'outro' && (!duration || s.start > duration * 0.66));
  return o?.start;
}

export function resumeAt(position: number | undefined, duration: number | undefined, watched: boolean): number {
  if (watched || position === undefined || position < RESUME_MIN) return 0;
  if (duration && position > duration - 30) return 0;
  return Math.max(0, position - RESUME_BACK);
}

export function variantLabel(v: Pick<AnimeVariant, 'audio' | 'subs'>): string {
  if (v.audio === 'dub') return v.subs === 'hard' ? 'English Dub (signs)' : 'English Dub';
  return v.subs === 'hard' ? 'Japanese · Burned-in subtitles' : v.subs === 'soft' ? 'Japanese · Subtitles' : 'Japanese';
}

/** Addresses the player opens: https streams, and episodes saved on the phone (file:///, Anime › Downloads). */
const STREAM_URL = /^(?:https:\/\/|file:\/\/\/)/i;

/** A variant playable by the app (an HLS or MP4 stream on some server, or a saved episode). */
export function playable(v: AnimeVariant): boolean {
  return v.servers.some((s) => s.streams.some((st) => STREAM_URL.test(st.url)));
}

/**
 * The variant to start on: the wanted audio (the series' remembered choice, else the setting, else sub), soft
 * subtitles before burned-in ones (they can be turned off and restyled), the site's order otherwise.
 */
export function pickVariant(variants: readonly AnimeVariant[], audio: AnimeAudio): AnimeVariant | null {
  const ok = variants.filter(playable);
  const rank = (v: AnimeVariant): number => (v.audio === audio ? 0 : 10) + (v.subs === 'soft' ? 0 : v.subs === 'hard' ? 1 : 2) + (v.rewrite ? 3 : 0);
  let best: AnimeVariant | null = null;
  for (const v of ok) if (!best || rank(v) < rank(best)) best = v;
  return best;
}

/** One variant per audio (the best of each), for the Sub / Dub switch. */
export function audioChoices(variants: readonly AnimeVariant[]): AnimeVariant[] {
  const out: AnimeVariant[] = [];
  for (const a of ['sub', 'dub'] as const) {
    const v = pickVariant(variants, a);
    if (v && v.audio === a) out.push(v);
  }
  return out;
}

/** The first stream of the variant (first server), or null. */
export function firstStream(v: AnimeVariant): { url: string; type: 'hls' | 'mp4'; headers: Record<string, string> } | null {
  for (const s of v.servers) for (const st of s.streams) if (STREAM_URL.test(st.url)) return { url: st.url, type: st.type, headers: st.headers ?? {} };
  return null;
}

/** Language codes compared loosely: "en", "eng", "en-US" and "English" are one language. */
export function sameLang(a: string | undefined, b: string | undefined): boolean {
  const norm = (s: string | undefined): string => {
    const t = (s ?? '').toLowerCase().trim();
    if (t === 'english' || t === 'eng') return 'en';
    if (t === 'japanese' || t === 'jpn') return 'ja';
    if (t === 'spanish' || t === 'spa') return 'es';
    if (t === 'portuguese' || t === 'por') return 'pt';
    if (t === 'french' || t === 'fre' || t === 'fra') return 'fr';
    if (t === 'german' || t === 'ger' || t === 'deu') return 'de';
    return t.split(/[-_]/)[0] ?? t;
  };
  return !!a && !!b && norm(a) === norm(b);
}

/** The subtitle track to show: the wanted language (full before forced), else the site's default, else the first. */
export function pickSubtitle(subs: readonly AnimeSubtitle[], lang: string): AnimeSubtitle | null {
  if (!subs.length || lang === '') return null;
  const inLang = subs.filter((s) => sameLang(s.lang, lang) || sameLang(s.label, lang));
  return inLang.find((s) => !s.forced) ?? inLang[0] ?? subs.find((s) => s.default && !s.forced) ?? subs.find((s) => !s.forced) ?? subs[0] ?? null;
}

/** The episode after `current` in the list (by number), or null at the end. */
export function nextEpisode<T extends { number: number }>(episodes: readonly T[], current: number): T | null {
  let best: T | null = null;
  for (const e of episodes) if (e.number > current && (!best || e.number < best.number)) best = e;
  return best;
}

/** The episode a Resume button opens: the last one started and not watched, else the one after the last watched. */
export function resumeEpisode(episodes: readonly AnimeEpisodeWithState[], last?: number): AnimeEpisodeWithState | null {
  if (!episodes.length) return null;
  const sorted = [...episodes].sort((a, b) => a.number - b.number);
  const lastOne = last !== undefined ? sorted.find((e) => e.number === last) : undefined;
  if (lastOne && !lastOne.watched) return lastOne;
  if (lastOne) return nextEpisode(sorted, lastOne.number) ?? lastOne;
  let lastWatched = -1;
  for (let i = 0; i < sorted.length; i++) if ((sorted[i] as AnimeEpisodeWithState).watched) lastWatched = i;
  return sorted[lastWatched + 1] ?? sorted[sorted.length - 1] ?? null;
}

/** The quality cap for the connection: 'auto' = no cap; else the height. */
export function qualityCap(q: AnimeQuality): number | null {
  return q === 'auto' ? null : Number(q);
}

/**
 * The cap for the network the phone is on: Settings › Anime › On Wi-Fi / On Cellular. `cellular` null = not known
 * yet (an older app, or before the first network report): the lower of the two caps ('auto' = no cap).
 */
export function qualityCapFor(s: { qualityWifi: AnimeQuality; qualityCellular: AnimeQuality }, cellular: boolean | null): number | null {
  const wifi = qualityCap(s.qualityWifi);
  const cell = qualityCap(s.qualityCellular);
  if (cellular === true) return cell;
  if (cellular === false) return wifi;
  if (wifi === null) return cell;
  if (cell === null) return wifi;
  return Math.min(wifi, cell);
}

/** "1:02:03" / "4:05". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** English title first (what Kasta reads), else romaji, else native. */
export function displayTitle(t: { english?: string; romaji?: string; native?: string } | undefined): string {
  return t?.english || t?.romaji || t?.native || '';
}
