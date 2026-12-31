/**
 * Self-healing sources: one source's health (pure, unit-tested in tests/heal.test.ts).
 *
 * Every screen call a source answers is an outcome (the call observers in heal/state.ts): ok, a failure of the source
 * (down, broken, changed), or a site check (a bot check the hidden web view could not pass). Offline, rate limits,
 * locked chapters and bad arguments are not the source's fault and never count.
 *
 * Failures close together (EPISODE_MS: one Browse load asks a source several times) are one episode. A source leaves
 * Browse / Home rows and update checks ("hidden") after HIDE_EPISODES episodes, or at once when the site itself says it
 * is gone (site-gone, parked, tls). While it fails it is re-tested quietly with backoff (RETEST_MS, from its last
 * failure). The first re-test that works (an uncached call, heal/engine.ts) clears it: it is back.
 */

export type HealSection = 'novels' | 'manga' | 'ero';
export const HEAL_SECTIONS: readonly HealSection[] = ['novels', 'manga', 'ero'];

export type Outcome = { ok: true } | { ok: false; kind: 'source' | 'check'; reason?: string; message?: string };

export interface SourceHealth {
  /** Failure episodes in a row. */
  episodes: number;
  /** When the current failing streak began (its first failure). */
  firstFailAt: number;
  lastFailAt: number;
  /** The last failure: 'check' (a site check) or 'source'. */
  kind: 'source' | 'check';
  reason?: string;
  message?: string;
  /** Left Browse at. */
  hiddenAt?: number;
  /** When the next quiet re-test is due. */
  nextCheckAt: number;
  /** The site check was asked about (one note per hidden streak). */
  askedAt?: number;
}

/** Failures within this of the streak's last one belong to the same episode. */
export const EPISODE_MS = 30_000;
/** Episodes in a row that hide a source. */
export const HIDE_EPISODES = 2;
/** Reasons that hide at once: the site said it no longer exists or can't be reached safely. */
const DEFINITE = new Set(['site-gone', 'parked', 'tls']);
/** Quiet re-tests after the 1st, 2nd, … episode (the last repeats). */
export const RETEST_MS: readonly number[] = [2 * 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000, 2 * 3_600_000, 4 * 3_600_000, 8 * 3_600_000, 12 * 3_600_000];
/** A library series moves off a source that has been hidden this long. */
export const MOVE_AFTER_MS = 2 * 86_400_000;

export function retestDelay(episodes: number): number {
  return RETEST_MS[Math.min(Math.max(0, episodes - 1), RETEST_MS.length - 1)] as number;
}

export type HealthEvent = 'hidden' | 'back' | null;

/** The record after one outcome, and whether that hid the source or brought it back. */
export function recordOutcome(rec: SourceHealth | undefined, o: Outcome, now: number): { rec: SourceHealth | undefined; event: HealthEvent } {
  if (o.ok) return { rec: undefined, event: rec?.hiddenAt !== undefined ? 'back' : null };
  const fresh = !rec || now - rec.lastFailAt > EPISODE_MS;
  const episodes = (rec?.episodes ?? 0) + (fresh ? 1 : 0);
  const next: SourceHealth = {
    episodes,
    firstFailAt: rec?.firstFailAt ?? now,
    lastFailAt: now,
    kind: o.kind,
    ...(o.reason ? { reason: o.reason } : {}),
    ...(o.message ? { message: o.message.slice(0, 200) } : {}),
    nextCheckAt: now + retestDelay(episodes),
    ...(rec?.hiddenAt !== undefined ? { hiddenAt: rec.hiddenAt } : {}),
    ...(rec?.askedAt !== undefined ? { askedAt: rec.askedAt } : {}),
  };
  if (next.hiddenAt === undefined && (episodes >= HIDE_EPISODES || (o.reason !== undefined && DEFINITE.has(o.reason)))) {
    next.hiddenAt = now;
    return { rec: next, event: 'hidden' };
  }
  return { rec: next, event: null };
}

/** A quiet re-test is due (hidden sources, and a failing one not yet hidden: its confirming re-test). */
export function retestDue(rec: SourceHealth | undefined, now: number): boolean {
  return rec !== undefined && now >= rec.nextCheckAt;
}

/** A re-test was started: the next one waits a full backoff step even if this one hangs. */
export function retestStarted(rec: SourceHealth, now: number): SourceHealth {
  return { ...rec, nextCheckAt: now + retestDelay(rec.episodes + 1) };
}

/** Hidden long enough that its library series should move elsewhere. */
export function brokenForDays(rec: SourceHealth | undefined, now: number): boolean {
  return rec?.hiddenAt !== undefined && now - rec.firstFailAt >= MOVE_AFTER_MS;
}

export const healthKey = (section: HealSection, sourceId: string): string => `${section}:${sourceId}`;

export function splitHealthKey(k: string): { section: HealSection; sourceId: string } | null {
  const i = k.indexOf(':');
  const section = k.slice(0, i) as HealSection;
  return i > 0 && HEAL_SECTIONS.includes(section) ? { section, sourceId: k.slice(i + 1) } : null;
}

/** The ids a section hides from Browse, Home and update checks. */
export function hiddenIds(health: Readonly<Record<string, SourceHealth>>, section: HealSection): string[] {
  const out: string[] = [];
  for (const [k, r] of Object.entries(health)) {
    if (r.hiddenAt === undefined) continue;
    const s = splitHealthKey(k);
    if (s?.section === section) out.push(s.sourceId);
  }
  return out.sort();
}

// ---------- what an error means for its source ----------

/** An error as the bridge delivers it (BridgeCallError / UiError shape). */
interface ErrLike {
  code?: unknown;
  reason?: unknown;
  offline?: unknown;
  message?: unknown;
}

/** Never the source's fault: offline, a rate limit, a locked chapter, an account, bad arguments, a cancelled call. */
const NOT_THE_SOURCE = new Set(['INVALID_ARGS', 'UNKNOWN_METHOD', 'LOCKED', 'STORAGE', 'UNKNOWN', 'CANCELLED']);
const NOT_THE_SOURCE_REASONS = new Set(['offline', 'rate-limited', 'needs-account', 'not-found']);

/**
 * What a failed call says about its source: null = nothing (not its fault, or a single series is missing: see
 * seriesGone); else a failure of the source or a site check.
 */
export function classifyError(err: unknown, online = true): Outcome | null {
  const e = (err && typeof err === 'object' ? err : {}) as ErrLike;
  const code = typeof e.code === 'string' ? e.code : 'UNKNOWN';
  const reason = typeof e.reason === 'string' ? e.reason : undefined;
  const message = typeof e.message === 'string' ? e.message : '';
  if (e.offline === true || !online) return null;
  if (code === 'NETWORK' && /offline|internet connection/i.test(message)) return null;
  if (/cancel/i.test(message) && code !== 'CLOUDFLARE') return null;
  if (code === 'CLOUDFLARE' || reason === 'bot-check' || reason === 'blocked') return { ok: false, kind: 'check', reason: 'bot-check', message };
  if (code === 'NOT_FOUND' || NOT_THE_SOURCE.has(code) || (reason !== undefined && NOT_THE_SOURCE_REASONS.has(reason))) return null;
  return { ok: false, kind: 'source', ...(reason ? { reason } : {}), message };
}

/** A not-found answer about one series (its page or chapter list): the series is gone from that source. */
export function seriesGone(err: unknown): boolean {
  const e = (err && typeof err === 'object' ? err : {}) as ErrLike;
  if (e.code !== 'NOT_FOUND') return false;
  // "This manga source is not installed" / "Unknown source": the source, not the series (the removed-source scan).
  return !/not installed|unknown source|unknown novel/i.test(typeof e.message === 'string' ? e.message : '');
}
