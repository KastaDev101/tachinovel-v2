/**
 * Anime downloads: the queue and the saved episodes (Anime › Downloads). The core keeps the state; the page runs the
 * native downloader one episode at a time (src/ui/anime/downloads.ts → AnimeDownloads plugin, which saves into app
 * storage excluded from backup) and reports progress and the result here.
 *
 *   add      queue episodes in the show's audio (sub/dub) at the download quality setting
 *   start    the next queued episode: its stream picked like the player does, the subtitle fetched and converted
 *            now (kept as cues in anime/downloads/<id>.json) and the skip times kept, so it plays fully offline
 *   finish   saved (file + bytes) or failed (only while running): a network-type failure goes back in the queue (at
 *            most 3 tries); a full iPhone (NO_SPACE) waits for space without using up a try
 *   prune    the native side deletes saved episodes this list doesn't know (src/ui/anime/downloads.ts at start)
 *   pause / resume / remove
 *
 * Files (device only, like the downloads themselves): local anime/downloads.json + anime/downloads/<id>.json.
 */
import type { FileStore, LogLevel } from '@v1/shared/contracts/platform.ts';
import { NO_SPACE, NO_SPACE_MESSAGE, NO_SPACE_WAIT_MS } from '../download-codes.ts';
import { cleanSkips, firstStream, pickSubtitle, pickVariant, playable, qualityCap } from './playback.ts';
import type {
  AnimeAudio,
  AnimeCue,
  AnimeDownload,
  AnimeDownloadPlan,
  AnimeDownloadsState,
  AnimeQuality,
  AnimeSeriesPrefs,
  AnimeSettings,
  AnimeSources,
} from './contract.ts';

export interface AnimeDownloadsDeps {
  local: FileStore;
  now(): number;
  log(level: LogLevel, message: string): void;
  settings(): Promise<AnimeSettings>;
  prefsGet(sourceId: string, key: string): Promise<AnimeSeriesPrefs>;
  streams(args: { sourceId: string; key: string; episode: number; mal?: number; length?: number }): Promise<AnimeSources>;
  subtitle(sourceId: string, url: string, headers: Record<string, string>): Promise<{ cues: AnimeCue[] }>;
}

const FILE = 'anime/downloads.json';
const DIR = 'anime/downloads';
export const MAX_TRIES = 3;
const MAX_ITEMS = 3000;
const SAVE_PROGRESS_MS = 4000;
/** Failures worth another try later (the connection, the site busy, the app closed mid-transfer). */
const RETRYABLE = new Set(['NETWORK', 'TIMEOUT', 'CLOUDFLARE', 'INTERRUPTED', 'TOO_MANY_REQUESTS']);

interface DownloadsFile {
  schemaVersion: 1;
  items: AnimeDownload[];
}

class DownloadsError extends Error {
  readonly code: string;
  constructor(message: string, code = 'INVALID_ARGS') {
    super(message);
    this.code = code;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);
/** A folder-safe id (the native downloader names the folder after it). */
export const isDownloadId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(v);

export class AnimeDownloads {
  private readonly d: AnimeDownloadsDeps;
  private data: DownloadsFile | null = null;
  private loading: Promise<DownloadsFile> | null = null;
  private writing: Promise<void> | null = null;
  private dirty = false;
  private lastProgressSave = 0;
  private seq = 0;

  constructor(d: AnimeDownloadsDeps) {
    this.d = d;
  }

  private load(): Promise<DownloadsFile> {
    if (this.data) return Promise.resolve(this.data);
    this.loading ??= (async () => {
      let v: DownloadsFile = { schemaVersion: 1, items: [] };
      const text = await this.d.local.readText(FILE).catch(() => null);
      if (text) {
        try {
          const parsed = JSON.parse(text) as Partial<DownloadsFile>;
          if (parsed && parsed.schemaVersion === 1 && Array.isArray(parsed.items)) v = { schemaVersion: 1, items: parsed.items.filter((x) => isObj(x) && isDownloadId(x.id)) };
        } catch {
          await this.d.local.writeText(`${FILE}.damaged`, text).catch(() => undefined);
        }
      }
      this.data = v;
      return v;
    })();
    return this.loading;
  }

  /** Coalesced: the newest state wins, one write at a time. */
  private save(): Promise<void> {
    this.dirty = true;
    if (this.writing) return this.writing;
    this.writing = (async () => {
      while (this.dirty) {
        this.dirty = false;
        this.d.local.mkdirp('anime');
        await this.d.local.writeText(FILE, JSON.stringify(this.data));
      }
    })().finally(() => {
      this.writing = null;
    });
    return this.writing;
  }

  private newId(): string {
    this.seq = (this.seq + 1) % 1296;
    return `a${this.d.now().toString(36)}${this.seq.toString(36).padStart(2, '0')}${Math.floor(Math.random() * 1296).toString(36)}`;
  }

  async list(): Promise<AnimeDownloadsState> {
    const f = await this.load();
    const settings = await this.d.settings();
    const items = [...f.items].sort((a, b) => b.addedAt - a.addedAt);
    return { items, bytes: items.reduce((n, x) => n + (finite(x.bytes) ?? 0), 0), wifiOnly: settings.downloadWifiOnly };
  }

  async add(args: unknown): Promise<{ added: number; items: AnimeDownload[] }> {
    const a = isObj(args) ? args : {};
    const sourceId = typeof a.sourceId === 'string' && a.sourceId ? a.sourceId : null;
    const key = typeof a.key === 'string' && a.key ? a.key : null;
    if (!sourceId || !key) throw new DownloadsError('sourceId and key are required');
    const eps = Array.isArray(a.episodes) ? a.episodes.filter(isObj).filter((e) => finite(e.number) !== undefined) : [];
    if (!eps.length) throw new DownloadsError('episodes are required');
    const [f, settings, prefs] = await Promise.all([this.load(), this.d.settings(), this.d.prefsGet(sourceId, key).catch((): AnimeSeriesPrefs => ({}))]);
    const audio: AnimeAudio = a.audio === 'sub' || a.audio === 'dub' ? a.audio : (prefs.audio ?? settings.audio);
    // The quality picked in the Download Episodes sheet, else Settings › Anime › Downloads › Quality.
    const quality: AnimeQuality = a.quality === 'auto' || a.quality === '1080' || a.quality === '720' || a.quality === '480' ? a.quality : settings.downloadQuality;
    const name = typeof a.name === 'string' ? a.name.slice(0, 300) : '';
    const added: AnimeDownload[] = [];
    const now = this.d.now();
    for (const e of eps.slice(0, 500)) {
      const number = e.number as number;
      const old = f.items.find((x) => x.sourceId === sourceId && x.key === key && x.episode === number);
      if (old) {
        // A failed one asked for again starts over; queued, running, paused and saved ones stay as they are.
        if (old.status === 'failed') {
          Object.assign(old, { status: 'queued', tries: 0, progress: 0, audio, quality });
          delete old.error;
          delete old.retryAt;
          added.push(old);
        }
        continue;
      }
      if (f.items.length >= MAX_ITEMS) throw new DownloadsError('Too many downloads: delete some first', 'STORAGE');
      const item: AnimeDownload = {
        id: this.newId(),
        sourceId,
        key,
        name,
        episode: number,
        audio,
        quality,
        status: 'queued',
        progress: 0,
        bytes: 0,
        addedAt: now + added.length, // keeps the order they were asked in
        tries: 0,
        ...(typeof a.cover === 'string' && a.cover.length < 4096 ? { cover: a.cover } : {}),
        ...(finite(a.mal) ? { mal: a.mal as number } : {}),
        ...(typeof e.title === 'string' ? { episodeTitle: e.title.slice(0, 300) } : {}),
        ...(typeof e.image === 'string' && e.image.length < 4096 && !e.image.startsWith('data:') ? { image: e.image } : {}),
        ...(finite(e.duration) ? { duration: e.duration as number } : {}),
      };
      f.items.push(item);
      added.push(item);
    }
    if (added.length) await this.save();
    return { added: added.length, items: added };
  }

  /** The next queued episode (oldest first, not waiting out a retry pause), or `id`. */
  async start(id?: unknown): Promise<{ item: AnimeDownload; plan: AnimeDownloadPlan } | null> {
    const f = await this.load();
    const now = this.d.now();
    const item =
      id !== undefined && id !== null
        ? f.items.find((x) => x.id === id && x.status !== 'done')
        : [...f.items].filter((x) => x.status === 'queued' && (x.retryAt ?? 0) <= now).sort((a, b) => a.addedAt - b.addedAt)[0];
    if (!item) return null;
    item.status = 'running';
    item.progress = 0;
    delete item.error;
    await this.save();
    try {
      const plan = await this.prepare(item);
      // Removed or paused while the stream was looked up.
      if (!f.items.includes(item) || item.status !== 'running') return null;
      await this.save();
      return { item, plan };
    } catch (err) {
      if (f.items.includes(item) && item.status === 'running') {
        const code = (err as { code?: unknown }).code;
        this.failed(item, err instanceof Error ? err.message : String(err), typeof code === 'string' ? code : 'PLUGIN');
        await this.save();
      }
      throw err;
    }
  }

  private async prepare(item: AnimeDownload): Promise<AnimeDownloadPlan> {
    const [settings, prefs] = await Promise.all([this.d.settings(), this.d.prefsGet(item.sourceId, item.key).catch((): AnimeSeriesPrefs => ({}))]);
    const sources = await this.d.streams({
      sourceId: item.sourceId,
      key: item.key,
      episode: item.episode,
      ...(item.mal ? { mal: item.mal } : {}),
      ...(item.duration ? { length: item.duration } : {}),
    });
    // The player's rule: providers whose playlists must be rewritten on the way only when nothing else plays.
    const plain = sources.variants.filter((v) => playable(v) && !v.rewrite);
    const variant = pickVariant(plain.length ? plain : sources.variants.filter(playable), item.audio);
    const stream = variant ? firstStream(variant) : null;
    if (!variant || !stream || !/^https:\/\//i.test(stream.url)) throw new DownloadsError('No stream to save for this episode', 'NOT_FOUND');
    if (variant.rewrite) throw new DownloadsError('This episode’s stream can’t be saved yet', 'UNSUPPORTED');
    if (stream.type !== 'hls') throw new DownloadsError('This episode’s stream can’t be saved yet', 'UNSUPPORTED');
    item.audio = variant.audio;
    item.subs = variant.subs;
    item.skips = cleanSkips(sources.skips);
    if (sources.skipsFrom) item.skipsFrom = sources.skipsFrom;
    else delete item.skipsFrom;
    // The subtitle now (soft subs in the wanted language, else the signs-only track of a dub), converted to cues.
    const sub = variant.subs === 'soft' && settings.subtitles ? pickSubtitle(variant.subtitles, prefs.subLang ?? settings.subLang) : (variant.subtitles.find((s) => s.forced) ?? null);
    delete item.sub;
    if (sub) {
      try {
        const { cues } = await this.d.subtitle(item.sourceId, sub.url, sub.headers ?? {});
        this.d.local.mkdirp(DIR);
        await this.d.local.writeText(`${DIR}/${item.id}.json`, JSON.stringify({ schemaVersion: 1, cues }));
        item.sub = { label: sub.label, ...(sub.lang ? { lang: sub.lang } : {}), ...(sub.forced ? { forced: true } : {}) };
      } catch (err) {
        this.d.log('warn', `anime download ${item.id}: subtitle not saved (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    return {
      id: item.id,
      url: stream.url,
      headers: stream.headers,
      audio: variant.audio,
      maxHeight: qualityCap(item.quality),
      title: `${item.name || 'Episode'} · E${item.episode}`.slice(0, 200),
    };
  }

  private failed(item: AnimeDownload, message: string, code: string): void {
    if (code === NO_SPACE) {
      // A full iPhone: wait for space and try again later; it doesn't use up a try.
      item.status = 'queued';
      item.error = NO_SPACE_MESSAGE;
      item.progress = 0;
      item.retryAt = this.d.now() + NO_SPACE_WAIT_MS;
      return;
    }
    item.tries = (item.tries ?? 0) + 1;
    item.error = message.slice(0, 300);
    item.progress = 0;
    if (RETRYABLE.has(code) && item.tries < MAX_TRIES) {
      item.status = 'queued';
      item.retryAt = this.d.now() + 30_000 * item.tries;
    } else {
      item.status = 'failed';
      delete item.retryAt;
    }
  }

  async progress(id: unknown, progress: unknown, bytes?: unknown): Promise<{ quiet: true }> {
    const f = await this.load();
    const item = f.items.find((x) => x.id === id);
    const p = finite(progress);
    if (item && item.status === 'running' && p !== undefined) {
      item.progress = Math.min(1, p);
      const b = finite(bytes);
      if (b !== undefined) item.bytes = b;
      if (this.d.now() - this.lastProgressSave >= SAVE_PROGRESS_MS) {
        this.lastProgressSave = this.d.now();
        await this.save();
      }
    }
    return { quiet: true };
  }

  async finish(args: unknown): Promise<AnimeDownload | null> {
    const a = isObj(args) ? args : {};
    const f = await this.load();
    const item = f.items.find((x) => x.id === a.id);
    if (!item) return null;
    if (a.ok === true) {
      if (typeof a.file !== 'string' || !/^file:\/\//i.test(a.file)) throw new DownloadsError('file is required');
      item.status = 'done';
      item.progress = 1;
      item.file = a.file;
      item.bytes = finite(a.bytes) ?? item.bytes;
      item.doneAt = this.d.now();
      delete item.error;
      delete item.retryAt;
    } else if (item.status === 'running') {
      // Only a running download can fail: a late report (a replaced or earlier transfer of the same episode) never
      // turns a saved, queued or paused one back into failed or queued.
      this.failed(item, typeof a.error === 'string' && a.error ? a.error : 'The download stopped', typeof a.code === 'string' ? a.code : 'UNKNOWN');
    }
    await this.save();
    return item;
  }

  async pause(list: unknown): Promise<{ changed: number }> {
    const f = await this.load();
    let changed = 0;
    for (const item of f.items) {
      if (!ids(list).includes(item.id) || (item.status !== 'queued' && item.status !== 'running')) continue;
      item.status = 'paused';
      changed++;
    }
    if (changed) await this.save();
    return { changed };
  }

  async resume(list: unknown, running?: unknown): Promise<{ changed: number }> {
    const f = await this.load();
    const carriedOn = ids(running);
    let changed = 0;
    for (const item of f.items) {
      if (!ids(list).includes(item.id) || (item.status !== 'paused' && item.status !== 'failed')) continue;
      if (item.status === 'failed') {
        item.tries = 0;
        item.progress = 0;
      }
      item.status = carriedOn.includes(item.id) ? 'running' : 'queued';
      delete item.error;
      delete item.retryAt;
      changed++;
    }
    if (changed) await this.save();
    return { changed };
  }

  async remove(list: unknown): Promise<{ removed: string[] }> {
    const f = await this.load();
    const gone = f.items.filter((x) => ids(list).includes(x.id));
    if (!gone.length) return { removed: [] };
    f.items = f.items.filter((x) => !gone.includes(x));
    await this.save();
    for (const x of gone) {
      try {
        if (this.d.local.exists(`${DIR}/${x.id}.json`)) this.d.local.remove(`${DIR}/${x.id}.json`);
      } catch {
        // a left-over subtitle file is harmless
      }
    }
    return { removed: gone.map((x) => x.id) };
  }

  /** A saved episode to play offline: the file, its subtitle cues, skip times. null when it isn't saved. */
  async local(sourceId: unknown, key: unknown, episode: unknown): Promise<{ item: AnimeDownload; cues: AnimeCue[] } | null> {
    const f = await this.load();
    const item = f.items.find((x) => x.sourceId === sourceId && x.key === key && x.episode === episode && x.status === 'done' && !!x.file);
    if (!item) return null;
    let cues: AnimeCue[] = [];
    if (item.sub) {
      const text = await this.d.local.readText(`${DIR}/${item.id}.json`).catch(() => null);
      try {
        const parsed = text ? (JSON.parse(text) as { cues?: unknown }) : null;
        if (parsed && Array.isArray(parsed.cues)) cues = parsed.cues as AnimeCue[];
      } catch {
        // played without subtitles
      }
    }
    return { item, cues };
  }
}
