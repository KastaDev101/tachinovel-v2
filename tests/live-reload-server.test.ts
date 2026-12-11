/**
 * Live Reload's PC server (tools/live-reload/server.ts) on 127.0.0.1 only (never a LAN address: no firewall prompt):
 * the phone's requests with the pairing code get index.html and core.js; without it, or with a wrong one, nothing;
 * the manifest's hashes match the bytes served; a rebuild mid-download is refused; the long poll wakes on a new build.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LiveServer, makeSnapshot, readBuildDir, startLiveServer } from '../tools/live-reload/server.ts';
import { checkLiveFiles, type LiveManifest } from '../src/ui/native/live-reload-policy.ts';

const CODE = 'ABCDEFGH';
let dir = '';
let server: LiveServer;
let base = '';

const get = (p: string, code: string | null = CODE): Promise<Response> => fetch(`${base}${p}`, { headers: code === null ? {} : { 'X-Live-Token': code } });
const sha = (b: ArrayBuffer): string => createHash('sha256').update(Buffer.from(b)).digest('hex');

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'tn-live-'));
  mkdirSync(path.join(dir, 'core', 'lib'), { recursive: true });
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>TachiNovel</title>');
  writeFileSync(path.join(dir, 'core', 'core.js'), '__native.register(function(){});');
  writeFileSync(path.join(dir, 'core', 'lib', 'manga-host.js'), 'module.exports = {};');
  writeFileSync(path.join(dir, 'build-info.json'), '{"flavor":"personal"}');
  server = await startLiveServer({ token: CODE, hosts: ['127.0.0.1'], port: 0, name: 'test-pc', waitMs: 2_000 });
  base = server.urls[0] ?? '';
});

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Live Reload server', () => {
  it('binds the given address only, never every interface', async () => {
    expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    await expect(startLiveServer({ token: CODE, hosts: ['0.0.0.0'], port: 0 })).rejects.toThrow(/named addresses/);
  });

  it('answers ping with the code; says it is still building before the first build', async () => {
    const ping = await get('/live/ping');
    expect(ping.status).toBe(200);
    expect(await ping.json()).toMatchObject({ ok: true, name: 'test-pc', build: null });
    expect((await get('/live/manifest.json')).status).toBe(503);
  });

  it('serves index.html and core.js with the code, from the build it announces', async () => {
    server.publish(makeSnapshot(readBuildDir(dir)));
    const manifest = (await (await get('/live/manifest.json')).json()) as LiveManifest;
    expect(manifest.files.map((f) => f.path)).toEqual(['build-info.json', 'core/core.js', 'core/lib/manga-host.js', 'index.html']);
    const index = await get('/live/file/index.html');
    expect(index.status).toBe(200);
    expect(index.headers.get('content-type')).toContain('text/html');
    expect(index.headers.get('x-live-build')).toBe(manifest.build);
    expect(await index.text()).toContain('<title>TachiNovel</title>');
    const core = await get('/live/file/core/core.js');
    expect(core.status).toBe(200);
    expect(core.headers.get('content-type')).toContain('javascript');
    expect(await core.text()).toBe('__native.register(function(){});');
    // As the phone does it: download everything, check each file against the manifest.
    const got: Record<string, string> = {};
    for (const f of manifest.files) got[f.path] = sha(await (await get(`/live/file/${f.path}`)).arrayBuffer());
    expect(checkLiveFiles(manifest, got)).toEqual({ ok: true });
    // The code may also come as ?token= (header-less tools), normalized like the phone does.
    expect((await fetch(`${base}/live/file/index.html?token=abcd-efgh`)).status).toBe(200);
  });

  it('refuses without the code (401) and with a wrong one (403), for every route', async () => {
    for (const p of ['/live/ping', '/live/manifest.json', '/live/file/index.html', '/live/file/core/core.js', '/live/wait?since=x']) {
      expect((await get(p, null)).status, p).toBe(401);
      const wrong = await get(p, 'ABCDEFGJ');
      expect(wrong.status, p).toBe(403);
      expect(await wrong.text()).not.toContain('register');
    }
  });

  it('serves only files of the build: no traversal, no unknown paths', async () => {
    for (const p of ['/live/file/../package.json', '/live/file/%2e%2e%2fpackage.json', '/live/file/core%2f..%2findex.html', '/live/file/nope.js', '/index.html']) {
      expect((await get(p)).status, p).toBeGreaterThanOrEqual(400);
    }
  });

  it('a rebuild during a download makes the phone refuse the mix of builds', async () => {
    const before = (await (await get('/live/manifest.json')).json()) as LiveManifest;
    const got: Record<string, string> = {};
    got['index.html'] = sha(await (await get('/live/file/index.html')).arrayBuffer());
    // The PC rebuilds the core mid-download.
    writeFileSync(path.join(dir, 'core', 'core.js'), '__native.register(function(){ /* v2 */ });');
    server.publish(makeSnapshot(readBuildDir(dir)));
    for (const f of before.files.filter((x) => x.path !== 'index.html')) {
      const r = await get(`/live/file/${f.path}`);
      expect(r.headers.get('x-live-build')).not.toBe(before.build);
      got[f.path] = sha(await r.arrayBuffer());
    }
    const check = checkLiveFiles(before, got);
    expect(check.ok).toBe(false);
    expect(!check.ok && check.reason).toContain('core/core.js is from another build');
    const after = (await (await get('/live/manifest.json')).json()) as LiveManifest;
    expect(after.coreHash).not.toBe(before.coreHash);
    expect(after.uiHash).toBe(before.uiHash);
  });

  it('the long poll answers at once for an old build, and wakes when a new build is published', async () => {
    const now = server.current()?.manifest.build ?? '';
    expect(await (await get('/live/wait?since=old')).json()).toMatchObject({ build: now });
    const waiting = get(`/live/wait?since=${now}`).then((r) => r.json() as Promise<{ build: string }>);
    await new Promise((r) => setTimeout(r, 100));
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>TachiNovel v3</title>');
    const next = makeSnapshot(readBuildDir(dir));
    server.publish(next);
    expect((await waiting).build).toBe(next.manifest.build);
    // Nothing new: answers with the same build when the hold time ends.
    expect(((await (await get(`/live/wait?since=${next.manifest.build}`)).json()) as { build: string }).build).toBe(next.manifest.build);
  });

  it('locks a device out after 20 wrong codes, even with the right one, and says so', async () => {
    const locked = await startLiveServer({ token: CODE, hosts: ['127.0.0.1'], port: 0 });
    try {
      const url = `${locked.urls[0] ?? ''}/live/ping`;
      for (let i = 0; i < 20; i++) expect((await fetch(url, { headers: { 'X-Live-Token': 'WRONGWRG' } })).status).toBe(403);
      const r = await fetch(url, { headers: { 'X-Live-Token': CODE } });
      expect(r.status).toBe(429);
      expect(await r.text()).toContain('wait 10 minutes');
    } finally {
      await locked.close();
    }
  });
});
