/**
 * Private web updates from the owner's PC (src/core/ota/lan.ts, ota.ts checkLan/applyNow, lan-poller.ts,
 * tools/ota-lan.ts): the LAN key is trusted only for the LAN source and the GitHub key never there; plain http only to
 * private hosts and only for the LAN source; the pack must sit next to its manifest; the newest bundle wins across both
 * sources and nothing is downgraded; the same code is never "updated" to; a bundle switched in while the app ran that
 * failed comes back as bad with the bundle before it still staged; the publish tool carries the private files and signs.
 */
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NativeHost } from '../src/core/native-api.ts';
import { isPrivateLanIPv4, lanSourceLabel, lanSourceProblem, PACK_ID_FILE, readPackedPrivateId, resolveLanPackUrl } from '../src/core/ota/lan.ts';
import { createLanPoller } from '../src/core/ota/lan-poller.ts';
import { type Manifest, MANIFEST_URL, Ota, parsePack } from '../src/core/ota/ota.ts';
import { OTA_LAN_PUBLIC_KEY, OTA_PUBLIC_KEY } from '../src/core/ota/public-key.ts';
import { generate } from '../tools/ota-keygen.ts';
import { loadLanKey, makeLanUpdate, privateFiles, privateFingerprint, writeLanUpdate } from '../tools/ota-lan.ts';
import { buildUpdate, signManifest } from '../tools/ota-pack.ts';
import { startCoreInVm } from './helpers/native-mock.ts';
import { buildAll } from '../tools/build.ts';

const root = path.resolve(import.meta.dirname, '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'tn2-ota-lan-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const LAN = 'http://192.168.1.22:5175/0123456789abcdef0123456789abcdef/ota/manifest.json';
const LAN_DIR = 'http://192.168.1.22:5175/0123456789abcdef0123456789abcdef/ota/';
const GH_BASE = 'https://github.com/KastaDev101/tachinovel-v2/releases/download/ota';
const RUNNING = '2026-10-06T10:00:00.000Z';
const ghKey = generate();
const lanKey = generate();

let n = 0;
function www(name: string, builtAt: string, sourceId?: string): string {
  const dir = path.join(tmp, `www-${name}`);
  mkdirSync(path.join(dir, 'core'), { recursive: true });
  writeFileSync(path.join(dir, 'index.html'), `<!doctype html><title>${name}</title>`);
  writeFileSync(path.join(dir, 'core', 'core.js'), `/* core ${name} */`);
  writeFileSync(path.join(dir, 'build-info.json'), JSON.stringify({ version: '2.0.1', hash: `h${name}`, time: builtAt, flavor: 'personal', ...(sourceId ? { sourceId } : {}) }));
  return dir;
}

type Routes = Map<string, { status: number; body: string; headers?: Record<string, string> }>;

function setup(o: { routes: Routes; webBundle?: string | null; local?: string; sourceId?: string; privateId?: string; builtAt?: string; apply?: (id: string) => string }) {
  const local = o.local ?? path.join(tmp, `local-${++n}`);
  mkdirSync(local, { recursive: true });
  const requests: { url: string; headers?: Record<string, string> }[] = [];
  const applied: string[] = [];
  const host = {
    info: { webBundle: o.webBundle ?? null },
    ui: o.apply
      ? {
          applyWebUpdate: (id: string) => {
            applied.push(id);
            return o.apply?.(id) ?? '';
          },
        }
      : {},
    fs: {
      readText: (p: string) => (existsSync(p) && statSync(p).isFile() ? readFileSync(p, 'utf8') : null),
      writeText: (p: string, t: string) => writeFileSync(p, t),
      exists: (p: string) => existsSync(p),
      remove: (p: string) => rmSync(p, { recursive: true, force: true }),
      move: (a: string, b: string) => renameSync(a, b),
      mkdirp: (p: string) => void mkdirSync(p, { recursive: true }),
      list: (p: string) => readdirSync(p),
    },
    crypto: {
      sha256Hex: (t: string) => createHash('sha256').update(t, 'utf8').digest('hex'),
      verifyEd25519(pub: string, msg: string, sig: string) {
        try {
          const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(pub, 'base64')]);
          return verifySignature(null, Buffer.from(msg, 'utf8'), createPublicKey({ key: der, format: 'der', type: 'spki' }), Buffer.from(sig, 'base64'));
        } catch {
          return false;
        }
      },
    },
  } as unknown as NativeHost;
  const platform = {
    http: {
      request: (req: { url: string; headers?: Record<string, string> }) => {
        requests.push(req);
        const r = o.routes.get(req.url) ?? { status: 404, body: 'not found' };
        return Promise.resolve({ url: req.url, status: r.status, headers: r.headers ?? {}, body: r.body });
      },
    },
    local: { absolute: (p: string) => path.join(local, p).split(path.sep).join('/') },
    log: () => undefined,
  } as unknown as ConstructorParameters<typeof Ota>[1];
  const ota = new Ota(host, platform, {
    flavor: 'personal',
    version: '2.0.0',
    builtAt: o.builtAt ?? RUNNING,
    now: Date.now(),
    publicKey: ghKey.publicRawBase64,
    lanPublicKey: lanKey.publicRawBase64,
    ...(o.sourceId ? { sourceId: o.sourceId } : {}),
    ...(o.privateId ? { privateId: o.privateId } : {}),
  });
  return { ota, local, requests, applied };
}

/** A PC update (relative pack name, LAN key) at LAN_DIR. */
function lanUpdate(name: string, builtAt: string, o: { key?: { privatePem: string; publicRawBase64: string }; extra?: Record<string, string>; privateId?: string; sourceId?: string } = {}) {
  const k = o.key ?? lanKey;
  return makeLanUpdate({ www: www(name, builtAt, o.sourceId), extra: o.extra ?? {}, privateId: o.privateId ?? 'p0', privateKeyPem: k.privatePem, appKey: k.publicRawBase64 });
}

function lanRoutes(u: { manifest: Manifest; pack: string; packName: string }, routes: Routes = new Map()): Routes {
  routes.set(LAN, { status: 200, body: JSON.stringify(u.manifest) });
  routes.set(LAN_DIR + u.packName, { status: 200, body: u.pack });
  return routes;
}

function ghRoutes(u: { manifest: Manifest; pack: string; packName: string }, routes: Routes = new Map()): Routes {
  routes.set(MANIFEST_URL, { status: 200, body: JSON.stringify(u.manifest) });
  routes.set(`${GH_BASE}/${u.packName}`, { status: 200, body: u.pack });
  return routes;
}

const ghUpdate = (name: string, builtAt: string, key = ghKey.privatePem) =>
  buildUpdate({ www: www(name, builtAt), version: '2.0.1', build: name, baseUrl: GH_BASE, privateKeyPem: key });

describe('LAN source rules', () => {
  it('accepts only private IPv4 hosts', () => {
    for (const ip of ['192.168.1.22', '10.0.0.5', '172.16.0.1', '172.31.255.254']) expect(isPrivateLanIPv4(ip)).toBe(true);
    for (const ip of ['8.8.8.8', '172.15.0.1', '172.32.0.1', '169.254.1.1', '127.0.0.1', '192.168.01.2', '192.168.1', 'example.com', '192.168.1.256']) {
      expect(isPrivateLanIPv4(ip)).toBe(false);
    }
  });

  it('a source is a plain manifest URL on a home-network host', () => {
    expect(lanSourceProblem(LAN)).toBeNull();
    expect(lanSourceProblem('https://10.0.0.2/x/ota/manifest.json')).toBeNull();
    expect(lanSourceProblem('http://8.8.8.8:5175/s/ota/manifest.json')).toMatch(/home-network/);
    expect(lanSourceProblem('http://evil.example/s/ota/manifest.json')).toMatch(/home-network/);
    expect(lanSourceProblem('http://user@192.168.1.2/ota/manifest.json')).toMatch(/plain/);
    expect(lanSourceProblem('http://192.168.1.2/ota/manifest.json?x=1')).toMatch(/plain/);
    expect(lanSourceProblem('http://192.168.1.2/ota/../manifest.json')).toMatch(/plain/);
    expect(lanSourceProblem('ftp://192.168.1.2/ota/manifest.json')).toMatch(/plain/);
    expect(lanSourceProblem('http://192.168.1.2/ota/other.json')).toMatch(/manifest/);
    expect(lanSourceLabel(LAN)).toBe('192.168.1.22'); // never the secret path
  });

  it('the pack must be next to its manifest or on its origin', () => {
    expect(resolveLanPackUrl(LAN, 'web-pc-1.json')).toBe(`${LAN_DIR}web-pc-1.json`);
    expect(resolveLanPackUrl(LAN, 'http://192.168.1.22:5175/other/web.json')).toBe('http://192.168.1.22:5175/other/web.json');
    expect(resolveLanPackUrl(LAN, 'http://192.168.1.23:5175/x/web.json')).toBeNull();
    expect(resolveLanPackUrl(LAN, 'http://192.168.1.22:5176/x/web.json')).toBeNull();
    expect(resolveLanPackUrl(LAN, 'https://192.168.1.22:5175/x/web.json')).toBeNull();
    expect(resolveLanPackUrl(LAN, 'https://evil.example/web.json')).toBeNull();
    expect(resolveLanPackUrl(LAN, '../web.json')).toBeNull();
    expect(resolveLanPackUrl(LAN, '..')).toBeNull();
  });

  it('the committed LAN key is its own key, not the GitHub one', () => {
    expect(OTA_LAN_PUBLIC_KEY).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(OTA_LAN_PUBLIC_KEY).not.toBe(OTA_PUBLIC_KEY);
  });
});

describe('LAN source: staging', () => {
  it('is off until a source is saved; the source lives in ota/lan.json only', async () => {
    const { ota, local } = setup({ routes: new Map() });
    expect(ota.lanConfigured).toBe(false);
    expect((await ota.checkLan({ now: Date.now() })).status).toBe('not-configured');
    expect(() => ota.setLanSource('http://8.8.8.8/ota/manifest.json')).toThrow(/home-network/);
    ota.setLanSource(LAN);
    expect(ota.lanConfigured).toBe(true);
    expect(JSON.parse(readFileSync(path.join(local, 'ota', 'lan.json'), 'utf8'))).toEqual({ version: 1, url: LAN });
    expect(ota.status().lan).toMatchObject({ on: true, pc: '192.168.1.22' });
    expect(JSON.stringify(ota.status())).not.toContain('0123456789abcdef'); // the secret path is never shown
    ota.clearLanSource();
    expect(ota.lanConfigured).toBe(false);
  });

  it('stages a PC update signed with the LAN key over plain http, with the pack next to the manifest', async () => {
    const u = lanUpdate('pc1', '2026-10-07T10:00:00.000Z', { extra: { 'manga-sources/index.json': '["a.js"]', 'manga-sources/a.js': '/* a */' } });
    const { ota, local, requests } = setup({ routes: lanRoutes(u) });
    ota.setLanSource(LAN);
    const r = await ota.checkLan({ now: Date.now() });
    expect(r).toMatchObject({ status: 'staged' });
    expect(ota.status().active).toMatchObject({ id: u.manifest.id, source: 'lan' });
    expect(readFileSync(path.join(local, 'ota', 'bundles', u.manifest.id, 'manga-sources', 'a.js'), 'utf8')).toBe('/* a */');
    expect(requests.map((q) => q.url)).toEqual([LAN, LAN_DIR + u.packName]);
    expect(requests[0]?.headers).toMatchObject({ 'Cache-Control': 'no-cache' });
    expect(ota.pending()?.id).toBe(u.manifest.id);
  });

  it('sends the ETag back and treats 304 as up to date', async () => {
    const u = lanUpdate('pc-etag', '2026-10-01T10:00:00.000Z'); // older than running: nothing to stage
    const routes = lanRoutes(u);
    routes.set(LAN, { status: 200, body: JSON.stringify(u.manifest), headers: { etag: '"m1"' } });
    const { ota, requests } = setup({ routes });
    ota.setLanSource(LAN);
    expect((await ota.checkLan({ now: Date.now() })).status).toBe('up-to-date');
    routes.set(LAN, { status: 304, body: '' });
    expect((await ota.checkLan({ now: Date.now() })).status).toBe('up-to-date');
    expect(requests[1]?.headers?.['If-None-Match']).toBe('"m1"');
  });

  it('never trusts the GitHub key on the LAN source, or the LAN key on GitHub', async () => {
    const ghSignedLan = lanUpdate('pc-gh-key', '2026-10-07T10:00:00.000Z', { key: ghKey });
    const a = setup({ routes: lanRoutes(ghSignedLan) });
    a.ota.setLanSource(LAN);
    expect((await a.ota.checkLan({ now: Date.now() })).message).toMatch(/signature/);
    expect(a.ota.status().active).toBeNull();

    const lanSignedGh = ghUpdate('gh-lan-key', '2026-10-07T10:00:00.000Z', lanKey.privatePem);
    const b = setup({ routes: ghRoutes(lanSignedGh) });
    expect((await b.ota.check({ force: true, now: Date.now() })).message).toMatch(/signature/);
    expect(b.ota.status().active).toBeNull();
  });

  it('refuses a pack on another host or port, and plain http for the GitHub source', async () => {
    const base = lanUpdate('pc-cross', '2026-10-07T10:00:00.000Z');
    const { signature: _s, ...rest } = base.manifest;
    for (const url of ['http://192.168.1.99:5175/x/web.json', 'http://192.168.1.22:9999/x/web.json', 'https://evil.example/web.json']) {
      const manifest = signManifest({ ...rest, pack: { ...rest.pack, url } }, lanKey.privatePem);
      const routes: Routes = new Map([[LAN, { status: 200, body: JSON.stringify(manifest) }], [url, { status: 200, body: base.pack }]]);
      const { ota, requests } = setup({ routes });
      ota.setLanSource(LAN);
      expect((await ota.checkLan({ now: Date.now() })).message).toMatch(/pack reference/);
      expect(requests.map((q) => q.url)).toEqual([LAN]);
    }
    const gh = ghUpdate('gh-http', '2026-10-07T10:00:00.000Z');
    const { signature: _g, ...ghRest } = gh.manifest;
    const httpManifest = signManifest({ ...ghRest, pack: { ...ghRest.pack, url: `http://192.168.1.22/${gh.packName}` } }, ghKey.privatePem);
    const { ota } = setup({ routes: new Map([[MANIFEST_URL, { status: 200, body: JSON.stringify(httpManifest) }]]) });
    expect((await ota.check({ force: true, now: Date.now() })).message).toMatch(/pack reference/);
  });

  it('a pack that does not match its signed checksum is refused', async () => {
    const u = lanUpdate('pc-sum', '2026-10-07T10:00:00.000Z');
    const routes = lanRoutes(u);
    routes.set(LAN_DIR + u.packName, { status: 200, body: u.pack.replace('core pc-sum', 'evil') });
    const { ota } = setup({ routes });
    ota.setLanSource(LAN);
    expect((await ota.checkLan({ now: Date.now() })).message).toMatch(/checksum/);
    expect(ota.status().active).toBeNull();
  });

  it('fails quietly when the PC is not there (away from home)', async () => {
    const { ota, local } = setup({ routes: new Map() });
    ota.setLanSource(LAN);
    // 404 = PC on, nothing published; a thrown request = not reachable.
    expect((await ota.checkLan({ now: Date.now() })).status).toBe('up-to-date');
    const lan = JSON.parse(readFileSync(path.join(local, 'ota', 'lan.json'), 'utf8')) as { lastOk?: number };
    expect(lan.lastOk).toBeGreaterThan(0);
  });
});

describe('newest wins across GitHub and the PC; never a downgrade', () => {
  it('a GitHub bundle older than the staged PC one is not taken, a newer one is', async () => {
    const pc = lanUpdate('pc-n1', '2026-10-08T10:00:00.000Z');
    const routes = lanRoutes(pc);
    ghRoutes(ghUpdate('gh-old', '2026-10-07T10:00:00.000Z'), routes);
    const { ota } = setup({ routes });
    ota.setLanSource(LAN);
    expect((await ota.checkLan({ now: Date.now() })).status).toBe('staged');
    expect((await ota.check({ force: true, now: Date.now() })).message).toMatch(/not newer/);
    expect(ota.status().active?.id).toBe(pc.manifest.id);
    ghRoutes(ghUpdate('gh-new', '2026-10-09T10:00:00.000Z'), routes);
    expect((await ota.check({ force: true, now: Date.now() })).status).toBe('staged');
    expect(ota.status().active).toMatchObject({ source: 'github', builtAt: '2026-10-09T10:00:00.000Z' });
    // The PC's (older) one again: no downgrade.
    expect((await ota.checkLan({ now: Date.now() })).message).toMatch(/not newer/);
    expect(ota.status().active?.source).toBe('github');
  });

  it('the same code and sources as the running build are not an update', async () => {
    const pc = lanUpdate('pc-same', '2026-10-08T10:00:00.000Z', { sourceId: 'code1', privateId: 'priv1' });
    const same = setup({ routes: lanRoutes(pc), sourceId: 'code1', privateId: 'priv1' });
    same.ota.setLanSource(LAN);
    expect((await same.ota.checkLan({ now: Date.now() })).message).toMatch(/same code/);
    const newSources = setup({ routes: lanRoutes(pc), sourceId: 'code1', privateId: 'priv0' });
    newSources.ota.setLanSource(LAN);
    expect((await newSources.ota.checkLan({ now: Date.now() })).status).toBe('staged');
  });
});

describe('switching while the app runs', () => {
  it('applyNow asks native for the staged bundle; older builds apply at the next launch', async () => {
    const pc = lanUpdate('pc-apply', '2026-10-08T10:00:00.000Z');
    const withSwitch = setup({ routes: lanRoutes(pc), apply: () => '' });
    withSwitch.ota.setLanSource(LAN);
    await withSwitch.ota.checkLan({ now: Date.now() });
    expect(withSwitch.ota.applyNow()).toMatchObject({ switching: true });
    expect(withSwitch.applied).toEqual([pc.manifest.id]);

    const refused = setup({ routes: lanRoutes(pc), local: withSwitch.local, apply: () => 'Live Reload is running' });
    expect(refused.ota.applyNow()).toMatchObject({ switching: false, message: expect.stringMatching(/Live Reload/) as unknown });

    const old = setup({ routes: new Map(), local: withSwitch.local });
    expect(old.ota.applyNow()).toMatchObject({ switching: false, message: expect.stringMatching(/next starts/) as unknown });
    expect(old.ota.status().canApplyNow).toBe(false);
  });

  it('a switched-in bundle that failed is marked bad and the web update that ran before stays staged', async () => {
    const a = lanUpdate('pc-A', '2026-10-08T10:00:00.000Z');
    const b = lanUpdate('pc-B', '2026-10-09T10:00:00.000Z');
    const first = setup({ routes: lanRoutes(a) });
    first.ota.setLanSource(LAN);
    await first.ota.checkLan({ now: Date.now() });
    // The app now runs A (launched on it); B gets staged and switched in, never confirms: Swift goes back to A.
    const runningA = setup({ routes: lanRoutes(b), local: first.local, webBundle: a.manifest.id, builtAt: a.manifest.builtAt });
    expect((await runningA.ota.checkLan({ now: Date.now() })).status).toBe('staged');
    expect(existsSync(path.join(first.local, 'ota', 'bundles', a.manifest.id))).toBe(true); // the running one stays
    writeFileSync(path.join(first.local, 'ota', 'launch.json'), JSON.stringify({ id: a.manifest.id, attempt: 0, at: Date.now(), confirmed: true, rolledBack: b.manifest.id }));
    const back = setup({ routes: lanRoutes(b), local: first.local, webBundle: a.manifest.id, builtAt: a.manifest.builtAt });
    back.ota.reconcile();
    expect(back.ota.status().active?.id).toBe(a.manifest.id);
    expect(back.ota.state().bad).toContain(b.manifest.id);
    expect(existsSync(path.join(first.local, 'ota', 'bundles', b.manifest.id))).toBe(false);
    expect((await back.ota.checkLan({ now: Date.now() })).message).toMatch(/rolled back before/);
  });

  it('a confirmed launch keeps only the running and the staged bundle', async () => {
    const a = lanUpdate('pc-P1', '2026-10-08T10:00:00.000Z');
    const s = setup({ routes: lanRoutes(a) });
    s.ota.setLanSource(LAN);
    await s.ota.checkLan({ now: Date.now() });
    mkdirSync(path.join(s.local, 'ota', 'bundles', 'old-one'), { recursive: true });
    writeFileSync(path.join(s.local, 'ota', 'launch.json'), JSON.stringify({ id: a.manifest.id, attempt: 1, at: Date.now() }));
    const running = setup({ routes: new Map(), local: s.local, webBundle: a.manifest.id, builtAt: a.manifest.builtAt });
    running.ota.confirmBoot(Date.now());
    expect(readdirSync(path.join(s.local, 'ota', 'bundles'))).toEqual([a.manifest.id]);
  });
});

describe('the LAN poller', () => {
  const fakeTimers = () => {
    const due: { ms: number; cb: () => void; id: number }[] = [];
    let next = 1;
    return {
      due,
      set: (ms: number, cb: () => void) => {
        due.push({ ms, cb, id: next });
        return next++;
      },
      clear: (id: number) => {
        const i = due.findIndex((d) => d.id === id);
        if (i >= 0) due.splice(i, 1);
      },
    };
  };

  it('checks on screen only, waits longer after a failure, and offers a fresh update once (auto right after a return)', async () => {
    const timers = fakeTimers();
    let now = 1_000_000;
    let front = true;
    let result: 'staged' | 'error' = 'staged';
    const events: { auto: boolean; id: string }[] = [];
    const poller = createLanPoller({
      ota: {
        privateConfigured: true,
        checkPrivate: () => Promise.resolve({ status: result, message: '' }),
        pending: () => ({ id: 'b1', version: '2.0.1', build: 'pc', builtAt: '', nativeLevel: 2, stagedAt: 0 }),
      },
      timers,
      inForeground: () => front,
      busy: () => false,
      now: () => now,
      emit: (_e, p) => events.push(p),
    });
    poller.foreground();
    expect(timers.due.at(-1)?.ms).toBe(0);
    await poller.tick();
    expect(events).toEqual([expect.objectContaining({ id: 'b1', auto: true })]);
    expect(timers.due.at(-1)?.ms).toBe(15_000);
    now += 60_000;
    await poller.tick();
    expect(events).toHaveLength(1); // announced once per return to the app
    result = 'error';
    await poller.tick();
    expect(timers.due.at(-1)?.ms).toBe(120_000);
    poller.foreground();
    now += 30_000; // the update shows up 30 s after the return: a banner, not an automatic switch
    result = 'staged';
    await poller.tick();
    expect(events.at(-1)).toMatchObject({ auto: false });
    front = false;
    timers.due.length = 0;
    await poller.tick();
    expect(timers.due).toHaveLength(0); // nothing while in the background
  });
});

describe('npm run ota:lan (tools/ota-lan.ts)', () => {
  let priv: string;
  beforeAll(() => {
    priv = path.join(tmp, 'private');
    const w = (rel: string, text: string | Buffer): void => {
      mkdirSync(path.dirname(path.join(priv, rel)), { recursive: true });
      writeFileSync(path.join(priv, rel), text);
    };
    w('media/sources.json', JSON.stringify({ include: ['site1.js', 'site2.js'], parked: { site9: {} } }));
    w('media/site1.js', '/* g1 */');
    w('media/site2.js', '/* g2 */');
    w('media/genre-map.json', '{"v":1}');
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    w('media/icons/site1.png', png);
    w('media/icons/icons.json', JSON.stringify({ site1: { sourceId: 'site1-media', sha256: createHash('sha256').update(png).digest('hex') } }));
    w('manga/dist/msite1.js', "module.exports = { id: 'msite1-manga' };");
    w('manga/dist/msite2.aix.b64', 'QUJD');
    w('manga/dist/notes.txt', 'not a source');
    w('manga/parked/parked.json', JSON.stringify(['msite7']));
    w('manga/parked/msite7.js', '/* parked */');
    w('manhwa/coverage_map.json', JSON.stringify({ sources: { '9876543210987654321': { ref: 'msite1', route: 'js' }, '12': { ref: 'gone', route: 'js' } } }));
    w('anime/dist/asite1.js', '/* a1 */');
  });

  it('carries the private files pack_ipa.py packs (text only), with the fingerprint', () => {
    const p = privateFiles(priv);
    const names = Object.keys(p.files).sort();
    expect(names).toEqual(
      [
        'anime-sources/asite1.js',
        'anime-sources/index.json',
        'anime-sources/retired.json',
        'manga-sources/index.json',
        'manga-sources/msite1.js',
        'manga-sources/msite2.aix.b64',
        'manga-sources/retired.json',
        'manga-sources/tachimanga-map.json',
        'media-sources/gallery-site1.js',
        'media-sources/gallery-site2.js',
        'media-sources/genre-map.json',
        'media-sources/icons.json',
        'media-sources/index.json',
        'media-sources/pack.json',
        'media-sources/retired.json',
      ].sort(),
    );
    expect(JSON.parse(p.files['media-sources/index.json'] as string)).toEqual(['gallery-site1.js', 'gallery-site2.js']);
    expect(JSON.parse(p.files['media-sources/retired.json'] as string)).toEqual(['gallery-site9.js']);
    expect(JSON.parse(p.files['manga-sources/retired.json'] as string)).toEqual(['msite7.js']);
    expect(p.files['manga-sources/tachimanga-map.json']).toBe('{"version":1,"sources":{"9876543210987654321":"msite1-manga"}}');
    expect((JSON.parse(p.files['media-sources/icons.json'] as string) as { icons: Record<string, string> }).icons['site1-media']).toMatch(/^data:image\/png;base64,/);
    expect(p.privateId).toBe(privateFingerprint(priv));
    expect(readPackedPrivateId((rel) => (rel === PACK_ID_FILE ? (p.files[rel] ?? null) : null))).toBe(p.privateId);
    expect(p.counts).toEqual({ gallery: 2, manga: 2, anime: 1 });
  });

  it('signs with the LAN key and writes pack, .gz and manifest (manifest last), keeping the newest packs', () => {
    const p = privateFiles(priv);
    const out = path.join(tmp, 'out');
    const ids: string[] = [];
    for (const [i, t] of ['2026-10-08T10:00:01.000Z', '2026-10-08T10:00:02.000Z', '2026-10-08T10:00:03.000Z', '2026-10-08T10:00:04.000Z'].entries()) {
      const u = makeLanUpdate({ www: www(`pub${i}`, t, 'codeX'), extra: p.files, privateId: p.privateId, privateKeyPem: lanKey.privatePem, appKey: lanKey.publicRawBase64 });
      ids.push(u.manifest.id);
      const sizes = writeLanUpdate(out, u, 2);
      expect(sizes.gz).toBeLessThan(sizes.raw);
      const manifest = JSON.parse(readFileSync(path.join(out, 'manifest.json'), 'utf8')) as Manifest;
      expect(manifest).toMatchObject({ id: u.manifest.id, pack: { url: u.packName }, flavor: 'personal', sourceId: `codeX+${p.privateId}` });
      const raw = readFileSync(path.join(out, u.packName), 'utf8');
      expect(gunzipSync(readFileSync(path.join(out, `${u.packName}.gz`))).toString('utf8')).toBe(raw);
      expect(createHash('sha256').update(raw, 'utf8').digest('hex')).toBe(manifest.pack.sha256);
      const files = parsePack(raw);
      expect(files['manga-sources/msite1.js']).toContain('msite1-manga');
      expect(files['core/core.js']).toContain(`core pub${i}`);
    }
    expect(readdirSync(out).sort()).toEqual(['manifest.json', 'web-pc-20261008-100003Z.json', 'web-pc-20261008-100003Z.json.gz', 'web-pc-20261008-100004Z.json', 'web-pc-20261008-100004Z.json.gz']);
    expect(new Set(ids).size).toBe(4);
  });

  it('refuses a key that is not the app key, a store build, and a private file over a web file', () => {
    const p = privateFiles(priv);
    expect(() => makeLanUpdate({ www: www('k', '2026-10-08T11:00:00.000Z'), extra: {}, privateId: 'x', privateKeyPem: ghKey.privatePem, appKey: lanKey.publicRawBase64 })).toThrow(/does not verify/);
    const store = www('store', '2026-10-08T11:00:00.000Z');
    writeFileSync(path.join(store, 'build-info.json'), JSON.stringify({ version: '1', hash: 'h', time: '2026-10-08T11:00:00.000Z', flavor: 'store' }));
    expect(() => makeLanUpdate({ www: store, extra: p.files, privateId: 'x', privateKeyPem: lanKey.privatePem, appKey: lanKey.publicRawBase64 })).toThrow(/personal/);
    expect(() => makeLanUpdate({ www: www('clash', '2026-10-08T11:00:00.000Z'), extra: { 'index.html': 'x' }, privateId: 'x', privateKeyPem: lanKey.privatePem, appKey: lanKey.publicRawBase64 })).toThrow(/replace/);
    const keyFile = path.join(tmp, 'keys', 'lan.pem');
    expect(() => loadLanKey(keyFile, lanKey.publicRawBase64)).toThrow(/Made a new LAN signing key/);
    expect(() => loadLanKey(keyFile, lanKey.publicRawBase64)).toThrow(/is not the key/);
  });

  it.skipIf(!existsSync(path.join(root, '..', 'tachinovel-private', 'pack_ipa.py')))('agrees with pack_ipa.py on the private fingerprint', () => {
    const privDir = path.join(root, '..', 'tachinovel-private');
    const py = execFileSync('python', ['-I', '-c', `import sys; sys.path.insert(0, sys.argv[1]); import pack_ipa; print(pack_ipa.private_fingerprint())`, privDir], {
      windowsHide: true,
    })
      .toString()
      .trim();
    expect(py).toBe(privateFingerprint(privDir));
  });
});

describe('core: the update-source deep link (built core in a bare JS context)', () => {
  let wwwDir: string;
  beforeAll(async () => {
    wwwDir = path.join(root, '.cache', 'test-www-ota-lan');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: wwwDir });
  });

  it('asks first, then saves the source on the device only; Off forgets it; public hosts are refused', async () => {
    const core = startCoreInVm({ wwwDir, routes: {}, answers: [-1, 0] });
    try {
      await expect(core.call('ota.setSource', { url: 'http://8.8.8.8:5175/s/ota/manifest.json' })).rejects.toThrow(/home-network/);
      await expect(core.call('ota.setSource', { url: LAN })).resolves.toEqual({ on: false }); // Cancel
      await expect(core.call('ota.setSource', { url: LAN })).resolves.toEqual({ on: true }); // Turn On
      const status = await core.call<{ lan: { on: boolean; pc: string } }>('ota.status');
      expect(status.lan).toMatchObject({ on: true, pc: '192.168.1.22' });
      expect(JSON.stringify(status)).not.toContain('0123456789abcdef');
      const lanFile = path.join(core.localAppDir, 'ota', 'lan.json');
      expect(JSON.parse(readFileSync(lanFile, 'utf8'))).toMatchObject({ url: LAN });
      await expect(core.call('ota.lan', { on: false })).resolves.toEqual({ on: false });
      expect(existsSync(lanFile)).toBe(false);
      await expect(core.call('ota.apply')).resolves.toMatchObject({ switching: false });
    } finally {
      core.dispose();
    }
  });
});

describe('Swift: switching while the app runs (static; Swift compiles only in CI)', () => {
  const swift = (rel: string): string => readFileSync(path.join(root, 'ios', 'App', 'App', rel), 'utf8');
  const bundle = swift('Native/Core/WebBundle.swift');

  it('Update Now reaches WebBundle.switchNow; the deep link reaches ota.setSource; PC sources come from the running bundle', () => {
    expect(swift('Native/Core/NativeHostAPI.swift')).toContain('let applyWebUpdate: @convention(block) (String) -> String = { id in WebBundle.switchNow(to: id) }');
    expect(swift('Native/Core/NativeHostAPI.swift')).toContain('set(o, "webBundle", WebBundle.runningId');
    expect(swift('SceneDelegate.swift')).toContain('CoreHost.shared.request("ota.setSource", args: ["url": source])');
    expect(swift('Native/Core/NativeHostAPI+Bundle.swift')).toContain('return WebBundle.packedSourcesRoot(for: rel).appendingPathComponent(rel)');
    // Same health rule as a launch: attempt 1 unconfirmed, the core confirms, else the bundle before comes back.
    expect(bundle).toContain('writeLaunch(["id": id, "attempt": 1, "confirmed": false], rolledBack: nil)');
    expect(bundle).toMatch(/guard Date\(\)\.timeIntervalSince\(started\) >= switchDeadline else[\s\S]*?rolledBack: id\)\s*restart\(into: previous\)/);
    expect(bundle).toContain('guard LiveReload.activeRoot == nil else { return "Live Reload is running" }');
    expect(bundle).toContain('CoreHost.shared.restart()');
    expect(bundle).toContain('NotificationCenter.default.post(name: LiveReload.reloadPage, object: nil)');
  });

  it('fits SwiftLint (600 lines, 160 a line) and keeps the native level the core expects', () => {
    const lines = bundle.split('\n');
    expect(lines.length).toBeLessThanOrEqual(600);
    expect(lines.filter((l) => l.length > 160)).toEqual([]);
    expect(bundle).not.toMatch(/ == ""| != ""/);
    expect(bundle).not.toMatch(/\[(weak )?self\]/);
    expect(bundle).toMatch(/static let nativeLevel = 2\b/);
  });
});
