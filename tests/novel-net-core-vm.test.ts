/**
 * The BUILT core (with the novel download pool + per-site request patches, tools/v1-novel-download-pool.ts) in a bare
 * JSC-like `vm` context: no setTimeout, queueMicrotask, AbortController or performance, only the native host API
 * (tests/helpers/native-mock.ts). Guards the CI 437 question "can a slot or a site hold keep the reader on its
 * skeleton?": the owner's chapter is sent at once and answers even while a download on the same site is held by a
 * 429 + Retry-After, and the held download still finishes afterwards (slots released, nothing stuck).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../tools/build.ts';
import { type CoreHarness, type Route, startCoreInVm } from './helpers/native-mock.ts';

const root = path.resolve(import.meta.dirname, '..');
const fx = (name: string): string => readFileSync(path.join(root, 'tests', 'fixtures', 'demo-site', name), 'utf8');
const SITE = 'https://novels.example.test/';

async function waitFor(fn: () => boolean, ms = 8000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('novel requests in the built core (bare JS context)', () => {
  let core: CoreHarness;
  let chapter2Calls = 0;
  const sent: { url: string; at: number }[] = [];

  beforeAll(async () => {
    const outDir = path.join(root, '.cache', 'test-www-novel-net');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir });
    const routes: Record<string, Route | (() => Route)> = {
      [`${SITE}novel/alpha`]: { body: fx('novel-alpha.html') },
      [`${SITE}novel/alpha/1`]: { body: fx('chapter-alpha-1.html') },
      // The site pushes back on the first download request: 429 + Retry-After 2 s, then answers.
      [`${SITE}novel/alpha/2`]: () =>
        ++chapter2Calls === 1
          ? { status: 429, headers: { 'retry-after': '2' }, body: 'slow down' }
          : { body: '<html><body><div id="content"><p>Chapter 2 - The Hall</p><p>The hall was long and very quiet tonight.</p></div></body></html>' },
    };
    core = startCoreInVm({
      wwwDir: outDir,
      routes,
      answers: [0, 0, 0],
      network: { latencyFor: (req) => (sent.push({ url: req.url, at: Date.now() }), 40) },
    });
    await waitFor(() => core.logs.some((l) => l.line.includes('ready')) || core.logs.some((l) => l.level === 'error'));
    await core.call('sources.install', { code: fx('spec.json') });
  }, 120_000);

  afterAll(() => core?.dispose());

  it('opens a chapter at once while a download on the same site waits out a 429', async () => {
    const novel = { pluginId: 'demo-library', novelPath: 'novel/alpha' };
    await core.call('novel.get', { pluginId: 'demo-library', path: 'novel/alpha' });
    await core.call('library.add', { pluginId: 'demo-library', path: 'novel/alpha' }).catch(() => undefined);

    await core.call('downloads.enqueue', { ...novel, chapterPaths: ['novel/alpha/2'] });
    await waitFor(() => chapter2Calls >= 1); // the download got its 429: the site is held for 2 s

    const asked = Date.now();
    const ch = await core.call<{ html: string }>('chapter.get', { ...novel, chapterPath: 'novel/alpha/1' });
    const took = Date.now() - asked;
    expect(ch.html).toContain('Nightmare Begins');
    // Sent and answered well inside the 2 s hold (40 ms simulated site + core work).
    const req = sent.find((s) => s.url === `${SITE}novel/alpha/1` && s.at >= asked);
    expect(req, 'the chapter request was never sent').toBeDefined();
    expect((req?.at ?? Infinity) - asked).toBeLessThan(500);
    expect(took).toBeLessThan(1500);
    expect(chapter2Calls).toBe(1); // the held download did not jump ahead of Retry-After

    // The held download still finishes (its slot and the site hold release): no stuck queue.
    await waitFor(() => chapter2Calls >= 2, 10_000);
    const firstRetry = sent.filter((s) => s.url === `${SITE}novel/alpha/2`)[1];
    const first429 = sent.find((s) => s.url === `${SITE}novel/alpha/2`);
    expect((firstRetry?.at ?? 0) - (first429?.at ?? 0)).toBeGreaterThanOrEqual(1900);

    // Screen-off downloads: the queue told native it had work while the download waited and ran, then that it was done.
    const novels = (): boolean[] => core.downloadActivity.filter((x) => x.kind === 'novels').map((x) => x.active);
    await waitFor(() => novels().at(-1) === false, 10_000);
    expect(novels()).toEqual([true, false]);
  }, 30_000);

  it('downloads.active passes a page queue to native on changes only and refuses unknown kinds', async () => {
    const before = core.downloadActivity.length;
    await core.call('downloads.active', { kind: 'gallery', active: true });
    await core.call('downloads.active', { kind: 'gallery', active: true }); // a repeat: not sent again
    await core.call('downloads.active', { kind: 'gallery', active: false });
    expect(core.downloadActivity.slice(before)).toEqual([
      { kind: 'gallery', active: true },
      { kind: 'gallery', active: false },
    ]);
    expect(await core.callRaw('downloads.active', { kind: 'videos', active: true })).toMatchObject({ ok: false, error: { code: 'INVALID_ARGS' } });
    expect(await core.callRaw('downloads.active', { kind: 'gallery' })).toMatchObject({ ok: false, error: { code: 'INVALID_ARGS' } });
    expect(core.downloadActivity).toHaveLength(before + 2);
  });
});
