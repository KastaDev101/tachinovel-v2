/**
 * The download bench's test sites (tools/bench-downloads.ts): plain Node http on 127.0.0.1, one port per "host",
 * serving made-up files only (never a real site). Each host simulates what real sites do to a downloader:
 *   - a per-connection bandwidth cap (bytes/s, paced in 16 KB writes),
 *   - latency before every answer (ms),
 *   - a connection limit: more requests at once than `maxActive` get 503 + Retry-After: 1 (stats.maxActive = the
 *     most ever open at once, so the bench proves a client stayed within it),
 *   - occasional 429 + Retry-After: 1 and dropped connections (cut mid-body), seeded so every run is the same,
 *   - HTTP byte ranges (206 + Content-Range), or none (`ranges: false`: always the whole file, 200).
 * Routes: /file/<bytes>/<name> (any binary, content = pattern(i)), /hls/<pieces>/<pieceBytes>/index.m3u8 and
 * /hls/<pieces>/<pieceBytes>/p<i>.ts, /novel/<i> (a ~30 KB chapter page).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface HostOptions {
  bytesPerSec: number;
  latencyMs: number;
  maxActive: number;
  p429?: number;
  pDrop?: number;
  ranges?: boolean;
  seed?: number;
}

export interface HostStats {
  requests: number;
  maxActive: number;
  over: number; // 503s for going past maxActive
  tooMany: number; // 429s sent
  drops: number;
  bytes: number;
}

export interface BenchHost {
  origin: string;
  stats: HostStats;
  reset(): void;
  close(): Promise<void>;
}

/** Byte i of every made-up file: cheap, position-dependent (a misplaced chunk shows). */
export function patternByte(i: number): number {
  return (i * 31 + (i >>> 8) * 7 + (i >>> 16)) & 255;
}

function body(start: number, end: number): Buffer {
  const b = Buffer.allocUnsafe(end - start + 1);
  for (let i = 0; i < b.length; i++) b[i] = patternByte(start + i);
  return b;
}

/** A tiny seeded random (mulberry32), so failures land on the same requests every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function startHost(o: HostOptions): Promise<BenchHost> {
  const stats: HostStats = { requests: 0, maxActive: 0, over: 0, tooMany: 0, drops: 0, bytes: 0 };
  let active = 0;
  const closing = new WeakMap<http.ServerResponse, () => void>();
  let rand = rng(o.seed ?? 1);
  const server = http.createServer((req, res) => {
    void handle(req, res);
  });
  server.keepAliveTimeout = 30_000;

  async function send(res: http.ServerResponse, data: Buffer, status: number, headers: Record<string, string>, drop: boolean): Promise<void> {
    res.writeHead(status, { 'Content-Length': String(data.length), ...headers });
    const step = 16_384;
    const perStepMs = (step / o.bytesPerSec) * 1000;
    const t0 = performance.now();
    const cutAt = drop ? Math.floor(data.length * (0.2 + rand() * 0.6)) : -1;
    for (let at = 0; at < data.length; at += step) {
      if (res.destroyed) return;
      if (cutAt >= 0 && at >= cutAt) {
        stats.drops++;
        closing.get(res)?.(); // the cut connection no longer counts, even before its close event arrives
        res.socket?.destroy();
        return;
      }
      const piece = data.subarray(at, Math.min(data.length, at + step));
      stats.bytes += piece.length;
      if (!res.write(piece)) await new Promise<void>((r) => res.once('drain', () => r()));
      const due = t0 + ((at + piece.length) / step) * perStepMs;
      const wait = due - performance.now();
      if (wait > 1) await sleep(wait);
    }
    res.end();
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    stats.requests++;
    active++;
    // Open until the server handed over its last byte (or the connection went): what a site's limit counts.
    let open = true;
    const shut = (): void => {
      if (open) active--;
      open = false;
    };
    res.on('finish', shut);
    res.on('close', shut);
    closing.set(res, shut);
    await sleep(o.latencyMs);
    // Counted where the site checks it, after the request's latency: a request that arrives on loopback a moment
    // before the previous answer's 'finish' event is not two open at once for the client.
    stats.maxActive = Math.max(stats.maxActive, active);
    if (active > o.maxActive) {
      stats.over++;
      res.writeHead(503, { 'Retry-After': '1', 'Content-Length': '0' }).end();
      return;
    }
    if (rand() < (o.p429 ?? 0)) {
      stats.tooMany++;
      res.writeHead(429, { 'Retry-After': '1', 'Content-Length': '0' }).end();
      return;
    }
    const drop = rand() < (o.pDrop ?? 0);
    const url = new URL(req.url ?? '/', 'http://x');
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] === 'file' || parts[0] === 'img') {
      const size = Number(parts[1]);
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
      if (range && o.ranges !== false) {
        const start = Number(range[1]);
        const end = Math.min(size - 1, range[2] ? Number(range[2]) : size - 1);
        if (start > end) return void res.writeHead(416, { 'Content-Range': `bytes */${size}`, 'Content-Length': '0' }).end();
        return send(res, body(start, end), 206, { 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes' }, drop);
      }
      return send(res, body(0, size - 1), 200, { 'Content-Type': parts[0] === 'img' ? 'image/jpeg' : 'video/mp4' }, drop);
    }
    if (parts[0] === 'hls') {
      const pieces = Number(parts[1]);
      const pieceBytes = Number(parts[2]);
      if (parts[3] === 'index.m3u8') {
        const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', '#EXT-X-MEDIA-SEQUENCE:0'];
        for (let i = 0; i < pieces; i++) lines.push('#EXTINF:4.0,', `p${i}.ts`);
        lines.push('#EXT-X-ENDLIST');
        return send(res, Buffer.from(lines.join('\n')), 200, { 'Content-Type': 'application/vnd.apple.mpegurl' }, false);
      }
      const i = Number(/^p(\d+)\.ts$/.exec(parts[3] ?? '')?.[1] ?? -1);
      return send(res, body(i * pieceBytes, (i + 1) * pieceBytes - 1), 200, { 'Content-Type': 'video/mp2t' }, drop);
    }
    if (parts[0] === 'novel') {
      const text = `<div class="chapter"><h1>Chapter ${parts[1]}</h1>${'<p>The quick brown fox jumps over the lazy dog. </p>'.repeat(560)}</div>`;
      return send(res, Buffer.from(text), 200, { 'Content-Type': 'text/html' }, drop);
    }
    res.writeHead(404, { 'Content-Length': '0' }).end();
  }

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    stats,
    reset() {
      Object.assign(stats, { requests: 0, maxActive: 0, over: 0, tooMany: 0, drops: 0, bytes: 0 });
      rand = rng(o.seed ?? 1);
    },
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
