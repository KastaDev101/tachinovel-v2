/**
 * Manhwa reader extras, the pure parts: Crop Borders' margin finder (crop.ts), the settings store and how a series'
 * settings resolve (reader-prefs.ts), and the extra tap layouts + invert (reader-logic.ts).
 */
import { describe, expect, it } from 'vitest';
import { isLight, scanKey, scanPixels } from '../src/ui/manga/crop.ts';
import { cleanOverrides, parseReaderStore, READER_DEFAULTS, resolveReader, withoutSeries, withSetting } from '../src/ui/manga/reader-prefs.ts';
import { noteShape, SHAPE_BOUNDS, SHAPE_KEEP, shapeEstimate, tapZone } from '../src/ui/manga/reader-logic.ts';
import { BACKUP_UI_KEYS } from '../src/core/backup/ui-keys.ts';

type RGB = [number, number, number];
/** A w × h image filled with `bg`, with a `fg` rectangle [x0, x1) × [y0, y1). */
function img(w: number, h: number, bg: RGB, fg: RGB, box: [number, number, number, number] | null): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const inside = box !== null && x >= box[0] && x < box[1] && y >= box[2] && y < box[3];
      const c = inside ? fg : bg;
      px.set([c[0], c[1], c[2], 255], (y * w + x) * 4);
    }
  return px;
}
const WHITE: RGB = [255, 255, 255];
const BLACK: RGB = [0, 0, 0];
const INK: RGB = [90, 60, 140];

describe('crop borders: scanPixels', () => {
  it('finds white margins on all four sides, keeping one sample on each cut side', () => {
    const r = scanPixels(img(100, 200, WHITE, INK, [10, 90, 20, 180]), 100, 200);
    expect(r.edge).toEqual(WHITE);
    expect(r.crop).not.toBeNull();
    const c = r.crop!;
    expect(c.l).toBeCloseTo(9 / 100);
    expect(c.r).toBeCloseTo(9 / 100);
    expect(c.t).toBeCloseTo(19 / 200);
    expect(c.b).toBeCloseTo(19 / 200);
  });

  it('finds black margins, uneven sides', () => {
    const c = scanPixels(img(120, 120, BLACK, WHITE, [30, 120, 0, 100]), 120, 120).crop!;
    expect(c.l).toBeCloseTo(29 / 120);
    expect(c.r).toBe(0);
    expect(c.t).toBe(0);
    expect(c.b).toBeCloseTo(19 / 120);
  });

  it('tolerates a few stray pixels (JPEG noise) in a margin row', () => {
    const px = img(100, 100, WHITE, INK, [10, 90, 10, 90]);
    // One dark speck in the top margin row: 1% of 100 is still margin.
    px.set([0, 0, 0, 255], (2 * 100 + 50) * 4);
    const c = scanPixels(px, 100, 100).crop!;
    expect(c.t).toBeCloseTo(9 / 100);
    // Near-white noise (within the tolerance of the edge colour) is margin too.
    const n = img(100, 100, [250, 250, 250], INK, [20, 80, 20, 80]);
    n.set([238, 241, 236, 255], (5 * 100 + 5) * 4);
    expect(scanPixels(n, 100, 100).crop?.l).toBeCloseTo(19 / 100);
  });

  it('leaves alone: no margins, coloured margins, blank pages, tiny cuts', () => {
    expect(scanPixels(img(50, 50, INK, WHITE, [0, 50, 0, 50]), 50, 50).crop).toBeNull();
    // A mid-grey or coloured frame isn't a white/black margin.
    expect(scanPixels(img(60, 60, [128, 128, 128], WHITE, [10, 50, 10, 50]), 60, 60).crop).toBeNull();
    expect(scanPixels(img(60, 60, [200, 40, 40], WHITE, [10, 50, 10, 50]), 60, 60).crop).toBeNull();
    // Blank (or almost blank) page: content under 30% of a side.
    expect(scanPixels(img(100, 100, WHITE, INK, null), 100, 100).crop).toBeNull();
    expect(scanPixels(img(100, 100, WHITE, INK, [45, 55, 10, 90]), 100, 100).crop).toBeNull();
    // A one-pixel frame: every cut under 1%.
    expect(scanPixels(img(200, 200, WHITE, INK, [1, 199, 1, 199]), 200, 200).crop).toBeNull();
  });

  it('the edge colour feeds the Auto background; light or dark', () => {
    expect(scanPixels(img(40, 40, [240, 230, 220], INK, [5, 35, 5, 35]), 40, 40).edge).toEqual([240, 230, 220]);
    expect(isLight([240, 230, 220])).toBe(true);
    expect(isLight([20, 20, 30])).toBe(false);
  });

  it('scanKey keeps short URLs and shortens data: URLs stably', () => {
    expect(scanKey('https://x/p1.jpg')).toBe('https://x/p1.jpg');
    const big = `data:image/png;base64,${'A'.repeat(5000)}B`;
    expect(scanKey(big).length).toBeLessThan(140);
    expect(scanKey(big)).toBe(scanKey(big));
    expect(scanKey(big)).not.toBe(scanKey(`${big}C`));
  });
});

describe('reader settings: store + resolution', () => {
  const prefs = { gap: false, tapZones: 'edges' as const };

  it('defaults when nothing is stored or it is broken', () => {
    expect(parseReaderStore(null)).toEqual({ defaults: {}, series: {} });
    expect(parseReaderStore('{nope')).toEqual({ defaults: {}, series: {} });
    expect(resolveReader(prefs, parseReaderStore(null), 's:1')).toEqual({ ...READER_DEFAULTS, gap: false, tapZones: 'edges' });
  });

  it('drops unknown and out-of-range values; empty series overrides vanish', () => {
    expect(cleanOverrides({ scale: 'zoom', sidePad: 30, autoSpeed: 5, bg: 'pink', crop: 'yes', tapZones: 'kindle', invertTaps: true, extra: 1 })).toEqual({ tapZones: 'kindle', invertTaps: true });
    expect(cleanOverrides({ sidePad: 12.4, autoSpeed: 155.6 })).toEqual({ sidePad: 12, autoSpeed: 156 });
    const s = parseReaderStore(JSON.stringify({ defaults: { scale: 'width', gap: true, tapZones: 'off' }, series: { 'a:1': { bg: 'white' }, 'b:2': { bg: 'nope' } } }));
    // Gap and tap zones' global default lives in prefs.ts, never in the defaults here.
    expect(s).toEqual({ defaults: { scale: 'width' }, series: { 'a:1': { bg: 'white' } } });
  });

  it('series overrides beat the global defaults, which beat the built-in ones (gap/tap zones from prefs)', () => {
    let st = withSetting(parseReaderStore(null), 'all', { scale: 'smart', crop: true, gap: true });
    expect(st.defaults).toEqual({ scale: 'smart', crop: true });
    st = withSetting(st, 's:1', { scale: 'width', gap: true, tapZones: 'lr' });
    const one = resolveReader({ gap: false, tapZones: 'edges' }, st, 's:1');
    expect(one).toMatchObject({ scale: 'width', crop: true, gap: true, tapZones: 'lr', bg: 'black' });
    const other = resolveReader({ gap: false, tapZones: 'kindle' }, st, 's:2');
    expect(other).toMatchObject({ scale: 'smart', crop: true, gap: false, tapZones: 'kindle' });
    // Round trip through storage.
    expect(parseReaderStore(JSON.stringify(st))).toEqual(st);
    expect(withoutSeries(st, 's:1').series).toEqual({});
    expect(withoutSeries(withSetting(st, 's:3', { bg: 'gray' })).series).toEqual({});
  });

  it('travels with backups (Manhwa section)', () => {
    expect(BACKUP_UI_KEYS.manga).toContain('tachinovel.v2.manga.reader');
    expect(BACKUP_UI_KEYS.manga).toContain('tachinovel.v2.manga.prefs');
  });
});

describe('tap layouts', () => {
  it('kindle: the top third is the menu; below it the left third goes back, the rest goes on', () => {
    expect(tapZone(0.5, 0.1, 'kindle', false)).toBe('menu');
    expect(tapZone(0.1, 0.6, 'kindle', false)).toBe('prev');
    expect(tapZone(0.5, 0.6, 'kindle', false)).toBe('next');
    expect(tapZone(0.9, 0.9, 'kindle', false)).toBe('next');
    // Right to left flips it.
    expect(tapZone(0.1, 0.6, 'kindle', true)).toBe('next');
  });

  it('edge: both side columns go on, the bottom middle goes back, whatever the direction', () => {
    expect(tapZone(0.1, 0.5, 'edge', false)).toBe('next');
    expect(tapZone(0.9, 0.5, 'edge', true)).toBe('next');
    expect(tapZone(0.5, 0.9, 'edge', false)).toBe('prev');
    expect(tapZone(0.5, 0.4, 'edge', false)).toBe('menu');
  });

  it('invert swaps back and on in every layout, never the menu', () => {
    expect(tapZone(0.9, 0.5, 'edges', false, true)).toBe('prev');
    expect(tapZone(0.1, 0.5, 'edges', false, true)).toBe('next');
    expect(tapZone(0.1, 0.5, 'edges', true, true)).toBe('prev');
    expect(tapZone(0.1, 0.5, 'edge', false, true)).toBe('prev');
    expect(tapZone(0.5, 0.5, 'lr', false, true)).toBe('menu');
    expect(tapZone(0.5, 0.5, 'off', false, true)).toBe('menu');
  });
});

describe('webtoon placeholders: the series page shape', () => {
  it('needs SHAPE_MIN measured pages, then gives their median height / width', () => {
    const m = new Map<string, number>();
    noteShape(m, 'c1:0', 800, 2400);
    noteShape(m, 'c1:1', 800, 1600);
    expect(shapeEstimate(m.values())).toBeUndefined();
    noteShape(m, 'c1:2', 800, 4000);
    expect(shapeEstimate(m.values())).toBe(3);
    noteShape(m, 'c1:3', 800, 3200);
    expect(shapeEstimate(m.values())).toBe(3.5);
  });
  it('a page measured again counts once; only the newest SHAPE_KEEP count; bad sizes are ignored', () => {
    const m = new Map<string, number>();
    for (let i = 0; i < 5; i++) noteShape(m, 'c1:0', 800, 8000);
    noteShape(m, 'c1:1', 0, 100);
    noteShape(m, 'c1:2', 800, 0);
    expect(m.size).toBe(1);
    for (let i = 0; i < SHAPE_KEEP + 10; i++) noteShape(m, `c2:${i}`, 100, 100 + i);
    expect(m.size).toBe(SHAPE_KEEP);
    expect(m.has('c1:0')).toBe(false);
    expect(m.has(`c2:${SHAPE_KEEP + 9}`)).toBe(true);
  });
  it('stays within sane bounds (a run of spreads or of very long strips)', () => {
    expect(shapeEstimate([0.1, 0.1, 0.2])).toBe(SHAPE_BOUNDS[0]);
    expect(shapeEstimate([40, 50, 60])).toBe(SHAPE_BOUNDS[1]);
    expect(shapeEstimate([Number.NaN, -1, 2, 2, 2])).toBe(2);
  });
});
