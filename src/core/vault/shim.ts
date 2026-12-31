/**
 * The home server's foot in core.js (personal flavor): everything else is in the lazy vault-host bundle, loaded only
 * once this iPhone is paired (vault/state.json exists) or Settings › Home Server asks. Type imports only from the
 * vault modules, so core.js doesn't carry them.
 *
 * Calls (the UI's Settings › Home Server, src/ui/vault):
 *   vault.status                       → VaultStatus (loads the bundle; cheap "not paired" answer otherwise)
 *   vault.pair      {link}|{url,code}  pair with a pasted link (the homelab app's)
 *   vault.pairLink  {url, code}        tachinovel://vault?url=…&code=… (SceneDelegate.swift): asks the owner first
 *   vault.unpair                       asks the owner first; forgets the token on this phone
 *   vault.sync                         one sync round now
 *   vault.settings  {patch?}           Settings › Home Server switches
 *   vault.adult     {on}               the app's 18+ setting (Settings › Manhwa › Show 18+ Titles), mirrored by the UI
 * Event: vault.status (payload VaultStatus) whenever something on the screen changes.
 */
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type { VaultHostLib } from '../lazy/vault-host.ts';
import type { MangaVaultHooks } from '../manga/service.ts';
import type { MangaChapter, MangaPage } from '../manga/contract.ts';
import type { VaultHttpRequest, VaultHttpResponse } from './client.ts';
import type { NetState } from './settings.ts';
import type { VaultEroDeps, VaultAnimeDeps, VaultMangaDeps, VaultNovelDeps, VaultService, VaultStatus } from './service.ts';

const STATE = 'vault/state.json';

export interface VaultShimDeps {
  local: FileStore;
  load(): Promise<VaultHostLib>;
  http(req: VaultHttpRequest): Promise<VaultHttpResponse>;
  binaryBodies: boolean;
  timers: { set(ms: number, cb: () => void): number; clear(id: number): void };
  power(): Promise<NetState>;
  inForeground(): boolean;
  /** A yes/no question; true = the action. */
  confirm(title: string, message: string, action: string, destructive?: boolean): Promise<boolean>;
  /** A plain notice (a pairing link that didn't work). */
  notice(title: string, message: string): void;
  emit(event: string, payload: unknown): void;
  log(level: 'info' | 'warn' | 'error', message: string): void;
  now(): number;
  manga: VaultMangaDeps | null;
  novels: VaultNovelDeps | null;
  ero: VaultEroDeps | null;
  anime?: VaultAnimeDeps | null;
  deviceName: string;
  hashBase64?: (base64: string) => string;
}

type Handler = (args: never) => Promise<unknown>;

export interface VaultShim {
  handlers: Record<string, Handler>;
  /** For the manga service (MangaServiceDeps.vault). */
  manga: MangaVaultHooks;
  /** A novel chapter from the server when it holds it; null = the site. */
  novelChapter(key: string, chapterPath: string, lane: 'interactive' | 'background'): Promise<string | null>;
  /** The library or progress changed: `kind` sets how soon the next sync runs. */
  changed(kind: 'library' | 'progress' | 'downloads'): void;
  /** At launch (UI launches only). */
  start(): void;
  foreground(): void;
  /**
   * The server's AltServer renewer (GET /v1/altserver/status, src/core/signing.ts): its JSON body, or null when not
   * paired (nothing is loaded then) or it didn't answer. The token goes to the paired server only, like every call.
   */
  altserverStatus(): Promise<unknown>;
}

const SYNC_DELAY = { library: 5_000, progress: 60_000, downloads: 30_000 } as const;

export function createVaultShim(d: VaultShimDeps): VaultShim {
  let service: Promise<VaultService> | null = null;
  let loaded: VaultService | null = null;
  const paired = (): boolean => loaded?.client.paired ?? d.local.exists(STATE);
  const get = (): Promise<VaultService> =>
    (service ??= d
      .load()
      .then((lib) => {
        const s = lib.createVaultService({
          http: (r) => d.http(r),
          store: {
            read: (p) => d.local.readText(p),
            write: async (p, t) => {
              d.local.mkdirp(p.slice(0, p.lastIndexOf('/')));
              await d.local.writeText(p, t);
            },
            remove: (p) => {
              if (d.local.exists(p)) d.local.remove(p);
            },
          },
          now: () => d.now(),
          log: (level, m) => d.log(level, m),
          binaryBodies: d.binaryBodies,
          timers: d.timers,
          power: () => d.power(),
          inForeground: () => d.inForeground(),
          manga: d.manga,
          novels: d.novels,
          ero: d.ero,
          ...(d.anime ? { anime: d.anime } : {}),
          emit: (st) => d.emit('vault.status', st),
          deviceName: d.deviceName,
          ...(d.hashBase64 ? { hashBase64: d.hashBase64 } : {}),
        });
        loaded = s;
        return s;
      })
      .catch((err: unknown) => {
        service = null;
        throw err;
      }));
  /** The service when paired; null (without loading anything) otherwise. */
  const whenPaired = async (): Promise<VaultService | null> => (paired() ? get().catch(() => null) : null);

  const pairWith = async (url: string, code: string): Promise<VaultStatus> => {
    const s = await get();
    return s.pair(url, code);
  };

  const parseLink = (link: string): { url: string; code: string } | null => {
    const m = /^tachinovel:\/\/vault\?(.*)$/i.exec(link.trim());
    if (!m) return null;
    const q: Record<string, string> = {};
    for (const part of (m[1] ?? '').split('&')) {
      const i = part.indexOf('=');
      if (i <= 0) continue;
      try {
        q[decodeURIComponent(part.slice(0, i))] = decodeURIComponent(part.slice(i + 1).replace(/\+/g, ' '));
      } catch {
        return null;
      }
    }
    return q.url && q.code ? { url: q.url, code: q.code } : null;
  };

  const bad = (message: string): Error => Object.assign(new Error(message), { code: 'INVALID_ARGS' });

  const handlers: Record<string, Handler> = {
    'vault.status': async () => (await get()).status(),
    'vault.pair': async (args: { link?: unknown; url?: unknown; code?: unknown } | undefined) => {
      const fromLink = typeof args?.link === 'string' ? parseLink(args.link) : null;
      const url = fromLink?.url ?? (typeof args?.url === 'string' ? args.url : '');
      const code = fromLink?.code ?? (typeof args?.code === 'string' ? args.code : '');
      if (!url || !code) throw bad('Paste the whole link from the homelab app (it starts with tachinovel://vault).');
      const lib = await d.load();
      const problem = lib.vaultUrlProblem(url);
      if (problem) throw bad(`That link isn’t your home server: ${problem}.`);
      try {
        return await pairWith(url, code);
      } catch (err) {
        throw Object.assign(new Error(lib.vaultErrorText(err)), { code: 'VAULT' });
      }
    },
    'vault.pairLink': async (args: { url?: unknown; code?: unknown } | undefined) => {
      const url = typeof args?.url === 'string' ? args.url : '';
      const code = typeof args?.code === 'string' ? args.code : '';
      const lib = await d.load();
      const problem = url && code ? lib.vaultUrlProblem(url) : 'the link is incomplete';
      if (problem) {
        d.notice('Home Server', `That link isn’t your home server: ${problem}.`);
        return { paired: false };
      }
      // A link can come from any app or page: the owner says yes first.
      const host = /^https?:\/\/([^/:?#]+)/i.exec(url)?.[1] ?? '?';
      const ok = await d.confirm('Pair With Your Home Server?', `TachiNovel will back up your library, reading progress and downloads to ${host} and read from it when it can. Change this any time in Settings › Home Server.`, 'Pair');
      if (!ok) return { paired: paired() };
      try {
        const st = await pairWith(url, code);
        d.emit('vault.status', st);
        return { paired: true };
      } catch (err) {
        d.notice('Home Server', `Pairing didn’t work: ${lib.vaultErrorText(err)}`);
        return { paired: false };
      }
    },
    'vault.unpair': async () => {
      if (!paired()) return (await get()).status();
      const ok = await d.confirm('Unpair This iPhone?', 'TachiNovel stops syncing with your home server and forgets its key on this phone. Nothing on the server or on this phone is deleted.', 'Unpair', true);
      const s = await get();
      return ok ? s.unpair() : s.status();
    },
    'vault.sync': async () => {
      const s = await get();
      await s.syncNow();
      return s.status();
    },
    'vault.settings': async (args: { patch?: unknown } | undefined) => {
      const s = await get();
      if (args?.patch !== undefined) await s.settings(args.patch);
      return s.status();
    },
    'vault.adult': async (args: { on?: unknown } | undefined) => {
      if (typeof args?.on !== 'boolean') throw bad('on is required');
      const s = await whenPaired();
      if (s && (await s.settings()).adult !== args.on) await s.settings({ adult: args.on });
      return { ok: true };
    },
  };

  const manga: MangaVaultHooks = {
    pages: async (sourceId, key, chapterKey): Promise<MangaPage[] | null> => {
      const s = await whenPaired();
      const p = s ? await s.pages(sourceId, key, chapterKey) : null;
      return p ? p.map((x) => ({ index: x.index, url: x.url, headers: x.headers, ...(x.width ? { width: x.width } : {}), ...(x.height ? { height: x.height } : {}) })) : null;
    },
    owns: (url) => loaded?.owns(url) ?? false,
    image: async (url) => (await get()).image(url),
    pageSource: (url) => loaded?.pageSource(url) ?? null,
    onServer: async (sourceId, key) => {
      const s = await whenPaired();
      return s ? s.onServer(`${sourceId}:${key}`) : null;
    },
    chapterList: async (sourceId, key): Promise<MangaChapter[] | null> => {
      const s = await whenPaired();
      return s ? s.chapterList(`${sourceId}:${key}`) : null;
    },
  };

  return {
    handlers,
    manga,
    novelChapter: async (key, chapterPath, lane) => {
      const s = await whenPaired();
      return s ? s.novelChapter(key, chapterPath, lane) : null;
    },
    changed: (kind) => {
      if (!paired()) return;
      void whenPaired().then((s) => s?.changed(SYNC_DELAY[kind]));
    },
    start: () => {
      void whenPaired().then((s) => s?.start());
    },
    foreground: () => {
      void whenPaired().then((s) => s?.foreground());
    },
    altserverStatus: async () => {
      // The pairing file, not paired(): right after launch the service exists but hasn't read its state yet.
      const s = d.local.exists(STATE) ? await get().catch(() => null) : null;
      return s ? s.client.call<unknown>('GET', '/v1/altserver/status', { fast: true }).catch(() => null) : null;
    },
  };
}
