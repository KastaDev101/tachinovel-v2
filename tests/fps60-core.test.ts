/**
 * Save Videos at 60 fps, wired end to end in the BUILT core (no page): a made-up video post (*.test, nothing real is
 * contacted) downloaded through the core's ERO queue with a stand-in native downloader (tests/helpers/mock-transfers.ts
 * with the 60 fps members). Proven here:
 *  - the setting is on by default and kept in media.prefs (the backup section copies that file);
 *  - a download measured at 30 fps gets a job by itself; the phone makes the copy; Downloads then reads 60 fps
 *    (made60), and media.fps60Status counts it done;
 *  - the setting off: a new 30 fps download gets no job; "Upgrade to 60 fps" (media.fps60Queue) still queues it;
 *  - a refusal the phone can't get past (HDR) lands in the download problems outbox as outcome 'fps60';
 *  - an app build without the native members answers "needs the next app build".
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MEDIA_FORMAT } from '../src/core/media/contract.ts';
import type { Fps60Status } from '../src/core/media/fps60.ts';
import { NEEDS_BUILD } from '../src/core/media/fps60.ts';
import { buildAll } from '../tools/build.ts';
import { mockTransfers } from './helpers/mock-transfers.ts';
import { type CoreHarness, startCoreInVm } from './helpers/native-mock.ts';

const root = path.resolve(import.meta.dirname, '..');
let www: string;

const MEDIA = `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) { return {
  id: 'f60', name: 'F60', site: 'https://f60.test', version: '1.0',
  async latest() { return { items: [], hasNext: false }; },
  async search() { return this.latest(); },
  async groups() { return { items: [], hasNext: false }; },
  async groupPosts() { return { items: [], hasNext: false }; },
  async post(id) { return { id, title: 'Clip ' + id, hasVideo: true, photos: [], videos: [{ ref: id }], groups: [] }; },
  async resolveVideo(ref) { return { url: 'https://cdn.f60.test/' + ref + '.mp4', type: 'mp4' }; },
}; } };`;

async function until<T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

interface Entry {
  id: string;
  files: { name: string; kind: string; fps?: number; made60?: boolean }[];
}

beforeAll(async () => {
  www = path.join(root, '.cache', 'test-www-fps60');
  await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
}, 180_000);

describe('Save Videos at 60 fps in the built core', () => {
  let h: CoreHarness;
  let m: ReturnType<typeof mockTransfers>;
  const download = async (pid: string): Promise<Entry> => {
    const id = `f60_${pid}`;
    await h.call('media.dlq.add', { posts: [{ id, sourceId: 'f60', post: { id: pid, title: `Clip ${pid}`, hasVideo: true } }] });
    return until(`${id} saved and measured`, async () => (await h.call<Entry[]>('media.downloads')).find((x) => x.id === id && x.files.some((f) => f.kind === 'video' && f.fps)));
  };
  beforeAll(async () => {
    m = mockTransfers({ fps60: true });
    h = startCoreInVm({ wwwDir: www, routes: {}, transfers: m.transfers, animeTransfers: m.animeTransfers });
    await h.call('media.add', { code: MEDIA });
    await h.call('media.dlq.wifi', { on: false });
  });
  afterAll(() => h?.dispose());

  it('is on by default and stored in media.prefs', async () => {
    expect(await h.call<{ saveAt60: boolean }>('media.prefs')).toMatchObject({ saveAt60: true });
    expect(await h.call<Fps60Status>('media.fps60Status')).toMatchObject({ available: true, supported: true, on: true });
  });

  it('Upgrade Saved Videos to 60 fps Automatically: on by default, in media.prefs, its summary in media.fps60Status, off and on again', async () => {
    expect(await h.call<{ autoUpgrade60: boolean }>('media.prefs')).toMatchObject({ autoUpgrade60: true });
    expect((await h.call<Fps60Status>('media.fps60Status')).auto).toMatchObject({ on: true, upgraded: 0, checking: false });
    await h.call('media.setPrefs', { autoUpgrade60: false });
    expect(await h.call<{ autoUpgrade60: boolean }>('media.prefs')).toMatchObject({ autoUpgrade60: false });
    expect((await h.call<Fps60Status>('media.fps60Status')).auto).toMatchObject({ on: false, wait: 'off' });
    await h.call('media.setPrefs', { autoUpgrade60: true });
    expect((await h.call<Fps60Status>('media.fps60Status')).auto).toMatchObject({ on: true });
  });

  it('a 30 fps download gets a job by itself; the copy is made and Downloads reads 60 (made on the phone)', async () => {
    const e = await download('a');
    const name = e.files.find((f) => f.kind === 'video')?.name ?? '';
    expect(name).toMatch(/^v01\./);
    const after = await until('60 fps after the copy', async () => (await h.call<Entry[]>('media.downloads')).find((x) => x.id === 'f60_a' && x.files.some((f) => f.fps === 60)));
    expect(after.files.find((f) => f.name === name)).toMatchObject({ fps: 60, made60: true });
    expect(m.control.converts).toContain(`f60_a/${name}`);
    expect(await h.call<Fps60Status>('media.fps60Status')).toMatchObject({ waiting: 0, done: 1, failed: 0 });
  });

  it('the setting off: no job for a new download; Upgrade to 60 fps still queues it', async () => {
    await h.call('media.setPrefs', { saveAt60: false });
    const e = await download('b');
    const name = e.files.find((f) => f.kind === 'video')?.name ?? '';
    await new Promise((r) => setTimeout(r, 300));
    expect(m.control.converts).not.toContain(`f60_b/${name}`);
    const r = await h.call<{ queued: number }>('media.fps60Queue', { items: [{ id: 'f60_b', name }] });
    expect(r.queued).toBe(1);
    await until('the tapped copy', () => Promise.resolve(m.control.converts.includes(`f60_b/${name}`)));
    await h.call('media.setPrefs', { saveAt60: true });
  });

  it('HDR: the job ends with its reason in the download problems (outcome fps60)', async () => {
    m.control.onConvert = () => ({ message: 'HDR videos are not converted', code: 'HDR' });
    await download('c');
    const problems = await until('a problem record', async () => {
      const out = await h.call<{ problems: { id: string; outcome: string; code: string }[] }>('media.dlq.drain');
      return out.problems.find((p) => p.id === 'f60_c') ?? null;
    });
    expect(problems).toMatchObject({ outcome: 'fps60', code: 'HDR' });
    m.control.onConvert = undefined;
  });
});

describe('an app build without the 60 fps members', () => {
  let h: CoreHarness;
  beforeAll(() => {
    const m = mockTransfers();
    h = startCoreInVm({ wwwDir: www, routes: {}, transfers: m.transfers, animeTransfers: m.animeTransfers });
  });
  afterAll(() => h?.dispose());

  it('says it needs the next app build and queues nothing', async () => {
    expect(await h.call<Fps60Status>('media.fps60Status')).toMatchObject({ available: false, supported: false, why: NEEDS_BUILD });
    await expect(h.call('media.fps60Queue', { items: [{ id: 'f60_a', name: 'v01.mp4' }] })).rejects.toThrow(NEEDS_BUILD);
  });
});
