/**
 * Playing an episode: one PlayerSession per opened show drives either the native player (AnimePlayer plugin,
 * ios/App/App/Native/Anime: AVPlayer, PiP, AirPlay, Now Playing, lock screen) or, where that plugin is missing (an
 * older app, the PC test shell, the demo), the page's own player (web-player.tsx). Both get the same episode state:
 * the variant (sub/dub, soft or burned-in subtitles), the stream and the headers its host wants, subtitle cues
 * converted from whatever the site serves, skip times (the site's, else AniSkip), the next episode, where to start.
 * The session saves progress (every few seconds, on pause and on close), remembers sub/dub and the subtitle
 * language per series, and moves on to the next episode.
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import type { AnimeAudio, AnimeCue, AnimeEpisodeWithState, AnimeSeriesPrefs, AnimeSeriesProgress, AnimeSettings, AnimeSkip, AnimeSources, AnimeSubtitle, AnimeThumb, AnimeVariant } from '../../core/anime/contract.ts';
import { audioChoices, cleanSkips, firstStream, isWatched, nextEpisode, outroStart, pickSubtitle, pickVariant, playable, qualityCapFor, resumeAt, variantLabel } from '../../core/anime/playback.ts';
import { pushV2 } from '../shell/routes.tsx';
import { animeUiError } from './common.tsx';
import { animeCall, animeChanged, animeDemo } from './data.ts';
import { savedCuesFor, savedEpisode, setAnimePlaying, sweepWatchedDownloads } from './downloads.ts';
import { adoptNativeFit, videoFit } from '../native/video-fit.ts';
import { TachiNative, type GalleryPowerState } from '../native/prelude.ts';

// ---- the native plugin (AnimePlayerPlugin.swift) ----

export interface NativeVariant {
  id: string;
  label: string;
  audio: AnimeAudio;
  subs: AnimeVariant['subs'];
  url: string;
  type: 'hls' | 'mp4';
  headers: Record<string, string>;
}

export interface NativeOpenOptions {
  seriesTitle: string;
  title: string;
  episode: number;
  artwork?: string;
  variants: NativeVariant[];
  variantId: string;
  startAt: number;
  skips: AnimeSkip[];
  autoSkipIntro: boolean;
  autoSkipOutro: boolean;
  subtitles: { tracks: { id: string; label: string }[]; selected: string | null; cues: AnimeCue[]; style: AnimeSettings['style'] };
  thumbnails: AnimeThumb[];
  thumbnailHeaders: Record<string, string>;
  next: { episode: number; title: string } | null;
  autoNext: boolean;
  countdown: number;
  /** Highest picture height to pick (null = automatic). */
  maxHeight: number | null;
  /** A saved episode: its quality label; the Quality menu shows only that. */
  savedQuality?: string;
  /** The app-wide Fill / Fit choice (native/video-fit.ts): true = fill the screen. */
  fill: boolean;
  /** Seconds a double-tap and the back / forward buttons jump (Settings › Anime › Player). */
  seekStep: number;
  /** Picture in Picture starts by itself when the app is left during playback. */
  autoPip: boolean;
}

interface AnimePlayerPlugin {
  /** Presents the player (resolves once it is on screen). */
  open(opts: NativeOpenOptions): Promise<void>;
  /** Replaces the episode / variant in the open player. */
  load(opts: NativeOpenOptions): Promise<void>;
  setSubtitles(opts: { cues: AnimeCue[]; selected: string | null }): Promise<void>;
  setThumbnails(opts: { thumbnails: AnimeThumb[]; headers: Record<string, string> }): Promise<void>;
  close(): Promise<void>;
  addListener(event: 'progress', cb: (e: { position: number; duration: number; paused?: boolean }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'next', cb: (e: { auto: boolean }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'previous', cb: (e: { position?: number; duration?: number }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'variant', cb: (e: { id: string; position: number }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'subtitleTrack', cb: (e: { id: string | null }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'closed', cb: (e: { position: number; duration: number }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'error', cb: (e: { message: string; position?: number }) => void): Promise<PluginListenerHandle>;
  /** A pinch or the Picture menu changed Fill / Fit in the player. */
  addListener(event: 'fit', cb: (e: { fill: boolean }) => void): Promise<PluginListenerHandle>;
}

const AnimePlayer = registerPlugin<AnimePlayerPlugin>('AnimePlayer');

/** The native player is there (the app has the plugin) and the stream isn't a demo one. */
export function nativePlayerAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('AnimePlayer') && !animeDemo.peek();
}

// ---- episode state ----

export interface SubtitleTrack {
  id: string;
  label: string;
  sub: AnimeSubtitle;
}

export interface EpisodeState {
  episode: number;
  title: string;
  image?: string;
  variants: AnimeVariant[];
  /** One per audio (the Sub / Dub switch). */
  audios: AnimeVariant[];
  variant: AnimeVariant;
  stream: { url: string; type: 'hls' | 'mp4'; headers: Record<string, string> };
  tracks: SubtitleTrack[];
  track: string | null;
  cues: AnimeCue[];
  skips: AnimeSkip[];
  skipsFrom?: 'site' | 'aniskip';
  thumbnails: AnimeThumb[];
  next: { episode: number; title: string } | null;
  prev: { episode: number; title: string } | null;
  startAt: number;
  /** Known length (the episode list's), before the stream says. */
  duration: number;
  /** Played from Anime › Downloads: the quality it was saved in ("Saved · 1080p"), the only one offered. */
  saved?: string;
}

export interface PlayRequest {
  sourceId: string;
  key: string;
  episode: number;
  name: string;
  cover?: string | undefined;
  mal?: number | undefined;
  /** The episode list when the caller has it (saves a request). */
  episodes?: AnimeEpisodeWithState[];
}

const SAVE_EVERY_MS = 5000;

export class PlayerSession {
  readonly sourceId: string;
  readonly key: string;
  readonly name: string;
  readonly cover: string | undefined;
  readonly mal: number | undefined;
  private episodes: AnimeEpisodeWithState[] | null;
  settings: AnimeSettings | null = null;
  prefs: AnimeSeriesPrefs = {};
  state: EpisodeState | null = null;
  private lastSave = 0;
  /** Where the player last said it was in this episode (every progress event, saved or not). */
  lastPosition: number | null = null;
  private listeners = new Set<() => void>();
  private loadSeq = 0;

  constructor(r: PlayRequest) {
    this.sourceId = r.sourceId;
    this.key = r.key;
    this.name = r.name;
    this.cover = r.cover;
    this.mal = r.mal;
    this.episodes = r.episodes ?? null;
  }

  /** Re-render hook for the web player. */
  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(): void {
    for (const cb of this.listeners) cb();
  }

  private async list(): Promise<AnimeEpisodeWithState[]> {
    this.episodes ??= await animeCall<AnimeEpisodeWithState[]>('anime.episodes', { sourceId: this.sourceId, key: this.key });
    return this.episodes;
  }

  autoSkip(kind: AnimeSkip['kind']): boolean {
    if (this.prefs.autoSkip !== undefined) return this.prefs.autoSkip;
    return kind === 'outro' ? (this.settings?.autoSkipOutro ?? false) : (this.settings?.autoSkipIntro ?? false);
  }

  /** Loads an episode: streams, the variant to start on, subtitles, skips, next, where to resume. */
  async load(episode: number, opts: { startAt?: number; audio?: AnimeAudio } = {}): Promise<EpisodeState> {
    const seq = ++this.loadSeq;
    const [settings, prefs, progress, list] = await Promise.all([
      this.settings ? Promise.resolve(this.settings) : animeCall<AnimeSettings>('anime.settings.get'),
      animeCall<AnimeSeriesPrefs>('anime.prefs.get', { sourceId: this.sourceId, key: this.key }),
      animeCall<AnimeSeriesProgress>('anime.progress.get', { sourceId: this.sourceId, key: this.key }),
      this.list().catch(() => [] as AnimeEpisodeWithState[]),
    ]);
    this.settings = settings;
    this.prefs = prefs;
    const ep = list.find((e) => e.number === episode);
    // A copy saved in Anime › Downloads plays first (offline, with its own subtitle and skip times).
    const local = await savedEpisode(this.sourceId, this.key, episode);
    const sources =
      local ??
      (await animeCall<AnimeSources>('anime.streams', { sourceId: this.sourceId, key: this.key, episode, kept: true, ...(this.mal ? { mal: this.mal } : {}), ...(ep?.duration ? { length: ep.duration } : {}) }));
    // Providers whose playlists must be rewritten on the way need a later app (the relay for them isn't built):
    // used only when nothing else plays.
    const plain = sources.variants.filter((v) => playable(v) && !v.rewrite);
    const variants = plain.length ? plain : sources.variants.filter(playable);
    const audio = opts.audio ?? prefs.audio ?? settings.audio;
    const variant = pickVariant(variants, audio);
    const stream = variant ? firstStream(variant) : null;
    if (!variant || !stream) throw Object.assign(new Error('No playable stream for this episode'), { code: 'NOT_FOUND' });
    const tracks = trackList(variant);
    const wanted = variant.subs === 'soft' && settings.subtitles ? pickSubtitle(variant.subtitles, prefs.subLang ?? settings.subLang) : variant.subtitles.find((s) => s.forced) ?? null;
    const track = wanted ? (tracks.find((t) => t.sub === wanted)?.id ?? null) : null;
    const p = progress.episodes[String(episode)];
    const nextEp = nextEpisode(list, episode);
    const prevEp = [...list].reverse().find((e) => e.number < episode) ?? null;
    const state: EpisodeState = {
      episode,
      title: ep?.title ?? `Episode ${episode}`,
      ...(ep?.image ? { image: ep.image } : {}),
      variants,
      audios: audioChoices(variants),
      variant,
      stream,
      tracks,
      track,
      cues: [],
      skips: cleanSkips(sources.skips),
      ...(sources.skipsFrom ? { skipsFrom: sources.skipsFrom } : {}),
      thumbnails: [],
      next: nextEp ? { episode: nextEp.number, title: nextEp.title ?? `Episode ${nextEp.number}` } : null,
      prev: prevEp ? { episode: prevEp.number, title: prevEp.title ?? `Episode ${prevEp.number}` } : null,
      startAt: opts.startAt ?? resumeAt(p?.position, p?.duration || ep?.duration, p?.watched === true),
      duration: p?.duration || ep?.duration || 0,
      ...(local ? { saved: local.savedQuality } : {}),
    };
    if (track) state.cues = await this.cuesFor(tracks.find((t) => t.id === track)?.sub).catch(() => []);
    if (seq !== this.loadSeq) throw Object.assign(new Error('superseded'), { code: 'CANCELLED' });
    this.state = state;
    this.lastSave = 0;
    this.lastPosition = null;
    this.emit();
    void this.loadThumbnails(state);
    return state;
  }

  private async cuesFor(sub: AnimeSubtitle | undefined): Promise<AnimeCue[]> {
    if (!sub) return [];
    const saved = savedCuesFor(sub.url);
    if (saved) return saved;
    const r = await animeCall<{ cues: AnimeCue[] }>('anime.subtitle', { sourceId: this.sourceId, url: sub.url, headers: sub.headers ?? {} });
    return r.cues;
  }

  private async loadThumbnails(state: EpisodeState): Promise<void> {
    const url = state.variant.thumbnailsVtt;
    if (!url) return;
    try {
      const thumbs = await animeCall<AnimeThumb[]>('anime.thumbnails', { sourceId: this.sourceId, url, headers: state.stream.headers });
      if (this.state !== state) return;
      this.state = { ...state, thumbnails: thumbs };
      this.emit();
      if (native === this) void AnimePlayer.setThumbnails({ thumbnails: thumbs, headers: state.stream.headers }).catch(() => undefined);
    } catch {
      // no seek previews
    }
  }

  /** Subtitles on another track (null = off); remembers the language for the series. */
  async selectTrack(id: string | null): Promise<void> {
    const s = this.state;
    if (!s) return;
    const t = s.tracks.find((x) => x.id === id);
    const cues = t ? await this.cuesFor(t.sub).catch(() => []) : [];
    // A new state object: the screen re-renders on a changed reference.
    const next: EpisodeState = { ...(this.state ?? s), track: t ? t.id : null, cues };
    this.state = next;
    this.emit();
    if (t?.sub.lang && !t.sub.forced) void this.savePrefs({ subLang: t.sub.lang });
    if (native === this) void AnimePlayer.setSubtitles({ cues: next.cues, selected: next.track }).catch(() => undefined);
  }

  /** Sub ↔ dub (or another provider): reloads at the same moment and remembers the audio for the series. */
  async switchVariant(v: AnimeVariant, position: number): Promise<EpisodeState | null> {
    const s = this.state;
    if (!s || v === s.variant) return s;
    if (v.audio !== s.variant.audio) await this.savePrefs({ audio: v.audio });
    const stream = firstStream(v);
    if (!stream) return s;
    const tracks = trackList(v);
    const settings = this.settings;
    const wanted = v.subs === 'soft' && settings?.subtitles ? pickSubtitle(v.subtitles, this.prefs.subLang ?? settings.subLang) : v.subtitles.find((x) => x.forced) ?? null;
    const track = wanted ? (tracks.find((t) => t.sub === wanted)?.id ?? null) : null;
    const next: EpisodeState = { ...s, variant: v, stream, tracks, track, cues: track ? await this.cuesFor(tracks.find((t) => t.id === track)?.sub).catch(() => []) : [], startAt: position, thumbnails: [] };
    this.state = next;
    this.emit();
    void this.loadThumbnails(next);
    return next;
  }

  async savePrefs(p: AnimeSeriesPrefs): Promise<void> {
    this.prefs = { ...this.prefs, ...p };
    try {
      this.prefs = await animeCall<AnimeSeriesPrefs>('anime.prefs.set', { sourceId: this.sourceId, key: this.key, prefs: p });
    } catch {
      // kept for this session
    }
  }

  /** Progress from the player; saved every few seconds, and always when `force` (pause, close, episode end). */
  async progress(position: number, duration: number, force = false): Promise<void> {
    const s = this.state;
    if (!s || !(duration > 0)) return;
    if (Number.isFinite(position)) this.lastPosition = position;
    const now = Date.now();
    if (!force && now - this.lastSave < SAVE_EVERY_MS) return;
    this.lastSave = now;
    s.duration = duration;
    try {
      await animeCall('anime.progress.set', {
        sourceId: this.sourceId,
        key: this.key,
        episode: s.episode,
        position,
        duration,
        name: this.name,
        episodeTitle: s.title,
        ...(this.cover ? { cover: this.cover } : {}),
        ...(s.image && !s.image.startsWith('data:') ? { image: s.image } : {}),
        ...(outroStart(s.skips, duration) !== undefined ? { outroStart: outroStart(s.skips, duration) } : {}),
      });
      if (force || isWatched(position, duration, outroStart(s.skips, duration))) animeChanged();
      // The episode list's marks follow (the next load shows the bar).
      const e = this.episodes?.find((x) => x.number === s.episode);
      if (e) {
        e.watched = e.watched || isWatched(position, duration, outroStart(s.skips, duration));
        e.position = position;
        e.progress = e.watched ? 1 : position / duration;
      }
    } catch {
      // the next save tries again
    }
  }

  /** Native options for the current state. */
  nativeOptions(): NativeOpenOptions | null {
    const s = this.state;
    const st = this.settings;
    if (!s || !st) return null;
    return {
      seriesTitle: this.name,
      title: s.title,
      episode: s.episode,
      ...(this.cover && /^https:/.test(this.cover) ? { artwork: this.cover } : {}),
      variants: s.variants.flatMap((v, i) => {
        const f = firstStream(v);
        return f ? [{ id: String(i), label: `${variantLabel(v)} · ${v.provider}`, audio: v.audio, subs: v.subs, url: f.url, type: f.type, headers: f.headers }] : [];
      }),
      variantId: String(s.variants.indexOf(s.variant)),
      startAt: s.startAt,
      skips: s.skips,
      autoSkipIntro: this.autoSkip('intro'),
      autoSkipOutro: this.autoSkip('outro'),
      subtitles: { tracks: s.tracks.map((t) => ({ id: t.id, label: t.label })), selected: s.track, cues: s.cues, style: st.style },
      thumbnails: s.thumbnails,
      thumbnailHeaders: s.stream.headers,
      next: s.next,
      autoNext: st.autoNext,
      countdown: st.countdown,
      maxHeight: qualityCapFor(st, onCellular),
      ...(s.saved ? { savedQuality: s.saved } : {}),
      fill: videoFit() === 'fill',
      seekStep: st.seekStep || 10,
      autoPip: st.autoPip !== false,
    };
  }
}

function trackList(v: AnimeVariant): SubtitleTrack[] {
  return v.subtitles.map((sub, i) => ({ id: String(i), label: sub.label, sub }));
}

// ---- opening ----

const sessions = new Map<string, PlayerSession>();
let native: PlayerSession | null = null;
let nativeHandles: PluginListenerHandle[] = [];

export function sessionFor(r: PlayRequest): PlayerSession {
  const id = `${r.sourceId}\u0001${r.key}`;
  let s = sessions.get(id);
  if (!s) {
    s = new PlayerSession(r);
    sessions.set(id, s);
    if (sessions.size > 6) sessions.delete(sessions.keys().next().value as string);
  }
  return s;
}

/** Play an episode: the native player where the app has it, the page's player otherwise. */
export async function playEpisode(r: PlayRequest): Promise<void> {
  const session = sessionFor(r);
  if (!nativePlayerAvailable()) {
    pushV2({ name: 'anime', to: { screen: 'player', sourceId: r.sourceId, key: r.key, episode: r.episode } });
    return;
  }
  try {
    await session.load(r.episode);
    await openNative(session);
  } catch (err) {
    if ((err as { code?: string }).code === 'CANCELLED') return;
    errorToast(animeUiError(err).message);
  }
}

// ---- the network (Settings › Anime › On Wi-Fi / On Cellular) ----

/**
 * true: online through cellular only; false: Wi-Fi or a wire; null: not known (an older app, or the network not
 * reported yet: the lower cap then). WKWebView has no navigator.connection, so the app tells (GalleryPower.swift).
 */
let onCellular: boolean | null = null;
let networkWatched = false;
const networkWaiters = new Set<() => void>();

function takeNetwork(e: Partial<GalleryPowerState> | null | undefined): void {
  if (e?.networkKnown !== true || typeof e.cellular !== 'boolean') return;
  onCellular = e.cellular;
  for (const w of [...networkWaiters]) w();
}

/** Asks the app where the phone is online (then follows its pushes); waits at most about half a second. */
export async function readNetwork(waitMs = 400): Promise<boolean | null> {
  if (!Capacitor.isPluginAvailable('TachiNative')) return onCellular;
  if (!networkWatched) {
    networkWatched = true;
    void TachiNative.addListener('galleryPowerState', takeNetwork).catch(() => undefined);
  }
  const timeout = <T>(v: T): Promise<T> => new Promise((r) => setTimeout(() => r(v), waitMs));
  const state = await Promise.race([TachiNative.powerState().catch(() => null), timeout(null)]);
  takeNetwork(state);
  // Its first report is on the way (the monitor answers within moments of starting): wait for that push.
  if (state && state.networkKnown === false) {
    let done: (() => void) | undefined;
    await Promise.race([new Promise<void>((r) => networkWaiters.add((done = r))), timeout(undefined)]);
    if (done) networkWaiters.delete(done);
  }
  return onCellular;
}

async function openNative(session: PlayerSession): Promise<void> {
  await readNetwork();
  const opts = session.nativeOptions();
  if (!opts) return;
  await closeNativeListeners();
  native = session;
  setAnimePlaying('native', true);
  const h = (p: Promise<PluginListenerHandle>): void => void p.then((x) => nativeHandles.push(x));
  h(AnimePlayer.addListener('progress', (e) => void session.progress(e.position, e.duration, e.paused === true)));
  h(
    AnimePlayer.addListener('next', () => {
      const n = session.state?.next;
      if (n) void nativeGo(session, n.episode, 'forward');
    }),
  );
  h(
    AnimePlayer.addListener('previous', (e) => {
      const p = session.state?.prev;
      if (p) void nativeGo(session, p.episode, 'back', e);
    }),
  );
  h(
    AnimePlayer.addListener('variant', (e) => {
      const v = session.state?.variants[Number(e.id)];
      if (!v) return;
      void session.switchVariant(v, e.position).then(() => {
        const o = session.nativeOptions();
        if (o) void AnimePlayer.load(o).catch(() => undefined);
      });
    }),
  );
  h(AnimePlayer.addListener('subtitleTrack', (e) => void session.selectTrack(e.id)));
  h(
    AnimePlayer.addListener('closed', (e) => {
      // Saved, then delete after watched may take the episode just finished (nothing plays any more).
      void session
        .progress(e.position, e.duration, true)
        .then(() => closeNativeListeners())
        .then(() => sweepWatchedDownloads());
    }),
  );
  h(AnimePlayer.addListener('error', (e) => showToast(e.message || 'The episode stopped playing', { tone: 'error' })));
  h(AnimePlayer.addListener('fit', (e) => adoptNativeFit(e.fill)));
  await AnimePlayer.open(opts);
}

/**
 * Move the open native player to another episode. Going forward (Next, auto-next) marks the one left as watched;
 * going back (Previous) saves where it really was, so a half-watched episode isn't marked watched.
 */
export async function nativeGo(session: PlayerSession, episode: number, direction: 'forward' | 'back', at?: { position?: number; duration?: number }): Promise<void> {
  const s = session.state;
  if (s && direction === 'forward') await session.progress(s.duration, s.duration, true);
  else if (s) {
    const position = typeof at?.position === 'number' && Number.isFinite(at.position) ? at.position : session.lastPosition;
    const duration = typeof at?.duration === 'number' && at.duration > 0 ? at.duration : s.duration;
    if (position !== null) await session.progress(position, duration, true);
  }
  try {
    await session.load(episode, { startAt: 0 });
    const o = session.nativeOptions();
    if (o) await AnimePlayer.load(o);
  } catch (err) {
    if ((err as { code?: string }).code !== 'CANCELLED') showToast(animeUiError(err).message, { tone: 'error' });
  }
}

async function closeNativeListeners(): Promise<void> {
  const list = nativeHandles;
  nativeHandles = [];
  native = null;
  setAnimePlaying('native', false);
  await Promise.all(list.map((x) => x.remove().catch(() => undefined)));
}
