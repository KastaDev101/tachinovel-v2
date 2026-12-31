/**
 * Self-healing sources: the engine (www/ui-heal.js). It runs on its own, never asks mid-reading and never downloads:
 *
 * 1. Skip broken sources. Every source call's outcome comes in through heal/state.ts; health.ts decides when a source
 *    is hidden from Browse / Home rows (and, through the core's heal.skip.set, from update checks) and when it is back.
 *    Failing sources are re-tested quietly with backoff (a first-page list call), every TICK_MS while the app is open.
 * 2. Move dead series. A library series whose page / chapter list says not found, whose source is no longer installed,
 *    or whose source has been hidden for MOVE_AFTER_MS, is looked up on the section's other sources (title search, the
 *    strongest few counted) and moved only on a confident match (match.ts): progress, read marks, categories and
 *    bookmarks follow (the section's own migrate). Else a "tap to choose" note. Each series is tried at most once per
 *    RETRY_MOVE_MS; one the owner moved back (Undo) is never moved again on its own.
 * 3. Clear site checks. A site check first goes to the hidden web view (heal.clearCheck / manga.clearCheck: the source's
 *    own page loads out of sight and its cookies are kept), then the source is probed again. Only when that keeps failing
 *    does a note ask, once per hidden streak; its tap opens the visible check.
 * 4. One note. notes.ts: the "Fixed for You" list (Settings), with Undo for a move.
 *
 * State: localStorage HEAL_KEY (in backups, core/backup/ui-keys.ts; re-read after a restore).
 */
import { rankMatches, STRONG_MATCH } from '../discover/series-match.ts';
import { brokenForDays, classifyError, type HealSection, healthKey, hiddenIds, HEAL_SECTIONS, recordOutcome, retestDue, retestStarted, seriesGone, type Outcome, type SourceHealth, splitHealthKey } from './health.ts';
import { confidentMatch, type MatchCandidate } from './match.ts';
import { addNote, type HealNote, markDone, markUndone, noteId, unseenCount } from './notes.ts';
import type { SeenCall } from './state.ts';

export interface LibItem {
  sourceId: string;
  key: string;
  title: string;
  author?: string | undefined;
  cover?: string | undefined;
  /** Chapters, as the library last knew. */
  count?: number | undefined;
}

export interface SourceRefs {
  /** Installed. */
  all: readonly { id: string; name: string }[];
  /** Used by Browse and search (turned on, in the owner's languages / 18+ setting). */
  on: readonly { id: string; name: string }[];
}

export interface SectionMoves {
  library(): Promise<LibItem[]>;
  search(sourceId: string, title: string): Promise<MatchCandidate[]>;
  count(c: MatchCandidate): Promise<number | undefined>;
  /** Moves the series; resolves with what Undo needs. */
  move(from: LibItem, to: MatchCandidate): Promise<unknown>;
  undo(token: unknown): Promise<void>;
  /** The section's Migrate screen for this series (the "tap to choose" note). */
  choose(from: { sourceId: string; key: string; title: string }): void;
}

export interface SectionAdapter {
  area: HealSection;
  /** The section can be reached now (Manhwa: its script has run). */
  ready(): boolean;
  sources(): Promise<SourceRefs | null>;
  /** A light call that says whether the source works now: never a cached answer (the engine records its outcome). */
  probe(sourceId: string): Promise<unknown>;
  /** The hidden web view loads the source's own page and keeps its cookies; false when it couldn't run. */
  clearCheck(sourceId: string): Promise<boolean>;
  /** The visible check (the note's tap); true = passed. */
  verify(sourceId: string): Promise<boolean>;
  moves?: SectionMoves;
}

export interface EngineDeps {
  now(): number;
  read(): string | null;
  write(text: string): void;
  adapters: readonly SectionAdapter[];
  /** v2 core calls (heal.skip.set, heal.signals.take); failures are ignored (an older core). */
  core(method: string, args?: unknown): Promise<unknown>;
  /** The hidden sets and the unseen count changed (heal/state.ts signals). */
  publish(hidden: Record<HealSection, string[]>, unseen: number, areas: readonly HealSection[], any: boolean): void;
  log?(line: string): void;
  /** Whether the phone is online (offline failures never count); default true. */
  online?(): boolean;
}

interface Saved {
  v: 1;
  hidden: Record<HealSection, string[]>;
  health: Record<string, SourceHealth>;
  notes: HealNote[];
  seenAt: number;
  /** Last known chapter count per library series (a gone series' entry may not say any more). */
  counts: Record<string, number>;
  /** When a move was last tried per series. */
  tried: Record<string, number>;
  /** Series moved back by the owner: never moved again on their own. */
  keep: string[];
  /** Series a call said are gone, waiting for the next scan. */
  gone: string[];
  /** Source names (notes, the hidden list). */
  names: Record<string, string>;
}

export const TICK_MS = 30_000;
export const SCAN_MS = 10 * 60_000;
export const RETRY_MOVE_MS = 3 * 86_400_000;
/** A site check is handed to the hidden web view at most this often per source. */
export const CLEAR_EVERY_MS = 10 * 60_000;
/** Other sources searched per series, and results counted per source. */
const MAX_TARGETS = 8;
const COUNTED_PER_SOURCE = 2;
const MAX_COUNTS = 3000;

const empty = (): Saved => ({ v: 1, hidden: { novels: [], manga: [], ero: [] }, health: {}, notes: [], seenAt: 0, counts: {}, tried: {}, keep: [], gone: [], names: {} });

export const seriesRef = (area: HealSection, sourceId: string, key: string): string => `${area}\u0001${sourceId}\u0001${key}`;

function parse(text: string | null): Saved {
  if (!text) return empty();
  try {
    const v = JSON.parse(text) as Partial<Saved>;
    if (v.v !== 1) return empty();
    const base = empty();
    const rec = <T>(x: unknown): Record<string, T> => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, T>) : {});
    const list = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);
    return {
      ...base,
      health: rec<SourceHealth>(v.health),
      notes: Array.isArray(v.notes) ? v.notes.filter((n): n is HealNote => !!n && typeof n === 'object' && typeof n.id === 'string') : [],
      seenAt: typeof v.seenAt === 'number' ? v.seenAt : 0,
      counts: rec<number>(v.counts),
      tried: rec<number>(v.tried),
      keep: list(v.keep),
      gone: list(v.gone),
      names: rec<string>(v.names),
    };
  } catch {
    return empty();
  }
}

/** Which source (and series) a watched call is about. */
export function callTarget(c: Pick<SeenCall, 'method' | 'args'>): { area: HealSection; sourceId: string; key?: string } | null {
  const a = (c.args && typeof c.args === 'object' ? c.args : {}) as Record<string, unknown>;
  const s = (k: string): string => (typeof a[k] === 'string' ? a[k] : '');
  let area: HealSection;
  let sourceId: string;
  let key = '';
  if (c.method.startsWith('manga.')) {
    area = 'manga';
    sourceId = s('sourceId');
    if (c.method === 'manga.details' || c.method === 'manga.chapters') key = s('key');
  } else if (c.method.startsWith('media.')) {
    area = 'ero';
    sourceId = s('sourceId');
  } else {
    area = 'novels';
    sourceId = s('pluginId');
    if (c.method === 'novel.get') key = s('path');
  }
  if (!sourceId) return null;
  return key ? { area, sourceId, key } : { area, sourceId };
}

export class HealEngine {
  private st: Saved;
  private readonly d: EngineDeps;
  private readonly clearing = new Map<string, number>();
  private readonly probing = new Set<string>();
  private lastScan = -Infinity;
  private busy = false;
  private writeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(d: EngineDeps) {
    this.d = d;
    this.st = parse(d.read());
    this.st.hidden = this.hiddenNow();
  }

  // ---------- reading ----------

  notes(): readonly HealNote[] {
    return this.st.notes;
  }

  unseen(): number {
    return unseenCount(this.st.notes, this.st.seenAt);
  }

  private anything(): boolean {
    return this.st.notes.length > 0 || HEAL_SECTIONS.some((a) => this.st.hidden[a].length > 0);
  }

  /** Hidden sources with their names and when the next quiet re-test is. */
  hiddenList(): { area: HealSection; sourceId: string; name: string; since: number; nextCheckAt: number; check: boolean }[] {
    const out: { area: HealSection; sourceId: string; name: string; since: number; nextCheckAt: number; check: boolean }[] = [];
    for (const [k, r] of Object.entries(this.st.health)) {
      const s = splitHealthKey(k);
      if (!s || r.hiddenAt === undefined) continue;
      out.push({ area: s.section, sourceId: s.sourceId, name: this.st.names[k] ?? s.sourceId, since: r.firstFailAt, nextCheckAt: r.nextCheckAt, check: r.kind === 'check' });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  health(area: HealSection, sourceId: string): SourceHealth | undefined {
    return this.st.health[healthKey(area, sourceId)];
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // ---------- state ----------

  private hiddenNow(): Record<HealSection, string[]> {
    return { novels: hiddenIds(this.st.health, 'novels'), manga: hiddenIds(this.st.health, 'manga'), ero: hiddenIds(this.st.health, 'ero') };
  }

  private changed(): void {
    const before = this.st.hidden;
    const now = this.hiddenNow();
    const areas = HEAL_SECTIONS.filter((a) => before[a].join('\u0001') !== now[a].join('\u0001'));
    this.st.hidden = now;
    for (const a of areas) void this.d.core('heal.skip.set', { section: a, ids: now[a] }).catch(() => undefined);
    this.d.publish(now, this.unseen(), areas, this.anything());
    this.save();
    for (const fn of this.listeners) fn();
  }

  private save(): void {
    if (this.writeTimer) return;
    this.writeTimer = setTimeout(() => this.flush(), 200);
  }

  flush(): void {
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.writeTimer = null;
    const counts = Object.entries(this.st.counts);
    if (counts.length > MAX_COUNTS) this.st.counts = Object.fromEntries(counts.slice(-MAX_COUNTS));
    try {
      this.d.write(JSON.stringify(this.st));
    } catch {
      // storage full: kept for this run
    }
  }

  /** A backup was restored (its copy of the state is in localStorage now). */
  reload(): void {
    this.st = parse(this.d.read());
    this.st.hidden = this.hiddenNow();
    this.d.publish(this.st.hidden, this.unseen(), HEAL_SECTIONS, this.anything());
    this.syncCore();
    for (const fn of this.listeners) fn();
  }

  /** The core's update checks skip what is hidden (sent at start: the core may have restarted without it). */
  syncCore(): void {
    for (const a of HEAL_SECTIONS) void this.d.core('heal.skip.set', { section: a, ids: this.st.hidden[a] }).catch(() => undefined);
  }

  markSeen(): void {
    if (this.unseen() === 0) return;
    this.st.seenAt = this.d.now();
    this.changed();
  }

  private adapter(area: HealSection): SectionAdapter | undefined {
    return this.d.adapters.find((a) => a.area === area);
  }

  private async nameOf(area: HealSection, sourceId: string): Promise<string> {
    const k = healthKey(area, sourceId);
    const a = this.adapter(area);
    const refs = a?.ready() ? await a.sources().catch(() => null) : null;
    const name = refs?.all.find((s) => s.id === sourceId)?.name;
    if (name) this.st.names[k] = name;
    return name ?? this.st.names[k] ?? sourceId;
  }

  private note(n: Omit<HealNote, 'id' | 'at'>): HealNote {
    const at = this.d.now();
    const full: HealNote = { ...n, id: noteId(at), at };
    this.st.notes = addNote(this.st.notes, full);
    this.d.log?.(`heal: ${n.kind} ${n.section}/${n.sourceId}${n.key ? ` ${n.key}` : ''}`);
    return full;
  }

  // ---------- 1 + 3: outcomes ----------

  /**
   * One watched call's outcome. A failure counts at once. A screen call that worked is not trusted to clear a failing
   * source (it may have been answered from the core's cache while the site is down): it asks for the uncached re-test
   * right away instead, and that decides.
   */
  observe(c: SeenCall): void {
    const t = callTarget(c);
    if (!t) return;
    if (c.error !== null && t.key !== undefined && seriesGone(c.error)) {
      // The site answered: the source works, that one series is gone from it.
      const ref = seriesRef(t.area, t.sourceId, t.key);
      if (!this.st.gone.includes(ref)) this.st.gone = [...this.st.gone, ref].slice(-200);
      this.save();
      return;
    }
    if (c.error === null) {
      this.retestSoon(t.area, t.sourceId);
      return;
    }
    const o = classifyError(c.error, c.online);
    if (o) this.outcome(t.area, t.sourceId, o);
  }

  /** A failing source just answered a screen: its re-test now (one at a time per source). */
  private retestSoon(area: HealSection, sourceId: string): void {
    const k = healthKey(area, sourceId);
    const a = this.adapter(area);
    if (!this.st.health[k] || this.probing.has(k) || !a?.ready()) return;
    this.probing.add(k);
    void this.probeNow(a, sourceId).finally(() => this.probing.delete(k));
  }

  outcome(area: HealSection, sourceId: string, o: Outcome): void {
    const k = healthKey(area, sourceId);
    const before = this.st.health[k];
    if (o.ok && !before) {
      if (this.st.gone.length) this.save();
      return;
    }
    const { rec, event } = recordOutcome(before, o, this.d.now());
    if (rec) this.st.health[k] = rec;
    else delete this.st.health[k];
    if (!o.ok && o.kind === 'check') this.clearSoon(area, sourceId);
    if (event === 'hidden') void this.onHidden(area, sourceId);
    else if (event === 'back') void this.onBack(area, sourceId);
    else this.save();
    if (event) this.changed();
  }

  private async onHidden(area: HealSection, sourceId: string): Promise<void> {
    const sourceName = await this.nameOf(area, sourceId);
    const k = healthKey(area, sourceId);
    const rec = this.st.health[k];
    if (!rec || rec.hiddenAt === undefined) return;
    if (rec.kind === 'check') {
      // The hidden web view already had its go (clearSoon on the first check): ask, once per hidden streak.
      if (rec.askedAt === undefined) {
        this.st.health[k] = { ...rec, askedAt: this.d.now() };
        this.note({ kind: 'check', section: area, sourceId, sourceName });
      }
    } else this.note({ kind: 'hidden', section: area, sourceId, sourceName });
    this.changed();
  }

  private async onBack(area: HealSection, sourceId: string): Promise<void> {
    const sourceName = await this.nameOf(area, sourceId);
    this.note({ kind: 'back', section: area, sourceId, sourceName });
    this.changed();
  }

  /** A site check: the hidden web view tries first (quietly), then the source is asked again. */
  private clearSoon(area: HealSection, sourceId: string): void {
    const k = healthKey(area, sourceId);
    const at = this.clearing.get(k);
    if (at !== undefined && this.d.now() - at < CLEAR_EVERY_MS) return;
    this.clearing.set(k, this.d.now());
    const a = this.adapter(area);
    if (!a?.ready()) return;
    void (async () => {
      const ran = await a.clearCheck(sourceId).catch(() => false);
      if (ran) await this.probeNow(a, sourceId);
    })();
  }

  /** A quiet re-test, its outcome recorded like a screen call's. */
  private async probeNow(a: SectionAdapter, sourceId: string): Promise<void> {
    let o: Outcome | null;
    try {
      await a.probe(sourceId);
      o = { ok: true };
    } catch (err) {
      o = classifyError(err, this.d.online?.() ?? true);
    }
    if (o) this.outcome(a.area, sourceId, o);
  }

  // ---------- the timer ----------

  /** Re-tests that are due, the core's not-found signals and the move scan (every SCAN_MS). */
  async tick(force = false): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = this.d.now();
      for (const [k, rec] of Object.entries(this.st.health)) {
        if (!retestDue(rec, now)) continue;
        const s = splitHealthKey(k);
        const a = s ? this.adapter(s.section) : undefined;
        if (!s || !a?.ready()) continue;
        this.st.health[k] = retestStarted(rec, now);
        this.save();
        if (rec.kind === 'check') {
          this.clearing.set(k, now);
          await a.clearCheck(s.sourceId).catch(() => false);
        }
        await this.probeNow(a, s.sourceId);
      }
      if (force || now - this.lastScan >= SCAN_MS) {
        this.lastScan = now;
        await this.takeSignals();
        for (const a of this.d.adapters) if (a.ready() && a.moves) await this.scan(a, a.moves);
      }
    } finally {
      this.busy = false;
    }
  }

  /** Not-found answers the core's background update checks met. */
  private async takeSignals(): Promise<void> {
    const r = (await this.d.core('heal.signals.take').catch(() => null)) as { signals?: { section?: unknown; sourceId?: unknown; key?: unknown }[] } | null;
    for (const s of r?.signals ?? []) {
      if ((s.section === 'manga' || s.section === 'novels') && typeof s.sourceId === 'string' && typeof s.key === 'string') {
        const ref = seriesRef(s.section, s.sourceId, s.key);
        if (!this.st.gone.includes(ref)) this.st.gone.push(ref);
      }
    }
  }

  // ---------- 2: moving series ----------

  private async scan(a: SectionAdapter, m: SectionMoves): Promise<void> {
    const [lib, refs] = await Promise.all([m.library().catch(() => null), a.sources().catch(() => null)]);
    if (!lib || !refs) return;
    const now = this.d.now();
    const installed = new Set(refs.all.map((s) => s.id));
    for (const s of refs.all) this.st.names[healthKey(a.area, s.id)] = s.name;
    const inLib = new Set<string>();
    const due: { item: LibItem; why: string }[] = [];
    for (const item of lib) {
      const ref = seriesRef(a.area, item.sourceId, item.key);
      inLib.add(ref);
      if (item.count && item.count > 0) this.st.counts[ref] = item.count;
      const why = this.st.gone.includes(ref) ? 'not found' : !installed.has(item.sourceId) ? 'source removed' : brokenForDays(this.st.health[healthKey(a.area, item.sourceId)], now) ? 'source down for days' : '';
      if (!why || this.st.keep.includes(ref)) continue;
      const tried = this.st.tried[ref];
      if (tried !== undefined && now - tried < RETRY_MOVE_MS) continue;
      due.push({ item, why });
    }
    // Gone signals about series no longer in the library are dropped; so are open "choose" notes for them.
    const area = a.area;
    this.st.gone = this.st.gone.filter((r) => !r.startsWith(`${area}\u0001`) || inLib.has(r));
    for (const n of this.st.notes) if (n.section === area && n.kind === 'unmatched' && !n.done && n.key !== undefined && !inLib.has(seriesRef(area, n.sourceId, n.key))) this.st.notes = markDone(this.st.notes, n.id);
    this.save();
    for (const d of due) await this.tryMove(a, m, refs, d.item, d.why);
  }

  private async tryMove(a: SectionAdapter, m: SectionMoves, refs: SourceRefs, item: LibItem, why: string): Promise<void> {
    const area = a.area;
    const ref = seriesRef(area, item.sourceId, item.key);
    this.st.tried[ref] = this.d.now();
    this.save();
    const fromName = refs.all.find((s) => s.id === item.sourceId)?.name ?? this.st.names[healthKey(area, item.sourceId)] ?? item.sourceId;
    const hidden = new Set(this.st.hidden[area]);
    const targets = refs.on.filter((s) => s.id !== item.sourceId && !hidden.has(s.id)).slice(0, MAX_TARGETS);
    const from = { title: item.title, author: item.author, count: item.count && item.count > 0 ? item.count : this.st.counts[ref] };
    const candidates: MatchCandidate[] = [];
    for (const t of targets) {
      const found = await m.search(t.id, item.title).catch(() => [] as MatchCandidate[]);
      const strong = rankMatches(item.title, found.map((c) => ({ ...c, name: c.title }))).filter((c) => c.score >= STRONG_MATCH);
      for (const c of strong.slice(0, COUNTED_PER_SOURCE)) {
        const count = c.count ?? (await m.count(c).catch(() => undefined));
        const { name: _n, score: _s, ...cand } = c;
        candidates.push({ ...cand, ...(count !== undefined ? { count } : {}) });
      }
    }
    const { match } = confidentMatch(from, candidates);
    this.st.gone = this.st.gone.filter((r) => r !== ref);
    if (match) {
      try {
        const undo = await m.move(item, match);
        const toName = refs.all.find((s) => s.id === match.sourceId)?.name ?? match.sourceId;
        this.note({ kind: 'moved', section: area, sourceId: item.sourceId, sourceName: fromName, key: item.key, title: item.title, to: { sourceId: match.sourceId, sourceName: toName, key: match.key, title: match.title }, undo });
        this.d.log?.(`heal: moved a series (${why}) ${item.sourceId} -> ${match.sourceId}`);
        this.changed();
        return;
      } catch (err) {
        this.d.log?.(`heal: move failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    // No confident match (or the move failed): the owner's choice, the note opens Migrate.
    this.note({ kind: 'unmatched', section: area, sourceId: item.sourceId, sourceName: fromName, key: item.key, title: item.title });
    this.changed();
  }

  // ---------- 4: the note's buttons ----------

  async undo(id: string): Promise<void> {
    const n = this.st.notes.find((x) => x.id === id);
    const m = n ? this.adapter(n.section)?.moves : undefined;
    if (!n || n.kind !== 'moved' || n.undo === undefined || !m || n.key === undefined) throw new Error('This move can’t be undone any more');
    await m.undo(n.undo);
    const ref = seriesRef(n.section, n.sourceId, n.key);
    if (!this.st.keep.includes(ref)) this.st.keep.push(ref);
    this.st.notes = markUndone(this.st.notes, id, this.d.now());
    // The owner did this on the screen: the "moved back" line isn't news to him.
    this.st.seenAt = Math.max(this.st.seenAt, this.d.now());
    this.changed();
  }

  choose(id: string): void {
    const n = this.st.notes.find((x) => x.id === id);
    const m = n ? this.adapter(n.section)?.moves : undefined;
    if (!n || n.key === undefined || !m) return;
    m.choose({ sourceId: n.sourceId, key: n.key, title: n.title ?? '' });
  }

  /** The visible check for a note (or a hidden source); true once it passed and the source answers again. */
  async check(area: HealSection, sourceId: string, noteIdToClose?: string): Promise<boolean> {
    const a = this.adapter(area);
    if (!a?.ready()) return false;
    const passed = await a.verify(sourceId).catch(() => false);
    if (!passed) return false;
    await this.probeNow(a, sourceId);
    if (noteIdToClose) this.st.notes = markDone(this.st.notes, noteIdToClose);
    this.changed();
    return this.health(area, sourceId) === undefined;
  }

  /** "Check Now" on a hidden source: the same quiet re-test, right away. */
  async retestNow(area: HealSection, sourceId: string): Promise<boolean> {
    const a = this.adapter(area);
    const rec = this.st.health[healthKey(area, sourceId)];
    if (!a?.ready() || !rec) return rec === undefined;
    if (rec.kind === 'check') await a.clearCheck(sourceId).catch(() => false);
    await this.probeNow(a, sourceId);
    return this.health(area, sourceId) === undefined;
  }
}
