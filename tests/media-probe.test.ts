import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { hlsSeconds, hlsShortSide, probeFacts, probeLength, type ProbeDeps } from '../src/core/media/probe.ts';

const TINY = readFileSync(path.join(import.meta.dirname, 'fixtures', 'media', 'tiny.mp4'));

function box(type: string, body: Buffer): Buffer {
  const h = Buffer.alloc(8);
  h.writeUInt32BE(body.length + 8);
  h.write(type, 4, 'ascii');
  return Buffer.concat([h, body]);
}
function mvhd(timescale: number, duration: number): Buffer {
  const b = Buffer.alloc(100);
  b.writeUInt32BE(timescale, 12);
  b.writeUInt32BE(duration, 16);
  return box('mvhd', b);
}

/** Serves `file` with Range support, counting reads. */
function server(file: Buffer, ranges = true): ProbeDeps & { reads: number; bytes: number } {
  const d = {
    reads: 0,
    bytes: 0,
    get: () => Promise.reject(new Error('no text')),
    getBytes: (_u: string, h: Record<string, string>) => {
      d.reads++;
      const m = /bytes=(\d+)-(\d+)/.exec(h.Range ?? '');
      const part = ranges && m ? file.subarray(Number(m[1]), Math.min(file.length, Number(m[2]) + 1)) : file;
      d.bytes += part.length;
      return Promise.resolve({ status: ranges && m ? 206 : 200, headers: {}, base64: part.toString('base64') });
    },
  };
  return d;
}

describe('video length probe', () => {
  it('reads a real MP4 (moov at the start) in one small read', async () => {
    const s = server(TINY);
    expect(await probeLength({ url: 'https://x.test/v.mp4', type: 'mp4' }, s)).toBe(2);
    expect(s.reads).toBe(1);
  });

  it('walks to a moov at the end of a big file with a few ranged reads', async () => {
    const mdat = box('mdat', Buffer.alloc(3_000_000));
    const file = Buffer.concat([box('ftyp', Buffer.from('isom0000')), mdat, box('moov', mvhd(1000, 754_000))]);
    const s = server(file);
    expect(await probeLength({ url: 'https://x.test/v.mp4', type: 'mp4' }, s)).toBe(754);
    expect(s.reads).toBeLessThanOrEqual(3);
    expect(s.bytes).toBeLessThan(200_000);
  });

  it('reads once and never walks when a server ignores Range (sends the whole file)', async () => {
    const file = Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('mdat', Buffer.alloc(100_000)), box('moov', mvhd(600, 6000))]);
    const s = server(file, false);
    expect(await probeLength({ url: 'https://x.test/v.mp4', type: 'mp4' }, s)).toBe(10);
    expect(s.reads).toBe(1);
  });

  it('adds up HLS segment lengths, following a master playlist to its first variant', async () => {
    expect(hlsSeconds('#EXTM3U\n#EXTINF:10.0,\na.ts\n#EXTINF:9.5,\nb.ts\n#EXT-X-ENDLIST')).toBe(20);
    const d: ProbeDeps = {
      get: (u) =>
        Promise.resolve({
          status: 200,
          url: u,
          headers: {},
          text: u.endsWith('master.m3u8') ? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow/index.m3u8\n' : '#EXTM3U\n#EXTINF:30,\n1.ts\n#EXTINF:30,\n2.ts\n#EXTINF:12.4,\n3.ts\n',
        }),
      getBytes: () => Promise.reject(new Error('unused')),
    };
    expect(await probeLength({ url: 'https://x.test/master.m3u8', type: 'hls' }, d)).toBe(72);
  });
});

/** A 'tkhd' (version 0) with a 16.16 width and height. */
function tkhd(w: number, h: number): Buffer {
  const b = Buffer.alloc(84);
  b.writeUInt32BE(w * 65536, 76);
  b.writeUInt32BE(h * 65536, 80);
  return box('tkhd', b);
}

describe('video resolution probe (tile badge, owner 2026-12-11)', () => {
  it('reads the real MP4 fixture: 96x160 → shorter side 96, with its length, in one read', async () => {
    const s = server(TINY);
    expect(await probeFacts({ url: 'https://x.test/v.mp4', type: 'mp4' }, s)).toEqual({ durationSec: 2, height: 96 });
    expect(s.reads).toBe(1);
  });

  it('takes the shorter side of the largest track: a vertical 1440x2560 reel is 1440 (sound track ignored)', async () => {
    const moov = box('moov', Buffer.concat([mvhd(1000, 960_000), box('trak', tkhd(0, 0)), box('trak', tkhd(1440, 2560))]));
    const file = Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('mdat', Buffer.alloc(2_000_000)), moov]);
    const s = server(file);
    expect(await probeFacts({ url: 'https://x.test/v.mp4', type: 'mp4' }, s)).toEqual({ durationSec: 960, height: 1440 });
  });

  it('a big moov at the front: the video track header past the first chunk is read by itself (a few hundred bytes)', async () => {
    // Sound track first with 300 KB of tables, then a vertical 405x720 video track (measured shape of a real site's files).
    const sound = box('trak', Buffer.concat([tkhd(0, 0), box('mdia', Buffer.alloc(300_000))]));
    const moov = box('moov', Buffer.concat([mvhd(1000, 61_000), sound, box('trak', Buffer.concat([tkhd(405, 720), box('mdia', Buffer.alloc(200_000))]))]));
    const file = Buffer.concat([box('ftyp', Buffer.from('isom0000')), moov, box('mdat', Buffer.alloc(100_000))]);
    const s = server(file);
    expect(await probeFacts({ url: 'https://x.test/v.mp4', type: 'mp4' }, s)).toEqual({ durationSec: 61, height: 405 });
    expect(s.reads).toBe(2);
    expect(s.bytes).toBeLessThan(64 * 1024 + 1024);
  });

  it('HLS: the multivariant playlist\'s largest RESOLUTION, by its shorter side', async () => {
    expect(hlsShortSide('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\na.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=2560x1440\nb.m3u8')).toBe(1440);
    expect(hlsShortSide('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=1080x1920\nb.m3u8')).toBe(1080);
    expect(hlsShortSide('#EXTM3U\n#EXTINF:3,\na.ts')).toBeUndefined();
    const d: ProbeDeps = {
      get: (u) => Promise.resolve({ status: 200, url: u, headers: {}, text: u.endsWith('master.m3u8') ? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=9,RESOLUTION=3840x2160\nhi/index.m3u8\n' : '#EXTM3U\n#EXTINF:30,\n1.ts\n' }),
      getBytes: () => Promise.reject(new Error('unused')),
    };
    expect(await probeFacts({ url: 'https://x.test/master.m3u8', type: 'hls' }, d)).toEqual({ durationSec: 30, height: 2160 });
  });
});
