/**
 * ERO › Likes and the taste model (personal flavor, owner spec 2026-12-12). Everything is computed from stored signals,
 * so removing a feature or resetting is just a change to the list it is computed from.
 *
 *  - Likes (♥ on a post page, the in-post player bar and the Watch swipe feed): newest first, at most 5,000, with the
 *    tile fields and the post's people/genres (the Liked grid draws without asking the site).
 *  - Smaller signals: Saved (+1.5), watched to the end (+1: 90 % in, or the last 15 s), downloaded (+1.5), skipped
 *    within ~3 s in the swipe feed (−0.5). One signal of each kind per post (the newest). At most 3,000.
 *  - A hidden person / genre (media.hide) weighs −5 (muted hard); a feature removed on Your Taste is muted (0, and
 *    nothing learns it again until it is restored or the taste is reset).
 *  - Older signals count less: half-life 30 days, applied when the model is built.
 *
 * Features of a post (featuresOf): its source, its genres (normalized across sources by the service's genre key + the
 * user's merges, so the same genre on two sources is one feature; tags the app never shows are left out), its people
 * and series (by normalized name, so the same person on two sources is one feature), photo vs video, a resolution
 * bucket (from height: SD < 720 ≤ 720p < 1080 ≤ 1080p < 1440 ≤ 1440p < 2160 ≤ 4K) and a length bucket (durationSec:
 * under 1 min, 1–5, 5–20, 20+ min).
 *
 * A post's score = Σ typeWeight × taste over its features (person 1.5, genre 1.0, type 0.5, length 0.4, resolution
 * 0.4, source 0.3), the genre part divided by √(number of genres on the post) so tag-spam posts don't win. Its "why" is
 * its two biggest positive contributions as short text ("Cosplay · 1080p").
 *
 * Stored in media/taste.json (local, in the ERO backup section: backup/sections.ts mergeTaste). The For You pool
 * (posts the app listed in the last 7 days, at most 2,000) is media/taste-pool.json: a cache, never in a backup.
 */
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type { GroupKind, MediaGroupRef, MediaPost } from './contract.ts';

const DAY = 86_400_000;
export const TASTE_FILE = 'media/taste.json';
export const TASTE_POOL_FILE = 'media/taste-pool.json';
export const MAX_LIKES = 5000;
export const MAX_SIGNALS = 3000;
export const MAX_MUTED = 2000;
export const MAX_POOL = 2000;
export const POOL_MS = 7 * DAY;
export const HALF_LIFE_MS = 30 * DAY;
/** Likes needed before For You, the feed lean and the For You sort's ranking switch on. */
export const READY_LIKES = 3;
export const LIKE_WEIGHT = 3;
export type SignalKind = 'save' | 'end' | 'dl' | 'skip';
export const SIGNAL_KINDS: readonly SignalKind[] = ['save', 'end', 'dl', 'skip'];
export const SIGNAL_WEIGHT: Record<SignalKind, number> = { save: 1.5, end: 1, dl: 1.5, skip: -0.5 };
export const HIDDEN_WEIGHT = -5;

export type FeatureType = 'person' | 'genre' | 'source' | 'length' | 'res' | 'type';
export const FEATURE_TYPES: readonly FeatureType[] = ['genre', 'person', 'source', 'length', 'res', 'type'];
export const TYPE_WEIGHT: Record<FeatureType, number> = { person: 1.5, genre: 1, type: 0.5, length: 0.4, res: 0.4, source: 0.3 };

/** A post as the taste file keeps it (titles and covers only on likes). */
export interface TastePost {
  id: string;
  title?: string;
  cover?: string;
  hasVideo: boolean;
  durationSec?: number;
  height?: number;
  photoCount?: number;
  date?: string;
  groups?: MediaGroupRef[];
}
export interface LikeEntry {
  sourceId: string;
  post: TastePost;
  at: number;
}
export interface SignalEntry {
  k: SignalKind;
  sourceId: string;
  post: TastePost;
  at: number;
}
export interface TasteFile {
  schemaVersion: 1;
  likes: LikeEntry[];
  signals: SignalEntry[];
  /** Feature keys removed on Your Taste. */
  muted: string[];
}
export interface PoolEntry {
  sourceId: string;
  post: TastePost;
  at: number;
}

export interface Feature {
  key: string;
  type: FeatureType;
  label: string;
}

/** What featuresOf needs from the service: genre normalization (null = a tag the app never shows) and source names. */
export interface FeatureCtx {
  genre(name: string): { key: string; label: string } | null;
  sourceName(id: string): string | undefined;
}

export const postKeyOf = (sourceId: string, postId: string): string => `${sourceId}|${postId}`;

/** nameKey results (people repeat across thousands of stored posts; normalize + a Unicode split is slow without a JIT). */
const nameKeys = new Map<string, string>();

/** A name compared across sources: case, accents, punctuation and spacing ignored ("Ari  Valé" = "ari vale"). */
export function nameKey(name: string): string {
  let k = nameKeys.get(name);
  if (k !== undefined) return k;
  k = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(' ');
  if (nameKeys.size >= 20_000) nameKeys.clear();
  nameKeys.set(name, k);
  return k;
}

export const RES_LABEL: Record<string, string> = { SD: 'SD', '720': '720p', '1080': '1080p', '1440': '1440p', '4K': '4K' };
export const LEN_LABEL: Record<string, string> = { lt1: 'Under 1 min', '1-5': '1–5 min', '5-20': '5–20 min', '20+': '20+ min' };
export const TYPE_LABEL: Record<string, string> = { video: 'Videos', photo: 'Photos', both: 'Videos + Photos' };

/** The resolution bucket of a video's height (its shorter side). */
export function resBucket(height: number | undefined): string | undefined {
  if (height === undefined || !Number.isFinite(height) || height <= 0) return undefined;
  if (height < 720) return 'SD';
  if (height < 1080) return '720';
  if (height < 1440) return '1080';
  if (height < 2160) return '1440';
  return '4K';
}

/** The length bucket of a video: under 1 min, 1–5, 5–20, 20+ min. */
export function lenBucket(sec: number | undefined): string | undefined {
  if (sec === undefined || !Number.isFinite(sec) || sec <= 0) return undefined;
  if (sec < 60) return 'lt1';
  if (sec < 300) return '1-5';
  if (sec < 1200) return '5-20';
  return '20+';
}

/**
 * featuresOf results per feature context and post object (a stored like / signal / pool post keeps its object until it
 * changes, so its features are worked out once per context instead of on every model build and For You pass). The
 * service keeps one context while genre merges, the source list and the bundled genre map stay the same.
 */
const featureMemo = new WeakMap<FeatureCtx, WeakMap<object, { sourceId: string; feats: Feature[] }>>();

/** featuresOf, remembered for this post object under this context (callers never change the returned list). */
export function featuresOfCached(sourceId: string, p: TastePost, ctx: FeatureCtx): Feature[] {
  let m = featureMemo.get(ctx);
  if (!m) featureMemo.set(ctx, (m = new WeakMap()));
  const had = m.get(p);
  if (had && had.sourceId === sourceId) return had.feats;
  const feats = featuresOf(sourceId, p, ctx);
  m.set(p, { sourceId, feats });
  return feats;
}

/** Every feature of a post (keys unique). */
export function featuresOf(sourceId: string, p: TastePost, ctx: FeatureCtx): Feature[] {
  const out = new Map<string, Feature>();
  const add = (key: string, type: FeatureType, label: string): void => void (out.has(key) || out.set(key, { key, type, label }));
  add(`source:${sourceId}`, 'source', ctx.sourceName(sourceId) ?? sourceId);
  const kind = p.hasVideo ? ((p.photoCount ?? 0) > 0 ? 'both' : 'video') : 'photo';
  add(`type:${kind}`, 'type', TYPE_LABEL[kind] as string);
  if (p.hasVideo) {
    const r = resBucket(p.height);
    if (r) add(`res:${r}`, 'res', RES_LABEL[r] as string);
    const l = lenBucket(p.durationSec);
    if (l) add(`length:${l}`, 'length', LEN_LABEL[l] as string);
  }
  for (const g of p.groups ?? []) {
    if (g.kind === 'genre') {
      const gk = ctx.genre(g.name || g.id);
      if (gk) add(`genre:${gk.key}`, 'genre', gk.label);
    } else {
      const n = nameKey(g.name);
      add(`person:${g.kind}:${n || `${sourceId}|${g.id}`}`, 'person', g.name.trim() || g.id);
    }
  }
  return [...out.values()];
}

/** The feature key of a hidden person/series/genre (media.hide), or null for a genre the app never shows. */
export function hiddenKeyOf(h: { kind: GroupKind; name: string; sourceId?: string; id?: string }, ctx: FeatureCtx): string | null {
  if (h.kind === 'genre') {
    const g = ctx.genre(h.name);
    return g ? `genre:${g.key}` : null;
  }
  const n = nameKey(h.name);
  return `person:${h.kind}:${n || `${h.sourceId ?? ''}|${h.id ?? ''}`}`;
}

/** Weight of a signal `ageMs` old: halves every 30 days. */
export function decay(ageMs: number): number {
  return 0.5 ** (Math.max(0, ageMs) / HALF_LIFE_MS);
}

export interface TasteModel {
  weights: Map<string, number>;
  features: Map<string, Feature>;
  likes: number;
  /** Enough likes for For You, the feed lean and the For You sort. */
  ready: boolean;
}

/** The learned part of a model (likes + signals, no hidden overlay) as of `at`; see buildModel. */
export interface TasteBase {
  weights: Map<string, number>;
  features: Map<string, Feature>;
  likes: number;
  at: number;
}

/** Per feature Σ signal weight × decay at `now` (muted features left out: they learn nothing). */
export function buildBase(file: Pick<TasteFile, 'likes' | 'signals' | 'muted'>, ctx: FeatureCtx, now: number): TasteBase {
  const muted = new Set(file.muted);
  const weights = new Map<string, number>();
  const features = new Map<string, Feature>();
  const add = (sourceId: string, p: TastePost, w: number, at: number): void => {
    const d = w * decay(now - at);
    for (const f of featuresOfCached(sourceId, p, ctx)) {
      if (muted.has(f.key)) continue;
      weights.set(f.key, (weights.get(f.key) ?? 0) + d);
      if (!features.has(f.key)) features.set(f.key, f);
    }
  };
  for (const l of file.likes) add(l.sourceId, l.post, LIKE_WEIGHT, l.at);
  for (const s of file.signals) add(s.sourceId, s.post, SIGNAL_WEIGHT[s.k] ?? 0, s.at);
  return { weights, features, likes: file.likes.length, at: now };
}

/**
 * A model at `now` from a base built earlier: every learned weight decays by the same factor over the same time
 * (Σ w·0.5^((now−at)/H) = 0.5^((now−t0)/H) · Σ w·0.5^((t0−at)/H)), so the base is scaled instead of rebuilt. Hidden
 * people/genres then weigh HIDDEN_WEIGHT.
 */
export function modelAt(base: TasteBase, now: number, hidden: Iterable<{ key: string; label: string; type?: FeatureType }> = []): TasteModel {
  const f = now === base.at ? 1 : decay(now - base.at);
  const weights = new Map<string, number>();
  for (const [k, w] of base.weights) weights.set(k, f === 1 ? w : w * f);
  let features = base.features;
  for (const h of hidden) {
    weights.set(h.key, HIDDEN_WEIGHT);
    if (!features.has(h.key)) {
      if (features === base.features) features = new Map(base.features);
      features.set(h.key, { key: h.key, type: h.type ?? (h.key.startsWith('genre:') ? 'genre' : 'person'), label: h.label });
    }
  }
  return { weights, features, likes: base.likes, ready: base.likes >= READY_LIKES };
}

/**
 * The model from the stored signals at `now`: per feature Σ signal weight × decay. Muted features are left out (and
 * learn nothing); hidden ones weigh HIDDEN_WEIGHT.
 */
export function buildModel(file: Pick<TasteFile, 'likes' | 'signals' | 'muted'>, ctx: FeatureCtx, now: number, hidden: Iterable<{ key: string; label: string; type?: FeatureType }> = []): TasteModel {
  return modelAt(buildBase(file, ctx, now), now, hidden);
}

export interface Scored {
  score: number;
  /** Its two biggest positive contributions, as display text. */
  why: string[];
}

/** A post's score under the model (see the file comment) and why. */
export function scoreFeatures(model: TasteModel, feats: Feature[]): Scored {
  const genres = feats.filter((f) => f.type === 'genre').length;
  const parts: { label: string; c: number }[] = [];
  let score = 0;
  for (const f of feats) {
    const w = model.weights.get(f.key);
    if (!w) continue;
    let c = TYPE_WEIGHT[f.type] * w;
    if (f.type === 'genre' && genres > 1) c /= Math.sqrt(genres);
    score += c;
    if (c > 0) parts.push({ label: f.label, c });
  }
  parts.sort((a, b) => b.c - a.c);
  return { score, why: parts.slice(0, 2).map((x) => x.label) };
}

export function scorePost(model: TasteModel, sourceId: string, p: TastePost, ctx: FeatureCtx): Scored {
  return scoreFeatures(model, featuresOf(sourceId, p, ctx));
}

/** "Cosplay · 1080p" (empty when nothing matched). */
export const whyText = (why: string[]): string => why.join(' · ');

/**
 * The Watch feed's lean: with a ready taste, about `ratio` of the queue are the best matches (highest score first) and
 * the rest stays exploration (unscored or non-positive posts, in the queue's own order), interleaved so every stretch
 * keeps the mix. A permutation of 0..n-1: nothing is dropped.
 */
export function leanOrder(scores: readonly number[], ratio = 0.75): number[] {
  const idx = scores.map((s, i) => ({ s, i }));
  const best = idx.filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.i);
  const explore = idx.filter((x) => !(x.s > 0)).map((x) => x.i);
  const out: number[] = [];
  let b = 0;
  let e = 0;
  for (let k = 0; k < scores.length; k++) {
    const wantBest = b < Math.ceil((k + 1) * ratio);
    if ((wantBest && b < best.length) || e >= explore.length) out.push(best[b++] as number);
    else out.push(explore[e++] as number);
  }
  return out;
}

/** A post's fields as the taste file keeps them: tile fields on likes and the pool (`tile`), otherwise only what features need. */
export function keepPost(p: Partial<MediaPost> & { id: string; hasVideo?: boolean }, tile: boolean): TastePost {
  const out: TastePost = { id: String(p.id).slice(0, 300), hasVideo: p.hasVideo === true };
  if (tile) {
    if (typeof p.title === 'string') out.title = p.title.slice(0, 300);
    if (typeof p.cover === 'string' && /^https?:/i.test(p.cover)) out.cover = p.cover.slice(0, 2000);
    if (typeof p.date === 'string') out.date = p.date.slice(0, 40);
  }
  if (typeof p.durationSec === 'number' && Number.isFinite(p.durationSec) && p.durationSec > 0) out.durationSec = Math.round(p.durationSec);
  if (typeof p.height === 'number' && Number.isFinite(p.height) && p.height > 0) out.height = Math.round(p.height);
  if (typeof p.photoCount === 'number' && Number.isFinite(p.photoCount) && p.photoCount > 0) out.photoCount = Math.round(p.photoCount);
  const g = Array.isArray(p.groups) ? p.groups.filter((x) => x && typeof x.id === 'string' && typeof x.kind === 'string').slice(0, 12) : [];
  if (g.length) out.groups = g.map((x) => ({ kind: x.kind, id: x.id.slice(0, 200), name: typeof x.name === 'string' ? x.name.slice(0, 120) : '' }));
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function postOf(v: unknown, tile: boolean): TastePost | null {
  if (!isObj(v) || typeof v.id !== 'string' || !v.id) return null;
  return keepPost(v as unknown as MediaPost, tile);
}

/** A taste file read back (or a backup's copy): unknown parts dropped, caps applied, newest first. */
export function cleanTaste(v: unknown): TasteFile {
  const o = isObj(v) ? v : {};
  const likes: LikeEntry[] = [];
  const seenL = new Set<string>();
  for (const x of Array.isArray(o.likes) ? o.likes : []) {
    if (!isObj(x) || typeof x.sourceId !== 'string') continue;
    const post = postOf(x.post, true);
    const k = post ? postKeyOf(x.sourceId, post.id) : '';
    if (!post || seenL.has(k)) continue;
    seenL.add(k);
    likes.push({ sourceId: x.sourceId, post, at: num(x.at) });
  }
  const signals: SignalEntry[] = [];
  const seenS = new Set<string>();
  for (const x of Array.isArray(o.signals) ? o.signals : []) {
    if (!isObj(x) || typeof x.sourceId !== 'string' || !SIGNAL_KINDS.includes(x.k as SignalKind)) continue;
    const post = postOf(x.post, false);
    const k = post ? `${String(x.k)}|${postKeyOf(x.sourceId, post.id)}` : '';
    if (!post || seenS.has(k)) continue;
    seenS.add(k);
    signals.push({ k: x.k as SignalKind, sourceId: x.sourceId, post, at: num(x.at) });
  }
  const muted = [...new Set((Array.isArray(o.muted) ? o.muted : []).filter((k): k is string => typeof k === 'string' && k.length < 400))];
  likes.sort((a, b) => b.at - a.at);
  signals.sort((a, b) => b.at - a.at);
  return { schemaVersion: 1, likes: likes.slice(0, MAX_LIKES), signals: signals.slice(0, MAX_SIGNALS), muted: muted.slice(0, MAX_MUTED) };
}

/**
 * A backup's taste folded into this phone's (backup/sections.ts, merge mode): likes unioned by post (the newer like
 * kept), signals unioned per kind and post (the newest kept), muted features unioned.
 */
export function mergeTaste(cur: unknown, bak: unknown): TasteFile {
  const c = cleanTaste(cur);
  const b = cleanTaste(bak);
  const likes = new Map<string, LikeEntry>();
  for (const x of [...b.likes, ...c.likes]) {
    const k = postKeyOf(x.sourceId, x.post.id);
    const had = likes.get(k);
    if (!had || x.at >= had.at) likes.set(k, x);
  }
  const signals = new Map<string, SignalEntry>();
  for (const x of [...b.signals, ...c.signals]) {
    const k = `${x.k}|${postKeyOf(x.sourceId, x.post.id)}`;
    const had = signals.get(k);
    if (!had || x.at >= had.at) signals.set(k, x);
  }
  return cleanTaste({ likes: [...likes.values()], signals: [...signals.values()], muted: [...c.muted, ...b.muted] });
}

export interface TasteDeps {
  store: FileStore;
  now(): number;
  log(level: 'info' | 'warn', message: string): void;
  timer?: { set(ms: number, cb: () => void): number; clear(id: number): void };
}

/**
 * Taste-file writes are batched this long (with a timer): a burst of swipes (skip signals), hearts or saves writes the
 * file once instead of every time (it holds up to 5,000 likes with their tiles, ~2.7 MB). media.flush (the app going
 * to the background, backups, restores) writes at once.
 */
export const TASTE_WRITE_MS = 1500;

/** media/taste.json and the For You pool, kept in memory once read; changes are written batched (atomic writes). */
export class TasteStore {
  private file: TasteFile | null = null;
  private fileDirty = false;
  private fileTimer: number | undefined;
  private pool: Map<string, PoolEntry> | null = null;
  private poolDirty = false;
  private poolTimer: number | undefined;
  /** Bumped by every change of the taste file (the service's model cache and For You sort buffers key on it). */
  version = 0;

  private readonly d: TasteDeps;

  constructor(d: TasteDeps) {
    this.d = d;
  }

  async load(): Promise<TasteFile> {
    if (this.file) return this.file;
    let raw: unknown = null;
    try {
      const t = await this.d.store.readText(TASTE_FILE);
      raw = t ? (JSON.parse(t) as unknown) : null;
    } catch (err) {
      this.d.log('warn', `media: ${TASTE_FILE} unreadable, starting empty: ${String(err)}`);
    }
    this.file = cleanTaste(raw);
    return this.file;
  }

  /** The file changed: the model is out of date at once; the write waits TASTE_WRITE_MS (no timer: written now). */
  private async write(): Promise<void> {
    if (!this.file) return;
    this.version++;
    this.fileDirty = true;
    const t = this.d.timer;
    if (!t) return this.flushFile();
    this.fileTimer ??= t.set(TASTE_WRITE_MS, () => {
      this.fileTimer = undefined;
      void this.flushFile().catch((err: unknown) => this.d.log('warn', `media: ${TASTE_FILE} not saved: ${String(err)}`));
    });
  }

  private async flushFile(): Promise<void> {
    if (this.fileTimer !== undefined) this.d.timer?.clear(this.fileTimer);
    this.fileTimer = undefined;
    if (!this.fileDirty || !this.file) return;
    this.fileDirty = false;
    this.d.store.mkdirp('media');
    await this.d.store.writeText(TASTE_FILE, JSON.stringify(this.file));
  }

  /** Every batched write now: the taste file and the For You pool (media.flush). */
  async flush(): Promise<void> {
    await this.flushFile();
    await this.flushPool();
  }

  /** A backup restore rewrote the file: read it again on next use (media.reloadState flushes first). */
  reload(): void {
    if (this.fileTimer !== undefined) this.d.timer?.clear(this.fileTimer);
    this.fileTimer = undefined;
    this.fileDirty = false;
    this.file = null;
    this.version++;
  }

  async like(sourceId: string, post: TastePost, on: boolean): Promise<{ liked: boolean; count: number; key: string }> {
    const f = await this.load();
    const key = postKeyOf(sourceId, post.id);
    const rest = f.likes.filter((x) => postKeyOf(x.sourceId, x.post.id) !== key);
    f.likes = on ? [{ sourceId, post, at: this.d.now() }, ...rest].slice(0, MAX_LIKES) : rest;
    await this.write();
    return { liked: on, count: f.likes.length, key };
  }

  /** Adds (or with on = false removes) a post's signal of one kind; one per kind and post, the newest kept. */
  async signal(k: SignalKind, sourceId: string, post: TastePost, on = true): Promise<void> {
    const f = await this.load();
    const key = postKeyOf(sourceId, post.id);
    const had = f.signals.some((x) => x.k === k && postKeyOf(x.sourceId, x.post.id) === key);
    if (!on && !had) return;
    const rest = f.signals.filter((x) => !(x.k === k && postKeyOf(x.sourceId, x.post.id) === key));
    f.signals = on ? [{ k, sourceId, post, at: this.d.now() }, ...rest].slice(0, MAX_SIGNALS) : rest;
    await this.write();
  }

  async hasSignal(k: SignalKind, sourceId: string, postId: string): Promise<boolean> {
    const key = postKeyOf(sourceId, postId);
    return (await this.load()).signals.some((x) => x.k === k && postKeyOf(x.sourceId, x.post.id) === key);
  }

  async mute(key: string, on: boolean): Promise<{ muted: boolean }> {
    const f = await this.load();
    const rest = f.muted.filter((k) => k !== key);
    f.muted = on ? [key, ...rest].slice(0, MAX_MUTED) : rest;
    await this.write();
    return { muted: on };
  }

  /** Reset Taste: every like, signal and removed feature goes (the pool is only a cache of listed posts: kept). */
  async reset(): Promise<{ removed: number }> {
    const f = await this.load();
    const removed = f.likes.length + f.signals.length;
    this.file = { schemaVersion: 1, likes: [], signals: [], muted: [] };
    await this.write();
    return { removed };
  }

  // ---- the For You pool ---------------------------------------------------------------------------------------------

  private async poolMap(): Promise<Map<string, PoolEntry>> {
    if (this.pool) return this.pool;
    const m = new Map<string, PoolEntry>();
    try {
      const t = await this.d.store.readText(TASTE_POOL_FILE);
      const v: unknown = t ? JSON.parse(t) : null;
      const cut = this.d.now() - POOL_MS;
      for (const x of isObj(v) && Array.isArray(v.items) ? v.items : []) {
        if (!isObj(x) || typeof x.sourceId !== 'string' || num(x.at) < cut) continue;
        const post = postOf(x.post, true);
        if (post) m.set(postKeyOf(x.sourceId, post.id), { sourceId: x.sourceId, post, at: num(x.at) });
      }
    } catch {
      // a cache: starts empty
    }
    this.pool = m;
    return m;
  }

  /** Posts a list showed (any source list, search, group, feed or the Home grid): the For You candidates. */
  async noteListed(sourceId: string, items: readonly MediaPost[]): Promise<void> {
    if (!items.length) return;
    const m = await this.poolMap();
    const now = this.d.now();
    for (const p of items) {
      const k = postKeyOf(sourceId, p.id);
      m.delete(k);
      m.set(k, { sourceId, post: keepPost(p, true), at: now });
    }
    this.trimPool(now);
    this.poolDirty = true;
    const t = this.d.timer;
    if (!t) return this.flushPool();
    this.poolTimer ??= t.set(5000, () => {
      this.poolTimer = undefined;
      void this.flushPool().catch((err: unknown) => this.d.log('warn', `media: For You pool not saved: ${String(err)}`));
    });
  }

  private trimPool(now: number): void {
    const m = this.pool;
    if (!m) return;
    const cut = now - POOL_MS;
    for (const [k, v] of m) {
      if (m.size <= MAX_POOL && v.at >= cut) break;
      m.delete(k);
    }
  }

  async poolEntries(): Promise<PoolEntry[]> {
    const m = await this.poolMap();
    this.trimPool(this.d.now());
    return [...m.values()].reverse();
  }

  async flushPool(): Promise<void> {
    if (this.poolTimer !== undefined) this.d.timer?.clear(this.poolTimer);
    this.poolTimer = undefined;
    if (!this.poolDirty || !this.pool) return;
    this.poolDirty = false;
    this.d.store.mkdirp('media');
    await this.d.store.writeText(TASTE_POOL_FILE, JSON.stringify({ schemaVersion: 1, items: [...this.pool.values()] }));
  }
}
