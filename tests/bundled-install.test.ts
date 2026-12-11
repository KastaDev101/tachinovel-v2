/**
 * installBundled (src/core/bundled-install.ts), shared by the manga, anime and gallery services: sources whose file
 * left the app file are uninstalled; sources the user added are never touched. Fake files only.
 */
import { describe, expect, it } from 'vitest';
import { installBundled, readRetired, type BundledInstallDeps } from '../src/core/bundled-install.ts';

function harness(installedIds: string[]) {
  const sources = new Set(installedIds);
  const log: string[] = [];
  const deps = (items: [string, string][], stored: string | null, retired?: string[]): BundledInstallDeps => ({
    items,
    stored,
    ...(retired ? { retired } : {}),
    install: (f) => {
      const id = `${f.replace(/\.js$/, '').replace(/^gallery-/, '')}-media`;
      sources.add(id);
      return Promise.resolve(id);
    },
    uninstall: (f, info) => {
      for (const id of [...sources]) if (info.sourceId ? id === info.sourceId : info.legacy && id.startsWith(`${f.replace(/\.js$/, '').replace(/^gallery-/, '')}-`)) sources.delete(id);
      log.push(f);
      return Promise.resolve(true);
    },
    onError: () => undefined,
    now: 1,
  });
  return { sources, log, deps };
}

describe('installBundled', () => {
  it('a file that left the app file is uninstalled by the id it installed as; a user-added source stays', async () => {
    const h = harness(['own-media']);
    const first = await installBundled(h.deps([['gallery-site1.js', 'a'], ['gallery-site2.js', 'b']], null));
    expect([...h.sources].sort()).toEqual(['own-media', 'site1-media', 'site2-media']);
    const next = await installBundled(h.deps([['gallery-site1.js', 'a']], JSON.stringify(first.marker)));
    expect(next.removed).toBe(1);
    expect([...h.sources].sort()).toEqual(['own-media', 'site1-media']);
  });

  it('retired files are handled once, even with the same app file; later runs leave a hand-added copy alone', async () => {
    const h = harness(['site9-media', 'own-media']);
    const items: [string, string][] = [['gallery-site1.js', 'a']];
    const first = await installBundled(h.deps(items, null));
    // Same app file, now with a retired list: one more pass.
    const r = await installBundled(h.deps(items, JSON.stringify(first.marker), ['gallery-site9.js', 'gallery-site1.js']));
    expect(r.removed).toBe(1);
    expect(r.marker?.retired).toEqual(['gallery-site9.js']);
    expect([...h.sources].sort()).toEqual(['own-media', 'site1-media']);
    h.sources.add('site9-media');
    expect((await installBundled(h.deps(items, JSON.stringify(r.marker), ['gallery-site9.js']))).marker).toBeNull();
    const newer = await installBundled(h.deps([...items, ['gallery-site2.js', 'b']], JSON.stringify(r.marker), ['gallery-site9.js']));
    expect(newer.removed).toBe(0);
    expect(h.sources.has('site9-media')).toBe(true);
  });

  it('readRetired keeps plain file names only', () => {
    expect(readRetired((rel) => (rel === 'retired.json' ? JSON.stringify(['msite7.js', '../x.js', 3, 'a.aix.b64']) : null))).toEqual(['msite7.js', 'a.aix.b64']);
    expect(readRetired(() => '{nope')).toEqual([]);
    expect(readRetired(() => null)).toEqual([]);
  });
});
