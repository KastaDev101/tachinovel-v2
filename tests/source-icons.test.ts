/**
 * Source icons packed into the app file (src/core/bundled-icons.ts) and what a source avatar shows
 * (src/ui/shell/source-avatar.ts): the packed picture, else the source's own icon URL, else its letter. Fake icons only.
 */
import { describe, expect, it } from 'vitest';
import { parseBundledIcons, readBundledIcons, withBundledIcon } from '../src/core/bundled-icons.ts';
import { sourceAvatar } from '../src/ui/shell/source-avatar.ts';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAA=';

describe('packed source icons', () => {
  it('reads { version, icons } and a plain map; keeps only raster data URLs under sane ids', () => {
    const doc = {
      version: 1,
      icons: {
        'a-manga': PNG,
        'b.media': 'data:image/webp;base64,UklGRg==',
        svg: 'data:image/svg+xml;base64,PHN2Zz4=',
        http: 'https://example.test/icon.png',
        'bad id!': PNG,
        broken: 'data:image/png;base64,not base64 at all',
        number: 7,
        huge: `data:image/png;base64,${'A'.repeat(300 * 1024)}`,
      },
    };
    expect([...parseBundledIcons(JSON.stringify(doc)).keys()]).toEqual(['a-manga', 'b.media']);
    expect(parseBundledIcons(JSON.stringify({ 'a-manga': PNG })).get('a-manga')).toBe(PNG);
    for (const bad of [null, '', '{nope', '[1,2]', '"text"', 'null']) expect(parseBundledIcons(bad).size).toBe(0);
  });

  it('readBundledIcons reads <prefix>icons.json once through the section reader; a missing reader or a throw is empty', () => {
    const asked: string[] = [];
    const map = readBundledIcons((rel) => (asked.push(rel), rel === 'icons.json' ? JSON.stringify({ icons: { s1: PNG } }) : null));
    expect(asked).toEqual(['icons.json']);
    expect(map.get('s1')).toBe(PNG);
    expect(readBundledIcons(undefined).size).toBe(0);
    expect(
      readBundledIcons(() => {
        throw new Error('io');
      }).size,
    ).toBe(0);
  });

  it('the packed icon wins over the source URL; a source without one keeps its own', () => {
    const icons = new Map([['s1', PNG]]);
    expect(withBundledIcon({ id: 's1', icon: 'https://example.test/i.png' }, icons).icon).toBe(PNG);
    expect(withBundledIcon({ id: 's2', icon: 'https://example.test/i.png' }, icons).icon).toBe('https://example.test/i.png');
    expect(withBundledIcon({ id: 's3' }, icons)).toEqual({ id: 's3' });
  });
});

describe('source avatar', () => {
  it('shows the picture when there is one', () => {
    expect(sourceAvatar('Moon Scans', PNG)).toMatchObject({ pic: PNG, letter: 'M' });
  });

  it('falls back to the letter when the icon is missing or failed to load', () => {
    expect(sourceAvatar('moon scans', undefined)).toMatchObject({ pic: null, letter: 'M' });
    expect(sourceAvatar('Moon Scans', '')).toMatchObject({ pic: null });
    expect(sourceAvatar('Moon Scans', PNG, PNG)).toMatchObject({ pic: null, letter: 'M' });
    // A new icon after a failed one is tried again.
    expect(sourceAvatar('Moon Scans', 'https://example.test/new.png', PNG).pic).toBe('https://example.test/new.png');
    expect(sourceAvatar('   ', undefined).letter).toBe('?');
  });

  it('the letter badge colour is stable per name', () => {
    expect(sourceAvatar('Moon Scans', undefined).hue).toBe(sourceAvatar('Moon Scans', PNG).hue);
    expect(sourceAvatar('Moon Scans', undefined).hue).not.toBe(sourceAvatar('Sun Scans', undefined).hue);
  });
});

describe('packed icons on the page (audit M4)', () => {
  it('the list marks who has one; the page asks <section>.icons once and fills them in', async () => {
    const { markBundledIcon, iconsReply } = await import('../src/core/bundled-icons.ts');
    const { withPackedIcons, resetPackedIconsForTests } = await import('../src/ui/shell/packed-icons.ts');
    resetPackedIconsForTests();
    const icons = new Map([['s1', PNG]]);
    const list: { id: string; icon?: string; bundledIcon?: true }[] = [markBundledIcon({ id: 's1', icon: 'https://example.test/own.png' }, icons), markBundledIcon({ id: 's2' }, icons)];
    expect(list).toEqual([{ id: 's1', icon: 'https://example.test/own.png', bundledIcon: true }, { id: 's2' }]);
    const asked: string[] = [];
    const call = <T,>(method: string): Promise<T> => (asked.push(method), Promise.resolve(iconsReply(icons) as T));
    expect(await withPackedIcons(list, 'manga.icons', call)).toEqual([{ id: 's1', icon: PNG, bundledIcon: true }, { id: 's2' }]);
    await withPackedIcons(list, 'manga.icons', call);
    expect(asked).toEqual(['manga.icons']); // once per page load
    // Nothing marked: no call. A failed call keeps the own icon and is tried again next time.
    expect(await withPackedIcons([{ id: 's2' }], 'anime.icons', call)).toEqual([{ id: 's2' }]);
    expect(asked).toEqual(['manga.icons']);
    let fail = true;
    const flaky = <T,>(): Promise<T> => (fail ? Promise.reject(new Error('io')) : Promise.resolve(iconsReply(icons) as T));
    expect((await withPackedIcons(list, 'media.icons', flaky))[0]?.icon).toBe('https://example.test/own.png');
    fail = false;
    expect((await withPackedIcons(list, 'media.icons', flaky))[0]?.icon).toBe(PNG);
  });
});
