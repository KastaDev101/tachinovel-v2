/**
 * HLS stream classes made locally with ffmpeg (tests/fixtures/media/hls/variants: MPEG-TS, fMP4, AES-128, byte
 * ranges in one file, a separate sound rendition, a two-rung ladder, HEVC tagged hev1 / hvc1). No site is contacted.
 *  - The core's probe (src/core/media/probe.ts: length + resolution read from the playlist) reads every class.
 *  - A TS mirror of the Swift media-playlist parse (GalleryHLSPlaylist.swift, pinned to its text) gives each class
 *    the route GalleryHLSTask takes: TS remux, fMP4 join (init section first), byte-range pieces (AES-128 pieces
 *    decrypted on the way in), PROTECTED (real DRM) or UNSUPPORTED (SAMPLE-AES).
 *  - The hev1 → hvc1 rename (RetagPatch, used now on joined fMP4 copies) turns the hev1 init section into the hvc1
 *    one except for hvcC's array_completeness bits.
 * What only the phone proves: that AVFoundation opens and plays the saved copy (GalleryPlayable.probe).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { probeFacts, type ProbeDeps } from '../src/core/media/probe.ts';

const root = path.resolve(import.meta.dirname, '..');
const dir = path.join(root, 'tests', 'fixtures', 'media', 'hls', 'variants');
const swift = readFileSync(path.join(root, 'ios/App/App/Native/Shell/GalleryHLSPlaylist.swift'), 'utf8').replace(/\r\n/g, '\n');
const hlsSwift = readFileSync(path.join(root, 'ios/App/App/Native/Shell/GalleryHLS.swift'), 'utf8').replace(/\r\n/g, '\n');
const keySwift = readFileSync(path.join(root, 'ios/App/App/Native/Shell/GalleryHLSKey.swift'), 'utf8').replace(/\r\n/g, '\n');
const text = (p: string): string => readFileSync(path.join(dir, p), 'utf8');
const BASE = 'https://cdn.example.test/';

/** Serves the fixture folder as https://cdn.example.test/… (text only: the probe never reads pieces of a stream). */
const deps: ProbeDeps = {
  get: (url) => Promise.resolve({ status: 200, url, headers: {}, text: text(url.slice(BASE.length)) }),
  getBytes: () => Promise.reject(new Error('the probe must not read stream bytes')),
};

interface Piece {
  uri: string;
  range?: { length: number; offset: number };
}
/** Mirror of HLSPlaylist.media (GalleryHLSPlaylist.swift). */
function media(t: string): { segments: Piece[]; map?: Piece; keyMethods: Set<string>; drmOnly: boolean; ended: boolean; duration: number } {
  const out = { segments: [] as Piece[], map: undefined as Piece | undefined, keyMethods: new Set<string>(), drmOnly: false, ended: false, duration: 0 };
  let duration: number | undefined;
  let range: Piece['range'];
  let lastEnd = 0;
  for (const line of t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    if (line.startsWith('#EXTINF:')) duration = Number(line.slice(8).split(',')[0]) || 0;
    else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const [len, off] = line.slice(17).split('@');
      range = { length: Number(len), offset: off === undefined ? lastEnd : Number(off) };
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const method = (/METHOD=([^,]+)/.exec(line)?.[1] ?? 'NONE').toUpperCase();
      const format = /KEYFORMAT="([^"]+)"/.exec(line)?.[1] ?? 'identity';
      out.keyMethods.add(method);
      // GalleryHLSKey.swift HLSKeyState: a key with a non-identity KEYFORMAT is real DRM (refused, never worked around).
      if (method !== 'NONE' && format !== 'identity') out.drmOnly = true;
    }
    else if (line.startsWith('#EXT-X-MAP:')) out.map ??= { uri: /URI="([^"]+)"/.exec(line)?.[1] ?? '' };
    else if (line.startsWith('#EXT-X-ENDLIST') || line === '#EXT-X-PLAYLIST-TYPE:VOD') out.ended = true;
    else if (!line.startsWith('#')) {
      out.segments.push({ uri: line, ...(range ? { range } : {}) });
      out.duration += duration ?? 0;
      if (range) lastEnd = range.offset + range.length;
      duration = undefined;
      range = undefined;
    }
  }
  return out;
}
/** The route GalleryHLSTask takes for a media playlist (GalleryHLS.swift + HLSKeyRing.check): AES-128 pieces are decrypted on the way in. */
function route(t: string): 'PROTECTED' | 'UNSUPPORTED' | 'fmp4-join' | 'ts-remux' {
  const m = media(t);
  if (m.drmOnly) return 'PROTECTED';
  if ([...m.keyMethods].some((x) => x.startsWith('SAMPLE-AES'))) return 'UNSUPPORTED';
  return m.map ? 'fmp4-join' : 'ts-remux';
}

describe('the mirror matches the Swift text', () => {
  it('media playlist: EXTINF, BYTERANGE with and without @offset, KEY methods, one MAP, the end marker', () => {
    expect(swift).toContain('let value = line.dropFirst("#EXTINF:".count).prefix { $0 != "," }');
    expect(swift).toContain('let offset = parts.count > 1 ? Int64(parts[1].trimmingCharacters(in: .whitespaces)) : previousEnd');
    expect(swift).toContain('} else if line.hasPrefix("#EXT-X-KEY:") || line.hasPrefix("#EXT-X-MEDIA-SEQUENCE:") {\n                try out.keys.read(line, base: base)');
    expect(swift).toContain('if out.map == nil {\n                    out.map = out.keys.stamp(url, range: a["BYTERANGE"].flatMap { byteRange($0, previousEnd: 0) }, index: out.segments.count)');
    expect(swift).toContain('} else if line.hasPrefix("#EXT-X-ENDLIST") || line == "#EXT-X-PLAYLIST-TYPE:VOD" {');
    expect(swift).toContain('if let range { lastEnd = range.offset + range.length }');
    expect(hlsSwift).toContain('try keyRing.check(media)');
    expect(keySwift).toContain('if identity == nil, !drm.isEmpty { drmOnly = true }');
  });
});

describe('ffmpeg stream classes', () => {
  it('the core probe reads length and size from every class (never the pieces)', async () => {
    const cases: [string, { durationSec?: number; height?: number }][] = [
      ['ts/index.m3u8', { durationSec: 6 }],
      ['fmp4/index.m3u8', { durationSec: 6 }],
      ['aes/index.m3u8', { durationSec: 6 }],
      ['br/index.m3u8', { durationSec: 6 }],
      ['hev1/index.m3u8', { durationSec: 6 }],
      ['sep/master.m3u8', { durationSec: 6, height: 360 }],
      ['ladder/master.m3u8', { durationSec: 6, height: 360 }],
    ];
    for (const [p, want] of cases) expect(await probeFacts({ url: BASE + p, type: 'hls' }, deps), p).toEqual(want);
  });

  it('each class gets its route: TS remux, fMP4 join with the init section, byte-range pieces, AES-128 decrypted, DRM refused', () => {
    expect(route(text('ts/index.m3u8'))).toBe('ts-remux');
    expect(route(text('fmp4/index.m3u8'))).toBe('fmp4-join');
    expect(media(text('fmp4/index.m3u8')).map?.uri).toBe('init.mp4');
    expect(route(text('hev1/index.m3u8'))).toBe('fmp4-join');
    expect(route(text('sep/v0.m3u8'))).toBe('fmp4-join');
    expect(route(text('sep/v1.m3u8'))).toBe('fmp4-join');
    expect(route(text('aes/index.m3u8'))).toBe('ts-remux');
    expect(media(text('aes/index.m3u8')).keyMethods.has('AES-128')).toBe(true);
    const fairplay = text('aes/index.m3u8').replace('METHOD=AES-128,URI="enc.key"', 'METHOD=SAMPLE-AES,URI="skd://x",KEYFORMAT="com.apple.streamingkeydelivery"');
    expect(route(fairplay)).toBe('PROTECTED');
    expect(route(text('aes/index.m3u8').replace('METHOD=AES-128', 'METHOD=SAMPLE-AES'))).toBe('UNSUPPORTED');
    const br = media(text('br/index.m3u8'));
    expect(route(text('br/index.m3u8'))).toBe('ts-remux');
    expect(br.segments.map((s) => s.uri)).toEqual(['index.ts', 'index.ts', 'index.ts']);
    // the pieces tile the one file end to end
    const ranges = br.segments.map((s) => s.range);
    expect(ranges.every(Boolean)).toBe(true);
    for (let i = 1; i < ranges.length; i++) expect(ranges[i]?.offset).toBe((ranges[i - 1]?.offset ?? 0) + (ranges[i - 1]?.length ?? 0));
    for (const p of ['ts/index.m3u8', 'fmp4/index.m3u8', 'br/index.m3u8', 'sep/v0.m3u8']) {
      const m = media(text(p));
      expect(m.ended, p).toBe(true);
      expect(Math.round(m.duration), p).toBe(6);
    }
  });

  it('hev1 → hvc1 (RetagPatch.apply) gives the hvc1 init section, apart from hvcC array_completeness', () => {
    const hev1 = readFileSync(path.join(dir, 'hev1', 'init.mp4'));
    const hvc1 = readFileSync(path.join(dir, 'hev1', 'init-hvc1.mp4'));
    const patched = Buffer.from(hev1);
    // Mirror of RetagPatch.apply: a 'hev1' within 64 bytes after an 'stsd' becomes 'hvc1'.
    let hits = 0;
    for (let p = patched.indexOf('stsd'); p >= 0; p = patched.indexOf('stsd', p + 1)) {
      for (let j = p + 4; j <= Math.min(patched.length - 4, p + 4 + 64); j++) {
        if (patched.toString('latin1', j, j + 4) === 'hev1') {
          patched.write('hvc1', j, 'latin1');
          hits++;
        }
      }
    }
    expect(hits).toBe(1);
    const differ: number[] = [];
    for (let i = 0; i < hvc1.length; i++) if (patched[i] !== hvc1[i]) differ.push(i);
    // what is left: the 3 parameter-set arrays' completeness flag (0x80), which ffmpeg sets only for hvc1
    expect(differ.length).toBe(3);
    for (const i of differ) expect(((patched[i] as number) ^ (hvc1[i] as number)) & 0xff).toBe(0x80);
    expect(hlsSwift).toContain('if ((try? RetagPatch.patchMP4File(at: part)) ?? 0) > 0 { kind = "hls-fmp4, hev1 renamed hvc1" }');
  });
});
