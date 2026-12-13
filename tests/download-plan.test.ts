/**
 * The download speed rules (src/core/download-plan.ts), the TS mirror of GalleryDownloadPlan.swift: every constant and
 * formula is pinned to the Swift text here, and the same cases run on CI against the Swift itself
 * (tests/swift/download-plan/main.swift, ci/download-plan-check.sh). Also the site budget the page's queues share out.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as P from '../src/core/download-plan.ts';

const root = path.resolve(import.meta.dirname, '..');
const swift = readFileSync(path.join(root, 'ios/App/App/Native/Shell/GalleryDownloadPlan.swift'), 'utf8').replace(/\r\n/g, '\n');
const swiftCheck = readFileSync(path.join(root, 'tests/swift/download-plan/main.swift'), 'utf8');
const mib = 1_048_576;

function swiftConst(name: string): number {
  const m = new RegExp(`static let ${name}(?:: Int64)? = ([\\d_]+)`).exec(swift);
  if (!m?.[1]) throw new Error(`no ${name} in GalleryDownloadPlan.swift`);
  return Number(m[1].replaceAll('_', ''));
}

describe('download plan (TS mirror of GalleryDownloadPlan.swift)', () => {
  it('every constant matches the Swift', () => {
    expect(swiftConst('maxConnections')).toBe(P.MAX_CONNECTIONS);
    expect(swiftConst('defaultConnections')).toBe(P.DEFAULT_CONNECTIONS);
    expect(swiftConst('probeBytes')).toBe(P.PROBE_BYTES);
    expect(swiftConst('minChunkBytes')).toBe(P.MIN_CHUNK_BYTES);
    expect(swiftConst('maxChunkBytes')).toBe(P.MAX_CHUNK_BYTES);
    expect(swiftConst('hlsHeldBytes')).toBe(P.HLS_HELD_BYTES);
    expect(swiftConst('maxGapMs')).toBe(P.MAX_GAP_MS);
  });

  it('the formulas are the Swift ones (text pinned)', () => {
    expect(swift).toContain('let fewest = (rest + maxChunkBytes - 1) / maxChunkBytes');
    expect(swift).toContain('let count = max(1, (fewest + conns - 1) / conns) * conns');
    expect(swift).toContain('return max(minChunkBytes, (rest + count - 1) / count)');
    expect(swift).toContain('for range in have.sorted(by: { $0.lowerBound < $1.lowerBound }) where range.lowerBound >= at && range.upperBound < total {');
    expect(swift).toContain('let size = chunkSize(gaps.reduce(0) { $0 + $1.1 - $1.0 + 1 }, connections: budget)');
    expect(swift).toContain('let piece = max(65_536, avgPiece > 0 ? avgPiece : 2_097_152)');
    expect(swift).toContain('return max(1, min(connections(budget), fits))');
    expect(swift).toContain('return max(0, lastStart + Double(gapMs) / 1000 - now)');
    expect(swift).toContain('".\\(name).r\\(total)_\\(range.lowerBound)-\\(range.upperBound).chunk"');
    expect(swift).toContain('if let last = out.last, last.upperBound + 1 == range.lowerBound {');
  });

  it('connections and gap clamp like the Swift', () => {
    expect([P.connections(undefined), P.connections(0), P.connections(99), P.connections(6), P.connections(Number.NaN)]).toEqual([4, 1, 8, 6, 4]);
    expect([P.gap(undefined), P.gap(-5), P.gap(120_000), P.gap(250)]).toEqual([0, 0, 60_000, 250]);
  });

  it('chunks: whole rounds over the connections, 1-32 MB; a fresh file and a resume', () => {
    // 6 connections: 10 MB = 6 chunks, 512 MB = 18 (3 rounds), 2 GB = 66 (11 rounds); a 3 MB rest: 1 MB chunks.
    expect([P.chunkSize(10 * mib, 6), P.chunkSize(512 * mib, 6), P.chunkSize(2048 * mib, 6), P.chunkSize(3 * mib, 6)]).toEqual([
      Math.ceil((10 * mib) / 6),
      Math.ceil((512 * mib) / 18),
      Math.ceil((2048 * mib) / 66),
      mib,
    ]);
    const total = 100 * mib + 123;
    const all = P.missing(total, [], 6);
    expect(all).toHaveLength(6);
    expect(all.at(-1)?.[1]).toBe(total - 1);
    expect(P.tiles(total, all)).toBe(true);
    expect(P.missing(total, [], 1)).toHaveLength(4); // one connection: 32 MB chunks at most
    for (const r of P.missing(2048 * mib, [], 8)) expect(r[1] - r[0] + 1).toBeLessThanOrEqual(P.MAX_CHUNK_BYTES);
    expect(P.missing(2048 * mib, [], 8).length % 8).toBe(0);
    const probe: P.ByteRange = [0, P.PROBE_BYTES - 1];
    const afterProbe = P.missing(total, [probe], 6);
    expect(afterProbe[0]?.[0]).toBe(P.PROBE_BYTES);
    expect(afterProbe).toHaveLength(6);
    expect(P.tiles(total, [...afterProbe, probe])).toBe(true);
    const saved: P.ByteRange[] = [
      [0, 4 * mib - 1],
      [8 * mib, 12 * mib - 1],
    ];
    const rest = P.missing(total, saved, 6);
    expect(rest[0]).toEqual([4 * mib, 8 * mib - 1]);
    expect(P.tiles(total, [...rest, ...saved])).toBe(true);
    expect(P.missing(total, [[0, total + 5]], 6)).toHaveLength(all.length);
    expect(P.missing(0, [], 6)).toEqual([]);
    expect(P.tiles(0, [])).toBe(false);
  });

  it('tiles: no overlap, no gap; merge joins touching ranges only', () => {
    expect(P.tiles(10, [[0, 4], [4, 9]])).toBe(false);
    expect(P.tiles(10, [[0, 4]])).toBe(false);
    expect(P.tiles(10, [[5, 9], [0, 4]])).toBe(true);
    expect(P.merge([[8, 9], [0, 3], [4, 7], [12, 15]])).toEqual([[0, 9], [12, 15]]);
  });

  it('Content-Range replies, Range headers and chunk file names', () => {
    expect(P.contentRange('bytes 0-1048575/73400320')).toEqual({ range: [0, 1_048_575], total: 73_400_320 });
    expect([P.contentRange('bytes */100'), P.contentRange('bytes 5-1/100'), P.contentRange('bytes 0-100/100'), P.contentRange(null)]).toEqual([null, null, null, null]);
    expect(P.contentRange(' Bytes 0-0/1 ')?.total).toBe(1);
    expect(P.rangeHeader([5, 9])).toBe('bytes=5-9');
    const name = P.chunkName('v01.mp4', 500, [100, 199]);
    expect(name).toBe('.v01.mp4.r500_100-199.chunk');
    expect(P.parseChunk(name, 'v01.mp4')).toEqual({ total: 500, range: [100, 199] });
    expect(P.parseChunk(name, 'v02.mp4')).toBeNull();
    expect(P.parseChunk('.v01.mp4.r500_300-200.chunk', 'v01.mp4')).toBeNull();
  });

  it('HLS window = the budget, bounded by 64 MB held; the gap wait', () => {
    expect(P.hlsWindow(6, 0)).toBe(6);
    expect(P.hlsWindow(99, mib)).toBe(8);
    expect(P.hlsWindow(8, 20 * mib)).toBe(3);
    expect(P.hlsWindow(8, 200 * mib)).toBe(1);
    expect(P.wait(0, 500, 10)).toBe(0);
    expect(P.wait(10, 0, 10)).toBe(0);
    expect(P.wait(10, 500, 10.2)).toBeCloseTo(0.3, 9);
    expect(P.wait(10, 500, 11)).toBe(0);
  });

  it('the Swift check runs the same cases', () => {
    for (const s of ['all.count == 6 && all.last?.upperBound == total - 1', 'Plan.hlsWindow(budget: 8, avgPiece: 20 * mib) == 3', 'Plan.merge([8 ... 9, 0 ... 3, 4 ... 7, 12 ... 15]) == [0 ... 9, 12 ... 15]', 'bytes 0-1048575/73400320'])
      expect(swiftCheck).toContain(s);
    const ci = readFileSync(path.join(root, '.github/workflows/ios.yml'), 'utf8');
    expect(ci).toContain('bash ci/download-plan-check.sh');
  });
});

describe('site budget', () => {
  it('a site gets at most 6 connections (a browser’s own), or its own lower limit', () => {
    expect(P.siteBudget(undefined)).toBe(6);
    expect(P.siteBudget(16)).toBe(6);
    expect(P.siteBudget(2)).toBe(2);
    expect(P.siteBudget(0)).toBe(6);
  });
});
