/**
 * Live Reload's PC server (tools/dev-phone.ts runs it; tests/live-reload-server.test.ts starts it on localhost).
 * Node built-ins only. Serves ONE build snapshot from memory, so a rebuild in progress never serves half a build:
 *
 *   GET /live/ping                  → { ok, name, build }            (the phone's "Connect" check)
 *   GET /live/manifest.json         → LiveManifest (every file's SHA-256, coreHash, uiHash)
 *   GET /live/file/<path>           → the file's bytes (header X-Live-Build: the build it belongs to)
 *   GET /live/wait?since=<build>    → long poll: answers when the build differs from `since` (or after ~25 s)
 *
 * Every request needs the pairing code (header X-Live-Token, or ?token=). No code: 401; a wrong one: 403, and after
 * 20 wrong codes in 10 minutes that device gets 429 for 10 minutes. Only loopback and private/link-local peers are
 * answered at all (403). The server binds only the addresses it is given (the LAN address and 127.0.0.1).
 */
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import {
  isAllowedPeer,
  isSafeLivePath,
  LIVE_MANIFEST_VERSION,
  LIVE_TOKEN_ALPHABET,
  LIVE_TOKEN_HEADER,
  LIVE_TOKEN_LENGTH,
  type LiveManifest,
  normalizeToken,
} from '../../src/ui/native/live-reload-policy.ts';

export interface LiveSnapshot {
  manifest: LiveManifest;
  files: ReadonlyMap<string, Buffer>;
}

const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

/** A fresh pairing code from the code alphabet (crypto-random). */
export function generateToken(): string {
  let t = '';
  for (let i = 0; i < LIVE_TOKEN_LENGTH; i++) t += LIVE_TOKEN_ALPHABET[randomInt(LIVE_TOKEN_ALPHABET.length)];
  return t;
}

/** Constant-time check of a sent code (normalized like the phone does) against the PC's. */
export function tokenMatches(expected: string, given: string | null | undefined): boolean {
  const a = Buffer.from(normalizeToken(expected));
  const b = Buffer.from(normalizeToken(given));
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

/** The build's files (relative path → bytes) → a snapshot with its manifest. */
export function makeSnapshot(files: ReadonlyMap<string, Buffer>, builtAt = new Date().toISOString()): LiveSnapshot {
  const list = [...files.entries()]
    .map(([p, body]) => ({ path: p, sha256: sha256(body), size: body.length }))
    .sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  const digest = (part: typeof list): string => sha256(part.map((f) => `${f.path}\0${f.sha256}\n`).join(''));
  const coreHash = digest(list.filter((f) => f.path.startsWith('core/')));
  const uiHash = digest(list.filter((f) => !f.path.startsWith('core/')));
  const build = sha256(`${coreHash}:${uiHash}`).slice(0, 12);
  return { manifest: { v: LIVE_MANIFEST_VERSION, build, coreHash, uiHash, builtAt, files: list }, files };
}

/** Every file under `dir` (forward-slash relative paths), read into memory. */
export function readBuildDir(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (abs: string, rel: string): void => {
    for (const name of readdirSync(abs)) {
      const a = path.join(abs, name);
      const r = rel ? `${rel}/${name}` : name;
      if (statSync(a).isDirectory()) walk(a, r);
      else if (isSafeLivePath(r)) out.set(r, readFileSync(a));
    }
  };
  walk(dir, '');
  return out;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

export interface LiveServerOptions {
  token: string;
  /** Addresses to bind (e.g. the LAN address and 127.0.0.1). Never 0.0.0.0. */
  hosts: readonly string[];
  /** 0: any free port (tests). */
  port: number;
  /** Shown by the phone after Connect. */
  name?: string;
  /** Long-poll hold time (tests shorten it). */
  waitMs?: number;
  log?: (line: string) => void;
}

export interface LiveServer {
  port: number;
  urls: string[];
  /** Serve this build from now on; waiting phones are told at once. */
  publish(snapshot: LiveSnapshot): void;
  current(): LiveSnapshot | null;
  close(): Promise<void>;
}

const FAIL_LIMIT = 20;
const FAIL_WINDOW_MS = 10 * 60 * 1000;

export async function startLiveServer(opts: LiveServerOptions): Promise<LiveServer> {
  if (opts.hosts.length === 0 || opts.hosts.some((h) => h === '0.0.0.0' || h === '::')) throw new Error('Live Reload binds named addresses only');
  const waitMs = opts.waitMs ?? 25_000;
  let snapshot: LiveSnapshot | null = null;
  const waiters = new Set<() => void>();
  const failures = new Map<string, number[]>();

  const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(text);
  };

  const summary = (): Record<string, unknown> => (snapshot ? { build: snapshot.manifest.build, coreHash: snapshot.manifest.coreHash, uiHash: snapshot.manifest.uiHash } : { build: null });

  const recentFailures = (peer: string, now: number): number[] => (failures.get(peer) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    const peer = req.socket.remoteAddress ?? '';
    if (!isAllowedPeer(peer)) return send(res, 403, 'Live Reload answers devices on your home network only');
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'GET only');
    const url = new URL(req.url ?? '/', 'http://live.invalid');
    const now = Date.now();
    const recent = recentFailures(peer, now);
    if (recent.length >= FAIL_LIMIT) return send(res, 429, 'Too many wrong pairing codes: wait 10 minutes');
    const header = req.headers[LIVE_TOKEN_HEADER];
    const given = (Array.isArray(header) ? header[0] : header) ?? url.searchParams.get('token');
    if (!given) return send(res, 401, 'Pairing code needed');
    if (!tokenMatches(opts.token, given)) {
      failures.set(peer, [...recent, now]);
      opts.log?.(`Wrong pairing code from ${peer}`);
      return send(res, 403, 'Wrong pairing code');
    }
    failures.delete(peer);

    const route = url.pathname;
    if (route === '/live/ping') return send(res, 200, { ok: true, name: opts.name ?? 'PC', ...summary() });
    if (!snapshot) return send(res, 503, 'The PC is still building');
    if (route === '/live/manifest.json') return send(res, 200, snapshot.manifest, { 'x-live-build': snapshot.manifest.build });
    if (route.startsWith('/live/file/')) {
      let rel: string;
      try {
        rel = decodeURIComponent(route.slice('/live/file/'.length));
      } catch {
        return send(res, 400, 'Bad path');
      }
      const body = isSafeLivePath(rel) ? snapshot.files.get(rel) : undefined;
      if (!body) return send(res, 404, 'No such file in this build');
      res.writeHead(200, {
        'content-type': TYPES[path.extname(rel)] ?? 'application/octet-stream',
        'content-length': String(body.length),
        'cache-control': 'no-store',
        'x-live-build': snapshot.manifest.build,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    if (route === '/live/wait') {
      const since = url.searchParams.get('since');
      if (since !== snapshot.manifest.build) return send(res, 200, summary());
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        waiters.delete(finish);
        if (!res.writableEnded) send(res, 200, summary());
      };
      const timer = setTimeout(finish, waitMs);
      waiters.add(finish);
      res.on('close', () => {
        done = true;
        clearTimeout(timer);
        waiters.delete(finish);
      });
      return;
    }
    send(res, 404, 'Not found');
  };

  const servers: Server[] = [];
  let port = opts.port;
  for (const host of opts.hosts) {
    const server = createServer(handle);
    server.keepAliveTimeout = 30_000;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    port = (server.address() as AddressInfo).port;
    servers.push(server);
  }

  return {
    port,
    urls: opts.hosts.map((h) => `http://${h}:${port}`),
    publish(next) {
      snapshot = next;
      for (const w of [...waiters]) w();
    },
    current: () => snapshot,
    async close() {
      for (const w of [...waiters]) w();
      await Promise.all(
        servers.map(
          (s) =>
            new Promise<void>((resolve) => {
              s.close(() => resolve());
              s.closeAllConnections();
            }),
        ),
      );
    },
  };
}
