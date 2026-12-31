/**
 * The three page-era download queues (ERO posts, Manhwa chapters, Anime episodes), run in the core: the core is the
 * JavaScriptCore context native keeps alive with the screen off (DownloadKeepAlive.swift), the web page is frozen
 * there. Each queue's runner (media/download-runner.ts, manga/runner.ts, anime/runner.ts) drives the native
 * downloaders through `__native.transfers` / `__native.animeTransfers` (NativeHostAPI+Transfers.swift) on native
 * timers. The page only shows the queues and sends actions (src/ui/media/download-queue.ts, src/ui/manga/downloads.ts,
 * src/ui/anime/downloads.ts); `downloads.runner` tells it which queues run here.
 *
 * App builds without those members (older binaries running a newer web bundle) keep the page runners: nothing here
 * starts then.
 *
 * Events to the page (only while the app is on screen: a frozen page would pile them up; one catch-up on return):
 *   media.dlq.state     the ERO queue (DlState), at most ~4 a second
 *   media.dlq.done      {id, ok, result | error}: a post added through media.dlq.add settled
 *   media.dlq.finished  {id, result}: a post landed in Downloads
 *   media.dlq.measured  {id}: its videos were measured
 *   media.dlq.outbox    Download Problems records / queue log lines to collect (media.dlq.drain)
 *   media.fps60         Fps60Status: the 60 fps copies' line changed (media/fps60.ts), at most ~5 a second
 *   manga.dl            {changed, saved, progress: {id: 0-1}, blocked}
 *   anime.dl            {changed, progress: {id: 0-1}, notices: AnimeNotice[]}
 */
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type { NativeHost } from '../native-api.ts';
import type { MediaPost, MediaPostDetail } from '../media/contract.ts';
import type { DlItem, DlResult, DlState } from '../media/download-queue.ts';
import { createGalleryRunner, problemDetailOf, type GalleryRunner, type ProblemNote, type QueueLogKind } from '../media/download-runner.ts';
import { createMangaRunner, type MangaRunner } from '../manga/runner.ts';
import { createAnimeRunner, type AnimeNotice, type AnimeRunner } from '../anime/runner.ts';
import { createFps60Queue, FPS60_FILE, NEEDS_BUILD, type Fps60Folder, type Fps60Queue, type Fps60Status } from '../media/fps60.ts';
import { ACTIVE_METHODS, AUTO_TIMING, CHECKS_FILE, createFps60Auto, type Fps60Auto } from '../media/fps60-auto.ts';
import type { CoreAnimeTransfers, CoreTransfers, PowerState } from './transfers.ts';
import type { DownloadActivity } from '../download-activity.ts';
import type { ForegroundGuard } from './foreground.ts';
import type { Timers } from './timers.ts';

type Handler = (args: never) => Promise<unknown>;

/** The ERO queue's file (device only): the line, Wi-Fi only, and what the page hasn't collected yet. */
export const GALLERY_QUEUE_FILE = 'media/download-queue.json';
const OUTBOX_MAX = 200;

export interface QueueLogLine {
  t: number;
  kind: QueueLogKind;
  id: string;
  why: string;
}
interface GalleryQueueFile {
  schemaVersion: 1;
  items: DlItem[];
  paused: boolean;
  wifiOnly: boolean;
  /** The page's old queue (localStorage) was taken in. */
  imported?: boolean;
  problems: ProblemNote[];
  log: QueueLogLine[];
  measured: string[];
}

export interface CoreRunnersDeps {
  host: Pick<NativeHost, 'emit'>;
  timers: Timers;
  transfers: CoreTransfers | null;
  animeNative: CoreAnimeTransfers | null;
  /** The core's handler table: the runners call the engines through it; actions are wrapped to move the queues. */
  table: Record<string, Handler | undefined>;
  activity: DownloadActivity;
  foreground: ForegroundGuard;
  local: FileStore;
  /** The downloads folder for the 60 fps re-download swap (null: no swap, the 60 fps copies are made on the phone). */
  folder?: Fps60Folder | null;
  /** The page's read-ahead allowance (net.policy: 'full' = Wi-Fi, no Low Data / Low Power Mode); the automatic 60 fps recheck needs 'full'. */
  netLevel?: () => 'none' | 'light' | 'full';
  log(level: 'info' | 'warn', message: string): void;
  now(): number;
  /** The manga engine is loaded or has a queue file (else it isn't loaded just to look). */
  mangaInUse(): boolean;
  animeInUse(): boolean;
  wakeManga(): Promise<number>;
  wakeAnime(): Promise<number>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const codeOf = (err: unknown): string => {
  const c = (err as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : 'FAILED';
};
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function cleanItems(v: unknown): DlItem[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is DlItem => isObj(x) && typeof x.id === 'string' && typeof x.sourceId === 'string' && isObj(x.post) && typeof x.post.id === 'string').map((x) => ({ ...x, tries: typeof x.tries === 'number' ? x.tries : 0, added: typeof x.added === 'number' ? x.added : 0 }));
}

export function createCoreRunners(d: CoreRunnersDeps) {
  const orig: Record<string, Handler | undefined> = { ...d.table };
  const call = async <T>(method: string, args?: unknown): Promise<T> => {
    const h = orig[method];
    if (!h) throw Object.assign(new Error(`Unknown method ${method}`), { code: 'UNKNOWN_METHOD' });
    return (await h(args as never)) as T;
  };
  const front = (): boolean => d.transfers?.inForeground() ?? true;
  const emit = (event: string, payload: unknown): void => {
    if (!front()) return;
    try {
      d.host.emit(event, JSON.stringify(payload ?? null));
    } catch (err) {
      d.log('warn', `downloads: event ${event} not sent (${messageOf(err)})`);
    }
  };
  const power: PowerState = {};
  const moved = (): void => d.activity.moved();
  // The ERO keep-alive is on while its download queue OR a 60 fps job has work (one native flag for both).
  const galleryWork = { downloads: false, fps60: false };
  const galleryBusy = (part: keyof typeof galleryWork, on: boolean): void => {
    galleryWork[part] = on;
    d.activity.set('gallery', galleryWork.downloads || galleryWork.fps60);
  };

  // ---- ERO (gallery) ----

  let file: GalleryQueueFile = { schemaVersion: 1, items: [], paused: false, wifiOnly: true, problems: [], log: [], measured: [] };
  let writing = false;
  let writeAgain = false;
  let writeTimer: unknown = null;
  const writeNow = async (): Promise<void> => {
    if (writing) {
      writeAgain = true;
      return;
    }
    writing = true;
    try {
      do {
        writeAgain = false;
        d.local.mkdirp('media');
        await d.local.writeText(GALLERY_QUEUE_FILE, JSON.stringify(file));
      } while (writeAgain);
    } catch (err) {
      d.log('warn', `Spicy downloads: the queue wasn't saved (${messageOf(err)})`);
    } finally {
      writing = false;
    }
  };
  const writeSoon = (): void => {
    if (writeTimer !== null) return;
    writeTimer = d.timers.set(250, () => {
      writeTimer = null;
      void writeNow();
    });
  };
  let outboxTimer: unknown = null;
  const outboxChanged = (): void => {
    writeSoon();
    if (outboxTimer !== null) return;
    outboxTimer = d.timers.set(300, () => {
      outboxTimer = null;
      emit('media.dlq.outbox', { problems: file.problems.length, log: file.log.length, measured: file.measured.length });
    });
  };
  let stateTimer: unknown = null;
  let gallery: GalleryRunner | null = null;
  const stateSoon = (): void => {
    if (stateTimer !== null) return;
    stateTimer = d.timers.set(250, () => {
      stateTimer = null;
      if (gallery) emit('media.dlq.state', gallery.queue.state());
    });
  };

  const startGallery = async (): Promise<GalleryRunner | null> => {
    const t = d.transfers;
    if (!t) return null;
    if (gallery) return gallery;
    const text = await d.local.readText(GALLERY_QUEUE_FILE).catch(() => null);
    if (text) {
      try {
        const o = JSON.parse(text) as Partial<GalleryQueueFile> | null;
        if (isObj(o)) {
          file = {
            schemaVersion: 1,
            items: cleanItems(o.items),
            paused: o.paused === true,
            wifiOnly: o.wifiOnly !== false,
            ...(o.imported ? { imported: true } : {}),
            problems: Array.isArray(o.problems) ? o.problems.slice(-OUTBOX_MAX) : [],
            log: Array.isArray(o.log) ? o.log.slice(-OUTBOX_MAX) : [],
            measured: Array.isArray(o.measured) ? o.measured.filter((x): x is string => typeof x === 'string').slice(-OUTBOX_MAX) : [],
          };
        }
      } catch {
        d.log('warn', 'Spicy downloads: the queue file was unreadable; starting an empty line');
      }
    }
    if (gallery) return gallery;
    const r = createGalleryRunner({
      // A video measured after its download (media.downloadUpdate with its fps): Save Videos at 60 fps looks at it.
      call: async (m, a) => {
        const out = await call<never>(m, a);
        if (m === 'media.downloadUpdate') fps60Measured(a);
        return out;
      },
      transfers: t,
      store: {
        load: () => ({ items: file.items, paused: file.paused }),
        save: (p) => {
          file.items = p.items;
          file.paused = p.paused;
          writeSoon();
        },
      },
      wifiOnly: () => file.wifiOnly,
      timers: d.timers,
      now: () => d.now(),
      log: (kind, id, why) => {
        file.log = [...file.log, { t: d.now(), kind, id: id.slice(0, 120), why: why.slice(0, 300) }].slice(-OUTBOX_MAX);
        outboxChanged();
      },
      problem: (p) => {
        file.problems = [...file.problems, p].slice(-OUTBOX_MAX);
        outboxChanged();
      },
      busy: (on) => galleryBusy('downloads', on),
      moved,
      finished: (id, result) => {
        emit('media.dlq.finished', { id, result });
        fps60?.poke();
      },
      measured: (id) => {
        file.measured = [...file.measured.filter((x) => x !== id), id].slice(-OUTBOX_MAX);
        outboxChanged();
        emit('media.dlq.measured', { id });
      },
      foreground: d.foreground,
      // The core's timers run with the screen off: the watchdog judges there too, with the background limit (5 min).
      hidden: () => !t.inForeground(),
      timersRunHidden: true,
    });
    gallery = r;
    r.queue.watchers.add(stateSoon);
    r.power(power);
    r.start();
    return r;
  };

  /** How each post added through media.dlq.add ended (the last 300): a page that slept through the event asks. */
  type Failed = { message: string; code: string; detail?: Record<string, string> };
  const settled = new Map<string, { ok: true; result: DlResult } | { ok: false; error: Failed }>();
  const settle = (id: string, outcome: { ok: true; result: DlResult } | { ok: false; error: Failed }): void => {
    settled.delete(id);
    settled.set(id, outcome);
    if (settled.size > 300) settled.delete(settled.keys().next().value as string);
    emit('media.dlq.done', { id, ...outcome });
  };
  const settleLater = (id: string, done: Promise<DlResult>): void => {
    done.then(
      (result) => settle(id, { ok: true, result }),
      (err: unknown) => {
        const detail = problemDetailOf(err);
        settle(id, { ok: false, error: { message: messageOf(err), code: codeOf(err), ...(Object.keys(detail).length ? { detail } : {}) } });
      },
    );
  };

  const galleryMethods: Record<string, Handler> = {
    'media.dlq.state': async () => (await startGallery())?.queue.state() ?? null,
    'media.dlq.add': async (args: never) => {
      const g = await startGallery();
      if (!g) throw Object.assign(new Error('Downloads run in the page in this app build'), { code: 'UNSUPPORTED' });
      const a = args as { posts?: unknown };
      const posts = Array.isArray(a?.posts) ? a.posts : [];
      const out: ('added' | 'queued' | 'invalid')[] = [];
      for (const p of posts) {
        if (!isObj(p) || typeof p.id !== 'string' || typeof p.sourceId !== 'string' || !isObj(p.post) || typeof p.post.id !== 'string') {
          out.push('invalid');
          continue;
        }
        const r = g.add({
          id: p.id,
          sourceId: p.sourceId,
          post: p.post as unknown as MediaPost,
          ...(isObj(p.detail) ? { detail: p.detail as unknown as MediaPostDetail } : {}),
          ...(p.front === true ? { front: true } : {}),
        });
        settleLater(p.id, r.done);
        out.push(r.status);
      }
      return { statuses: out, state: g.queue.state() };
    },
    'media.dlq.remove': async (args: never) => {
      const id = (args as { id?: unknown } | null)?.id;
      if (typeof id === 'string') (await startGallery())?.queue.remove(id);
    },
    'media.dlq.toFront': async (args: never) => {
      const id = (args as { id?: unknown } | null)?.id;
      if (typeof id === 'string') (await startGallery())?.queue.toFront(id);
    },
    'media.dlq.pause': async () => void (await startGallery())?.queue.pause(),
    'media.dlq.resume': async () => void (await startGallery())?.queue.resume(),
    'media.dlq.stopAll': async () => void (await startGallery())?.queue.stopAll(),
    'media.dlq.wifi': async (args: never) => {
      const on = (args as { on?: unknown } | null)?.on;
      const g = await startGallery();
      if (typeof on === 'boolean' && on !== file.wifiOnly) {
        file.wifiOnly = on;
        writeSoon();
        g?.queue.poke();
      }
      return file.wifiOnly;
    },
    /** The page's old queue (localStorage, builds before the core ran it): taken in once, in front of the core's. */
    'media.dlq.import': async (args: never) => {
      const g = await startGallery();
      if (!g) return { imported: 0 };
      const a = (args ?? {}) as { items?: unknown; paused?: unknown };
      if (file.imported) return { imported: 0 };
      file.imported = true;
      const items = cleanItems(a.items);
      let n = 0;
      for (const x of items) {
        if (g.queue.has(x.id)) continue;
        g.add({ id: x.id, sourceId: x.sourceId, post: x.post });
        n++;
      }
      if (a.paused === true) g.queue.pause();
      writeSoon();
      if (n) d.log('info', `Spicy downloads: took in ${n} queued post${n === 1 ? '' : 's'} from the page's old queue`);
      return { imported: n };
    },
    /** Download Problems records, queue log lines and measured posts the page hasn't collected: handed over once. */
    'media.dlq.drain': async () => {
      await startGallery();
      const out = { problems: file.problems, log: file.log, measured: file.measured };
      if (out.problems.length || out.log.length || out.measured.length) {
        file.problems = [];
        file.log = [];
        file.measured = [];
        writeSoon();
      }
      return out;
    },
    /** Outcomes of posts that left the line (those this launch saw end). */
    'media.dlq.settled': (args: never) => {
      const ids = (args as { ids?: unknown } | null)?.ids;
      const out: Record<string, unknown> = {};
      if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string' && settled.has(id)) out[id] = settled.get(id);
      return Promise.resolve(out);
    },
    'media.dlq.complete': async (args: never) => {
      const ids = (args as { ids?: unknown } | null)?.ids;
      const g = await startGallery();
      return g && Array.isArray(ids) ? g.completeIds(ids.filter((x): x is string => typeof x === 'string')) : [];
    },
  };

  // ---- Save Videos at 60 fps (media/fps60.ts) ----

  let fps60: Fps60Queue | null = null;
  let fps60Auto: Fps60Auto | null = null;
  let fps60Timer: unknown = null;
  /** The line's status with the automatic recheck's summary (Settings › ERO, ERO › Downloads). */
  const fps60Full = async (q: Fps60Queue): Promise<Fps60Status> => ({ ...(await q.status()), ...(fps60Auto ? { auto: fps60Auto.status() } : {}) });
  const fps60Changed = (): void => {
    if (fps60Timer !== null) return;
    fps60Timer = d.timers.set(200, () => {
      fps60Timer = null;
      if (fps60) void fps60Full(fps60).then((s) => emit('media.fps60', s), () => undefined);
    });
  };
  /** The queue, made once (the ERO download line loads first: its Wi-Fi setting and posts decide when jobs go). */
  let fps60Made: Promise<Fps60Queue | null> | null = null;
  const startFps60 = (): Promise<Fps60Queue | null> => {
    const t = d.transfers;
    if (!t) return Promise.resolve(null);
    fps60Made ??= (async () => {
      const g = await startGallery();
      const q = createFps60Queue({
        call: (m, a) => call(m, a),
        native: t.fps60,
        transfers: t,
        folder: d.folder ?? null,
        store: {
          read: () => d.local.readText(FPS60_FILE),
          write: async (text) => {
            d.local.mkdirp('media');
            await d.local.writeText(FPS60_FILE, text);
          },
        },
        timers: d.timers,
        now: () => d.now(),
        downloading: (id) => g?.queue.has(id) === true,
        wifiBlocked: () => file.wifiOnly && power.cellular === true,
        cellularOk: () => !file.wifiOnly,
        problem: (p) => {
          file.problems = [...file.problems, p].slice(-OUTBOX_MAX);
          outboxChanged();
        },
        log: (level, message) => d.log(level, message),
        changed: fps60Changed,
        measured: (id) => {
          file.measured = [...file.measured.filter((x) => x !== id), id].slice(-OUTBOX_MAX);
          outboxChanged();
          emit('media.dlq.measured', { id });
        },
        busy: (on) => galleryBusy('fps60', on),
        moved,
      });
      fps60 = q;
      await q.start();
      return q;
    })();
    return fps60Made;
  };
  /** media.downloadUpdate went through (the runner's measuring, the page's, a remeasure): a new slow video gets a job. */
  const fps60Measured = (a: unknown): void => {
    const o = (a ?? {}) as { id?: unknown; name?: unknown; fps?: unknown; made60?: unknown };
    if (typeof o.id !== 'string' || typeof o.name !== 'string' || typeof o.fps !== 'number' || o.made60 === true) return;
    const item = { id: o.id, name: o.name };
    void startFps60()
      .then((q) => q?.add([item], true))
      .catch(() => undefined);
    // A slow video saved: the automatic recheck looks soon (it skips one already in the line).
    if (o.fps < 59.9) fps60Auto?.poke();
  };

  // ---- Upgrade Saved Videos to 60 fps Automatically (media/fps60-auto.ts) ----

  /** The last page call that means reading or playing (core.ts stamps every page call through `acted`). */
  let lastActive = Number.NEGATIVE_INFINITY;
  let autoMade: Promise<Fps60Auto | null> | null = null;
  const startAuto = (): Promise<Fps60Auto | null> => {
    const t = d.transfers;
    if (!t) return Promise.resolve(null);
    autoMade ??= (async () => {
      const q = await startFps60();
      if (!q) return null;
      const a = createFps60Auto({
        call: (m, args) => call(m, args),
        queue: q,
        store: {
          read: () => d.local.readText(CHECKS_FILE),
          write: async (text) => {
            d.local.mkdirp('media');
            await d.local.writeText(CHECKS_FILE, text);
          },
        },
        timers: d.timers,
        now: () => d.now(),
        blocked: () => {
          if (!t.inForeground()) return 'background';
          // Wi-Fi only, whatever the download line's own setting: never cellular, never Low Data / Low Power Mode.
          if (power.cellular === true || (d.netLevel?.() ?? 'full') !== 'full') return 'network';
          // The ERO download line has work (a paused line doesn't hold it back).
          if (file.items.length && !file.paused) return 'downloads';
          if (d.now() - lastActive < AUTO_TIMING.QUIET_MS) return 'active';
          return null;
        },
        log: (level, message) => d.log(level, message),
        changed: fps60Changed,
      });
      fps60Auto = a;
      await a.start();
      return a;
    })().catch((err: unknown) => {
      autoMade = null;
      d.log('warn', `60 fps rechecks didn't start (${messageOf(err)})`);
      return null;
    });
    return autoMade;
  };
  const fps60Methods: Record<string, Handler> = {
    'media.fps60Status': async () => {
      const q = await startFps60();
      if (!q) return null;
      await startAuto();
      return fps60Full(q);
    },
    'media.fps60Queue': async (args: never) => {
      const q = await startFps60();
      if (!q) throw Object.assign(new Error(NEEDS_BUILD), { code: 'UNSUPPORTED' });
      const items = (args as { items?: unknown } | null)?.items;
      const list = Array.isArray(items) ? items.filter((x): x is { id: string; name: string } => isObj(x) && typeof x.id === 'string' && typeof x.name === 'string') : [];
      return q.add(list, false);
    },
  };

  // ---- Manhwa ----

  const mangaView = { changed: false, saved: false, progress: new Map<string, number>(), blocked: null as string | null };
  let mangaTimer: unknown = null;
  const mangaSoon = (): void => {
    if (mangaTimer !== null) return;
    mangaTimer = d.timers.set(300, () => {
      mangaTimer = null;
      emit('manga.dl', { changed: mangaView.changed, saved: mangaView.saved, progress: Object.fromEntries(mangaView.progress), blocked: mangaView.blocked });
      mangaView.changed = false;
      mangaView.saved = false;
    });
  };
  let manga: MangaRunner | null = null;
  let mangaStarted: Promise<void> | null = null;
  const startManga = (): Promise<void> => {
    if (!d.transfers) return Promise.resolve();
    mangaStarted ??= (async () => {
      manga = createMangaRunner({
        call: (m, a) => call(m, a),
        transfers: d.transfers,
        cellular: () => power.cellular === true,
        timers: d.timers,
        changed: (saved) => {
          mangaView.changed = true;
          mangaView.saved ||= saved;
          mangaSoon();
        },
        progress: (id, f) => {
          if (f === null) mangaView.progress.delete(id);
          else mangaView.progress.set(id, Math.max(0, Math.min(1, f)));
          mangaSoon();
        },
        blocked: (why) => {
          if (mangaView.blocked === why) return;
          mangaView.blocked = why;
          mangaSoon();
        },
        moved,
        foreground: d.foreground,
      });
      await manga.start();
    })().catch((err: unknown) => {
      mangaStarted = null;
      d.log('warn', `Manhwa downloads: the queue didn't start (${messageOf(err)})`);
    });
    return mangaStarted;
  };
  const mangaPump = (): void => {
    if (!d.transfers) return;
    if (manga) manga.pump();
    else void startManga();
  };

  // ---- Anime ----

  const animeView = { changed: false, progress: new Map<string, number>(), notices: [] as AnimeNotice[] };
  let animeTimer: unknown = null;
  const animeSoon = (): void => {
    if (animeTimer !== null) return;
    animeTimer = d.timers.set(300, () => {
      animeTimer = null;
      emit('anime.dl', { changed: animeView.changed, progress: Object.fromEntries(animeView.progress), notices: animeView.notices });
      animeView.changed = false;
      animeView.notices = [];
    });
  };
  let anime: AnimeRunner | null = null;
  let animeStarted: Promise<void> | null = null;
  const startAnime = (): Promise<void> => {
    if (!d.animeNative) return Promise.resolve();
    animeStarted ??= (async () => {
      const r = createAnimeRunner({
        call: (m, a) => call(m, a),
        native: d.animeNative,
        timers: d.timers,
        now: () => d.now(),
        changed: () => {
          animeView.changed = true;
          animeSoon();
        },
        progress: (id, f) => {
          if (f === null) animeView.progress.delete(id);
          else animeView.progress.set(id, f);
          animeSoon();
        },
        notice: (n) => {
          animeView.notices.push(n);
          animeView.changed = true;
          animeSoon();
        },
        moved,
        log: (level, message) => d.log(level, message),
      });
      anime = r;
      await r.start();
    })().catch((err: unknown) => {
      animeStarted = null;
      d.log('warn', `Anime downloads: the queue didn't start (${messageOf(err)})`);
    });
    return animeStarted;
  };
  const animeKick = (): void => {
    if (!d.animeNative) return;
    if (anime) anime.kick();
    else void startAnime();
  };

  // ---- the core's handlers: actions move the queues ----

  const after =
    (name: string, then: (result: unknown, args: unknown) => void | Promise<void>): void => {
      const h = orig[name];
      if (!h) return;
      d.table[name] = async (args: never) => {
        const r = await h(args);
        await then(r, args);
        return r;
      };
    };
  if (d.transfers) {
    Object.assign(d.table, galleryMethods, fps60Methods);
    after('media.downloadUpdate', (_r, a) => fps60Measured(a));
    after('media.downloadRemove', async (_r, a) => {
      const id = (a as { id?: unknown } | null)?.id;
      if (typeof id === 'string') await (await startFps60())?.removed(id);
    });
    after('media.setPrefs', async (_r, a) => {
      const on = (a as { saveAt60?: unknown } | null)?.saveAt60;
      if (typeof on === 'boolean') await (await startFps60())?.setting(on);
      const auto = (a as { autoUpgrade60?: unknown } | null)?.autoUpgrade60;
      if (typeof auto === 'boolean') await (await startAuto())?.setting(auto);
    });
    for (const m of ['manga.downloads.add', 'manga.downloads.resume', 'manga.downloads.retry', 'manga.downloads.settings']) after(m, () => mangaPump());
    after('manga.downloads.pause', async (r) => {
      if (!manga) await startManga();
      await manga?.stop((r as { running?: string[] } | null)?.running ?? [], true);
      mangaPump();
    });
    after('manga.downloads.cancel', async (r) => {
      if (!manga) await startManga();
      await manga?.stop((r as { running?: string[] } | null)?.running ?? [], false);
      mangaPump();
    });
  }
  if (d.animeNative) {
    for (const m of ['anime.downloads.add', 'anime.downloads.autoNew']) after(m, () => animeKick());
    const list = async (): Promise<{ id: string; status: string }[]> => ((await call<{ items?: { id: string; status: string }[] }>('anime.downloads.list').catch(() => null))?.items ?? []);
    const pause = orig['anime.downloads.pause'];
    if (pause)
      d.table['anime.downloads.pause'] = async (args: never) => {
        await startAnime();
        const ids = (args as { ids?: unknown } | null)?.ids;
        const running = new Set((await list()).filter((x) => x.status === 'running').map((x) => x.id));
        if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string' && running.has(id)) await anime?.pauseNative(id);
        const r = await pause(args);
        animeKick();
        return r;
      };
    const resume = orig['anime.downloads.resume'];
    if (resume)
      d.table['anime.downloads.resume'] = async (args: never) => {
        await startAnime();
        const a = (args ?? {}) as { ids?: unknown };
        const ids = Array.isArray(a.ids) ? a.ids.filter((x): x is string => typeof x === 'string') : [];
        const paused = new Set((await list()).filter((x) => x.status === 'paused').map((x) => x.id));
        const carried: string[] = [];
        for (const id of ids) if (paused.has(id) && (await anime?.resumeNative(id))) carried.push(id);
        const r = await resume({ ...a, ids, ...(carried.length ? { running: carried } : {}) } as never);
        animeKick();
        return r;
      };
    const remove = orig['anime.downloads.remove'];
    if (remove)
      d.table['anime.downloads.remove'] = async (args: never) => {
        await startAnime();
        const ids = (args as { ids?: unknown } | null)?.ids;
        if (Array.isArray(ids)) await anime?.removeNative(ids.filter((x): x is string => typeof x === 'string'));
        const r = await remove(args);
        animeKick();
        return r;
      };
    const sweep = orig['anime.downloads.sweep'];
    if (sweep)
      d.table['anime.downloads.sweep'] = async (args: never) => {
        await startAnime();
        const settled = (args as { settled?: unknown } | null)?.settled === true;
        const removed = anime ? await anime.sweep(settled) : ((await sweep(args)) as { removed: string[] }).removed;
        return { removed };
      };
  }
  d.table['downloads.runner'] = () =>
    Promise.resolve({
      gallery: d.transfers !== null,
      manga: d.transfers !== null,
      anime: d.animeNative !== null,
      manhwa: { progress: Object.fromEntries(mangaView.progress), blocked: mangaView.blocked },
      animeProgress: Object.fromEntries(animeView.progress),
    });

  // ---- native events ----

  const t = d.transfers;
  if (t) {
    t.on('power', (p) => {
      const was = power.cellular === true;
      Object.assign(power, p);
      gallery?.power(power);
      fps60?.poke();
      if (was && power.cellular !== true) {
        mangaPump();
        fps60Auto?.poke(AUTO_TIMING.LOOK_MS);
      }
    });
    t.on('cancelled', (p) => {
      if (typeof p.id === 'string' && p.keep !== true) gallery?.queue.cancelledNatively(p.id);
    });
    t.on('foreground', () => {
      // Back on screen: whatever waited for the app goes now, and the page catches up on every queue.
      gallery?.queue.appInFront();
      fps60?.poke();
      fps60Auto?.poke();
      if (fps60) fps60Changed();
      void d.wakeManga().then((n) => (n ? mangaPump() : undefined), () => undefined);
      void d.wakeAnime().then((n) => (n ? animeKick() : undefined), () => undefined);
      d.timers.set(50, () => {
        if (gallery) emit('media.dlq.state', gallery.queue.state());
        mangaView.changed = true;
        mangaSoon();
        animeView.changed = true;
        animeSoon();
        if (file.problems.length || file.log.length || file.measured.length) outboxChanged();
      });
    });
    t.on('anime.progress', (p) => anime?.onProgress(p));
    t.on('anime.finished', (p) => {
      if (typeof p.id !== 'string' || typeof p.ok !== 'boolean') return;
      const e = { id: p.id, ok: p.ok, ...(typeof p.path === 'string' ? { path: p.path } : {}), ...(typeof p.bytes === 'number' ? { bytes: p.bytes } : {}) };
      const fail = { ...(typeof p.error === 'string' ? { error: p.error } : {}), ...(typeof p.code === 'string' ? { code: p.code } : {}) };
      if (anime) void anime.finished({ ...e, ...fail });
      else void startAnime();
    });
  }

  return {
    /** At launch: power, then every queue that has work (the engines load only when their files exist). */
    async start(): Promise<void> {
      if (t) Object.assign(power, await t.power().catch(() => ({})));
      if (t && d.local.exists(GALLERY_QUEUE_FILE)) await startGallery();
      if (t && d.local.exists(FPS60_FILE)) await startFps60();
      if (t && d.mangaInUse()) await startManga();
      if (d.animeNative && d.animeInUse()) await startAnime();
      // Saved gallery videos: the automatic 60 fps recheck starts a little later (its first look waits FIRST_MS more).
      if (t && d.local.exists('media/downloads.json')) d.timers.set(15_000, () => void startAuto());
    },
    /** A page call (core.ts): reading or playing holds the automatic 60 fps recheck back for a minute. */
    acted(method: string): void {
      if (ACTIVE_METHODS.test(method)) lastActive = d.now();
    },
    /** An engine says it has work (auto-download queued something): its runner looks. */
    mangaBusy(on: boolean): void {
      if (on) mangaPump();
    },
    animeBusy(on: boolean): void {
      if (on) animeKick();
    },
    galleryState: (): DlState | null => gallery?.queue.state() ?? null,
  };
}

export type CoreRunners = ReturnType<typeof createCoreRunners>;
