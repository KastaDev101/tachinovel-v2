import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { hlsSeconds, probeLength, type ProbeDeps } from '../src/core/media/probe.ts';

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
