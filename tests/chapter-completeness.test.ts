/**
 * Chapter and episode lists reach the app whole: no cap a long series hits, locked rows kept, rows with the same
 * number from different groups kept, long keys kept intact (fake adapters, no network).
 */
import { describe, expect, it } from 'vitest';
import { createJsAnimeSource } from '../src/core/anime/js/host.ts';
import { createJsMangaSource } from '../src/core/lazy/manga-host.ts';
import type { MediaHostDeps } from '../src/core/media/host.ts';

const offline = (): never => {
  throw new Error('offline');
};
const deps: MediaHostDeps = { get: () => Promise.reject(new Error('offline')), loadHtml: offline, wrapHtml: offline, aesCbcDecrypt: offline, log: () => undefined };

function mangaSource(chaptersJs: string) {
  return createJsMangaSource(
    `module.exports = { format: 'tachinovel-manga/1', create() { return {
      id: 'test.long-manga', name: 'Long', site: 'https://manga.test', version: '1.0', lang: 'en', adult: false,
      async popular() { return { items: [], hasNext: false }; }, async latest() { return { items: [], hasNext: false }; },
      async search() { return { items: [], hasNext: false }; }, async details(key) { return { key, title: 'T', genres: [], status: 'ongoing' }; },
      async chapters() { ${chaptersJs} },
      async pages() { return []; },
    }; } };`,
    deps,
  );
}

describe('manga chapter lists (JS adapters)', () => {
  const m = { key: 'k', title: 'K' };

  it('a 3,000-chapter list survives intact and in order', async () => {
    const src = mangaSource(`return Array.from({ length: 3000 }, (_, i) => ({ key: '/c/' + (3000 - i), name: 'Chapter ' + (3000 - i), number: 3000 - i }));`);
    const list = await src.getChapterList(m);
    expect(list).toHaveLength(3000);
    expect(list[0]).toMatchObject({ key: '/c/3000', number: 3000 });
    expect(list[2999]).toMatchObject({ key: '/c/1', number: 1 });
  });

  it('locked rows are kept (marked locked), not dropped', async () => {
    const src = mangaSource(`return Array.from({ length: 50 }, (_, i) => ({ key: '/c/' + (50 - i), name: 'Ch', number: 50 - i, locked: i < 10 }));`);
    const list = await src.getChapterList(m);
    expect(list).toHaveLength(50);
    expect(list.filter((c) => c.locked)).toHaveLength(10);
  });

  it('the same chapter number from different groups is kept; only identical keys collapse', async () => {
    const src = mangaSource(`return [
      { key: '/c/5-a', name: 'Ch 5', number: 5, scanlator: 'A' }, { key: '/c/5-b', name: 'Ch 5', number: 5, scanlator: 'B' },
      { key: '/c/5-a', name: 'Ch 5 again', number: 5 }, { key: '/c/4', name: 'Ch 4', number: 4 }];`);
    const list = await src.getChapterList(m);
    expect(list.map((c) => c.key)).toEqual(['/c/5-a', '/c/5-b', '/c/4']);
    expect(list.map((c) => c.scanlators?.[0])).toEqual(['A', 'B', undefined]);
  });

  it('long chapter keys are kept whole, so two keys that share a long start both stay', async () => {
    const src = mangaSource(`var base = '/c/' + 'x'.repeat(700); return [{ key: base + '/2', name: 'Ch 2', number: 2 }, { key: base + '/1', name: 'Ch 1', number: 1 }];`);
    const list = await src.getChapterList(m);
    expect(list).toHaveLength(2);
    expect(list[0]?.key.endsWith('/2')).toBe(true);
    expect(list[1]?.key.endsWith('/1')).toBe(true);
  });
});

describe('anime episode lists (JS adapters)', () => {
  it('a long series (6,000 episodes) is not cut', async () => {
    const src = createJsAnimeSource(
      `module.exports = { format: 'tachinovel-anime/1', create() { return {
        id: 'test.long-anime', name: 'Long', site: 'https://anime.test', version: '1.0',
        async catalogue() { return { items: [], hasNext: false }; }, async search() { return { items: [], hasNext: false }; },
        async details(key) { return { key, title: { romaji: 'T' } }; },
        async episodes() { return Array.from({ length: 6000 }, (_, i) => ({ number: 6000 - i })).concat([{ number: 7 }]); },
        async sources() { throw new Error('NOT_FOUND: x'); },
      }; } };`,
      deps,
    );
    const eps = await src.episodes('k');
    expect(eps).toHaveLength(6000);
    expect(eps[0]?.number).toBe(1);
    expect(eps[5999]?.number).toBe(6000);
  });
});
