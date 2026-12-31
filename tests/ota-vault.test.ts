/**
 * Web updates from the paired home server (src/core/ota/vault-source.ts, ota.ts checkPrivate): the server is asked
 * first once this iPhone is paired, the PC is the fallback (timeout, 5xx, 401, a bad manifest or pack); a 401 turns
 * the server off until a new pairing; the Bearer token goes only to the paired server's exact https origin under
 * /v1/app/ota/ (never to the PC, a lookalike host, another port or plain http) and never into logs or the status;
 * manifests verify with the PC key and packs by the signed sha256, like the PC's. No pairing = exactly the PC
 * behaviour of before. All HTTP is a made-up answer table (no network, never the real server or PC).
 */
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { NativeHost } from '../src/core/native-api.ts';
import { type Manifest, Ota } from '../src/core/ota/ota.ts';
import {
  readVaultPairing,
  resolveVaultPackUrl,
  VAULT_PAIRING_FILE,
  VAULT_RETRY_MS,
  vaultAuthFor,
  vaultBackoffMs,
  vaultManifestUrl,
  vaultOtaUrlProblem,
  type VaultPairing,
} from '../src/core/ota/vault-source.ts';
import { STATE_FILE } from '../src/core/vault/client.ts';
import { generate } from '../tools/ota-keygen.ts';
import { makeLanUpdate } from '../tools/ota-lan.ts';
import { signManifest } from '../tools/ota-pack.ts';
import { labelFor, sourceFor } from '../src/ui/native/ota-ui.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'tn2-ota-vault-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

// A made-up tailnet name (the public repo never names the real server).
const VAULT = 'https://vault-test.example.ts.net:8445';
const V_MANIFEST = `${VAULT}/v1/app/ota/manifest.json`;
const V_DIR = `${VAULT}/v1/app/ota/`;
const TOKEN = 'tok-vault-ota-0123456789abcdef';
const LAN = 'http://192.168.1.22:5175/0123456789abcdef0123456789abcdef/ota/manifest.json';
const LAN_DIR = 'http://192.168.1.22:5175/0123456789abcdef0123456789abcdef/ota/';
const RUNNING = '2026-10-06T10:00:00.000Z';
const ghKey = generate();
const lanKey = generate();
const otherKey = generate();
const fp = (t: string): string => createHash('sha256').update(t, 'utf8').digest('hex').slice(0, 12);

let n = 0;
function www(name: string, builtAt: string): string {
  const dir = path.join(tmp, `www-${name}`);
  mkdirSync(path.join(dir, 'core'), { recursive: true });
  writeFileSync(path.join(dir, 'index.html'), `<!doctype html><title>${name}</title>`);
  writeFileSync(path.join(dir, 'core', 'core.js'), `/* core ${name} */`);
  writeFileSync(path.join(dir, 'build-info.json'), JSON.stringify({ version: '2.0.1', hash: `h${name}`, time: builtAt, flavor: 'personal' }));
  return dir;
}

const update = (name: string, builtAt: string, key = lanKey) =>
  makeLanUpdate({ www: www(name, builtAt), extra: {}, privateId: 'p0', privateKeyPem: key.privatePem, appKey: key.publicRawBase64 });

type Answer = { status: number; body?: string; headers?: Record<string, string> } | Error;
type Router = (req: { url: string; headers?: Record<string, string> }) => Answer | undefined;

interface Req {
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

function setup(o: { routes: Map<string, Answer>; router?: Router; pair?: { url?: string; token?: string; pairedAt?: number } | null; lan?: boolean }) {
  const local = path.join(tmp, `local-${++n}`);
  mkdirSync(local, { recursive: true });
  const requests: Req[] = [];
  const logs: string[] = [];
  const host = {
    info: { webBundle: null },
    ui: {},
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
      request: (req: Req) => {
        requests.push(req);
        const r = o.router?.(req) ?? o.routes.get(req.url) ?? { status: 404, body: 'not found' };
        if (r instanceof Error) return Promise.reject(r);
        return Promise.resolve({ url: req.url, status: r.status, headers: r.headers ?? {}, body: r.body ?? '' });
      },
    },
    local: { absolute: (p: string) => path.join(local, p).split(path.sep).join('/') },
    log: (_level: string, m: string) => void logs.push(m),
  } as unknown as ConstructorParameters<typeof Ota>[1];
  const pair = (p: { url?: string; token?: string; pairedAt?: number }): void => {
    mkdirSync(path.join(local, 'vault'), { recursive: true });
    writeFileSync(path.join(local, VAULT_PAIRING_FILE), JSON.stringify({ version: 1, url: p.url ?? VAULT, token: p.token ?? TOKEN, scopes: ['main'], pairedAt: p.pairedAt ?? 1, name: 'iPhone' }));
  };
  if (o.pair !== null) pair(o.pair ?? {});
  if (o.lan !== false) {
    mkdirSync(path.join(local, 'ota'), { recursive: true });
    writeFileSync(path.join(local, 'ota', 'lan.json'), JSON.stringify({ version: 1, url: LAN }));
  }
  const ota = new Ota(host, platform, { flavor: 'personal', version: '2.0.0', builtAt: RUNNING, now: Date.now(), publicKey: ghKey.publicRawBase64, lanPublicKey: lanKey.publicRawBase64 });
  const unpair = (): void => rmSync(path.join(local, VAULT_PAIRING_FILE), { force: true });
  return { ota, local, requests, logs, pair, unpair };
}

const vaultRoutes = (u: { manifest: Manifest; pack: string; packName: string }, routes = new Map<string, Answer>(), headers: Record<string, string> = { etag: '"v1"' }) => {
  routes.set(V_MANIFEST, { status: 200, body: JSON.stringify(u.manifest), headers });
  routes.set(V_DIR + u.packName, { status: 200, body: u.pack });
  return routes;
};
const lanRoutes = (u: { manifest: Manifest; pack: string; packName: string }, routes = new Map<string, Answer>()) => {
  routes.set(LAN, { status: 200, body: JSON.stringify(u.manifest) });
  routes.set(LAN_DIR + u.packName, { status: 200, body: u.pack });
  return routes;
};

const isVault = (url: string): boolean => url.startsWith(V_DIR);
const auth = (r: Req): string | undefined => r.headers?.Authorization ?? r.headers?.authorization;
/** The token went nowhere but the paired server's update path. */
function tokenOnlyToVault(requests: Req[]): void {
  for (const r of requests) {
    if (isVault(r.url)) expect(auth(r)).toBe(`Bearer ${TOKEN}`);
    else expect(JSON.stringify(r.headers ?? {})).not.toContain(TOKEN);
  }
}

const pairing = (): VaultPairing => readVaultPairing(JSON.stringify({ version: 1, url: VAULT, token: TOKEN, pairedAt: 5 }), fp) as VaultPairing;

describe('vault source rules', () => {
  it('the pairing file path is the vault client’s', () => {
    expect(VAULT_PAIRING_FILE).toBe(STATE_FILE);
  });

  it('reads a paired https server; http, loopback, public hosts and broken files keep it dormant', () => {
    expect(pairing()).toMatchObject({ base: VAULT, token: TOKEN, key: `5:${fp(TOKEN)}` });
    expect(vaultManifestUrl(pairing())).toBe(V_MANIFEST);
    expect(readVaultPairing(JSON.stringify({ version: 1, url: 'https://vault-test.example.ts.net', token: TOKEN }), fp)?.base).toBe('https://vault-test.example.ts.net');
    for (const url of ['http://100.101.102.103:8445', 'http://192.168.1.231:8445', 'http://127.0.0.1:8445', 'https://example.com', 'http://vault-test.example.ts.net:8445']) {
      expect(readVaultPairing(JSON.stringify({ version: 1, url, token: TOKEN }), fp)).toBeNull();
    }
    expect(readVaultPairing(null, fp)).toBeNull();
    expect(readVaultPairing('{not json', fp)).toBeNull();
    expect(readVaultPairing(JSON.stringify({ version: 1, url: VAULT, token: '' }), fp)).toBeNull();
    expect(readVaultPairing(JSON.stringify({ version: 2, url: VAULT, token: TOKEN }), fp)).toBeNull();
  });

  it('allows exactly the paired origin under /v1/app/ota/, and sends the token only there', () => {
    const p = pairing();
    for (const ok of [V_MANIFEST, `${V_DIR}web-pc-1.json`, 'https://VAULT-TEST.example.ts.net:8445/v1/app/ota/x.json']) {
      expect(vaultOtaUrlProblem(ok, p)).toBeNull();
      expect(vaultAuthFor(ok, p)).toEqual({ Authorization: `Bearer ${TOKEN}` });
    }
    const bad = [
      'https://vault-test.example.ts.net.evil.test:8445/v1/app/ota/manifest.json', // lookalike host
      'https://evil.vault-test.example.ts.net:8445/v1/app/ota/manifest.json', // another tailnet name
      'https://other.example.ts.net:8445/v1/app/ota/manifest.json',
      'https://vault-test.example.ts.net:8446/v1/app/ota/manifest.json', // another port
      'https://vault-test.example.ts.net/v1/app/ota/manifest.json', // default port is another port
      'http://vault-test.example.ts.net:8445/v1/app/ota/manifest.json', // plain http
      `${VAULT}/v1/library`, // not the update path
      `${VAULT}/v1/app/otax/manifest.json`,
      `${VAULT}/v1/app/ota/../pair`,
      `${VAULT}/v1/app/ota/manifest.json?x=1`,
      'https://user@vault-test.example.ts.net:8445/v1/app/ota/manifest.json',
      LAN, // the PC
    ];
    for (const url of bad) {
      expect(vaultOtaUrlProblem(url, p), url).not.toBeNull();
      expect(vaultAuthFor(url, p), url).toEqual({});
    }
  });

  it('a pack resolves next to the manifest only', () => {
    const p = pairing();
    expect(resolveVaultPackUrl(V_MANIFEST, 'web-pc-1.json', p)).toBe(`${V_DIR}web-pc-1.json`);
    expect(resolveVaultPackUrl(V_MANIFEST, `${V_DIR}web-pc-1.json`, p)).toBe(`${V_DIR}web-pc-1.json`);
    expect(resolveVaultPackUrl(V_MANIFEST, `${VAULT}/v1/library/x.json`, p)).toBeNull();
    expect(resolveVaultPackUrl(V_MANIFEST, 'https://vault-test.example.ts.net.evil.test:8445/v1/app/ota/x.json', p)).toBeNull();
    expect(resolveVaultPackUrl(V_MANIFEST, '../pair', p)).toBeNull();
  });

  it('backs off 2 min, doubling to 30 min', () => {
    expect([1, 2, 3, 4, 5, 6, 20].map(vaultBackoffMs)).toEqual([2, 4, 8, 16, 30, 30, 30].map((m) => m * 60_000));
  });
});

describe('Ota.checkPrivate with the home server', () => {
  it('no pairing: the PC alone, exactly as before (no home server request)', async () => {
    const u = update('np', '2026-10-07T10:00:00.000Z');
    const { ota, requests } = setup({ routes: lanRoutes(u), pair: null });
    expect(ota.vaultConfigured).toBe(false);
    expect(ota.privateConfigured).toBe(ota.lanConfigured);
    const r = await ota.checkPrivate({ now: Date.now() });
    expect(r.status).toBe('staged');
    expect(ota.status().active).toMatchObject({ id: u.manifest.id, source: 'lan' });
    expect(ota.status().vault).toEqual({ on: false, refused: false, lastOk: null, lastError: null });
    expect(requests.map((x) => x.url)).toEqual([LAN, LAN_DIR + u.packName]);
    expect(requests.every((x) => !auth(x))).toBe(true);
    // Nothing set at all: off.
    const none = setup({ routes: new Map(), pair: null, lan: false });
    expect(none.ota.privateConfigured).toBe(false);
    expect((await none.ota.checkPrivate({ now: Date.now() })).status).toBe('not-configured');
    expect(none.requests).toEqual([]);
  });

  it('paired: the home server first (token on manifest and pack), the PC not asked when the server staged', async () => {
    const u = update('v1', '2026-10-07T10:00:00.000Z');
    const pc = update('pc1', '2026-10-07T11:00:00.000Z');
    const { ota, requests, logs } = setup({ routes: lanRoutes(pc, vaultRoutes(u)) });
    expect(ota.vaultConfigured).toBe(true);
    const r = await ota.checkPrivate({ now: Date.now() });
    expect(r.status).toBe('staged');
    expect(r.message).toContain('home server');
    expect(ota.status().active).toMatchObject({ id: u.manifest.id, source: 'vault' });
    expect(ota.status().lastSource).toBe('vault');
    expect(requests.map((x) => x.url)).toEqual([V_MANIFEST, V_DIR + u.packName]);
    expect(requests[0]?.timeoutMs).toBe(4_000);
    tokenOnlyToVault(requests);
    const shown = JSON.stringify(ota.status()) + logs.join('\n');
    expect(shown).not.toContain(TOKEN);
    expect(shown).not.toContain('0123456789abcdef0123456789abcdef'); // nor the PC's secret path
  });

  it('304 with the stored ETag: up to date (no PC set: nothing else asked)', async () => {
    const u = update('e1', '2026-10-07T10:00:00.000Z');
    const routes = vaultRoutes(u);
    const { ota, requests } = setup({ routes, lan: false, router: (req) => (req.url === V_MANIFEST && req.headers?.['If-None-Match'] === '"v1"' ? { status: 304 } : undefined) });
    expect((await ota.checkPrivate({ now: Date.now() })).status).toBe('staged');
    requests.length = 0;
    const r = await ota.checkPrivate({ now: Date.now() });
    expect(r.status).toBe('up-to-date');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ url: V_MANIFEST, headers: { 'If-None-Match': '"v1"', Authorization: `Bearer ${TOKEN}` } });
    expect(ota.status().vault.lastOk).not.toBeNull();
  });

  it('after a 304 the PC is asked too: a newer signed PC build wins, an older one is not taken', async () => {
    const u = update('e2', '2026-10-07T10:00:00.000Z');
    const routes = vaultRoutes(u);
    const { ota, requests } = setup({ routes, router: (req) => (req.url === V_MANIFEST && req.headers?.['If-None-Match'] === '"v1"' ? { status: 304 } : undefined) });
    // The PC is older than the server's build: the server's stays staged.
    lanRoutes(update('pc-old', '2026-10-07T09:00:00.000Z'), routes);
    expect((await ota.checkPrivate({ now: Date.now() })).status).toBe('staged');
    expect(ota.status().active).toMatchObject({ id: u.manifest.id, source: 'vault' });
    requests.length = 0;
    const older = await ota.checkPrivate({ now: Date.now() });
    expect(older.status).toBe('up-to-date');
    expect(requests.map((x) => x.url)).toEqual([V_MANIFEST, LAN]);
    expect(ota.status().active).toMatchObject({ id: u.manifest.id, source: 'vault' });
    // The PC gets a newer build before the server's next sync: it is taken from the PC (checked with the PC key).
    const pc = update('pc-new', '2026-10-07T11:00:00.000Z');
    lanRoutes(pc, routes);
    requests.length = 0;
    const newer = await ota.checkPrivate({ now: Date.now() });
    expect(newer.status).toBe('staged');
    expect(ota.status().active).toMatchObject({ id: pc.manifest.id, source: 'lan' });
    expect(requests.map((x) => x.url)).toEqual([V_MANIFEST, LAN, LAN_DIR + pc.packName]);
    tokenOnlyToVault(requests);
    // A PC manifest that doesn't verify is refused even after a 304; the staged build stays.
    const forged = update('pc-forged', '2026-10-07T12:00:00.000Z', otherKey);
    lanRoutes(forged, routes);
    const bad = await ota.checkPrivate({ now: Date.now() });
    expect(bad.status).toBe('up-to-date'); // the server's answer stands
    expect(ota.status().active?.id).toBe(pc.manifest.id);
    expect(ota.status().lan.lastError).toMatch(/signature/);
  });

  it('a timeout falls back to the PC, masks the address, and skips the server for a while (no spamming)', async () => {
    const pc = update('pc2', '2026-10-07T10:00:00.000Z');
    const routes = lanRoutes(pc);
    routes.set(V_MANIFEST, new Error(`The request timed out. (${V_MANIFEST})`));
    const { ota, requests } = setup({ routes });
    const t0 = 1_000_000;
    const r = await ota.checkPrivate({ now: t0 });
    expect(r.status).toBe('staged');
    expect(ota.status().active?.source).toBe('lan');
    const st = ota.status();
    expect(st.vault.lastError).toMatch(/timed out/);
    expect(JSON.stringify(st)).not.toContain('vault-test');
    tokenOnlyToVault(requests);
    // Within the back-off: straight to the PC.
    requests.length = 0;
    await ota.checkPrivate({ now: t0 + 60_000 });
    expect(requests.map((x) => x.url)).toEqual([LAN]);
    // After it: the server is tried again (and fails again: the next wait doubles).
    requests.length = 0;
    await ota.checkPrivate({ now: t0 + VAULT_RETRY_MS + 1 });
    expect(requests.map((x) => x.url)).toEqual([V_MANIFEST, LAN]);
    requests.length = 0;
    await ota.checkPrivate({ now: t0 + VAULT_RETRY_MS + 1 + 3 * 60_000 });
    expect(requests.map((x) => x.url)).toEqual([LAN]);
  });

  it('a 5xx (and tailscale’s empty 502) falls back to the PC', async () => {
    for (const answer of [{ status: 500, body: 'boom' }, { status: 502, body: '' }, { status: 404, body: 'nope' }]) {
      const pc = update(`pc5-${answer.status}`, '2026-10-07T10:00:00.000Z');
      const routes = lanRoutes(pc);
      routes.set(V_MANIFEST, answer);
      const { ota, requests } = setup({ routes });
      expect((await ota.checkPrivate({ now: Date.now() })).status).toBe('staged');
      expect(ota.status().active?.source).toBe('lan');
      expect(requests.map((x) => x.url)).toEqual([V_MANIFEST, LAN, LAN_DIR + pc.packName]);
      tokenOnlyToVault(requests);
    }
  });

  it('a 401 turns the server off until a new pairing, and falls back to the PC', async () => {
    const pc = update('pc4', '2026-10-07T10:00:00.000Z');
    const routes = lanRoutes(pc);
    routes.set(V_MANIFEST, { status: 401, body: '{"error":"unauthorized"}' });
    const { ota, requests, pair } = setup({ routes });
    expect((await ota.checkPrivate({ now: Date.now() })).status).toBe('staged');
    expect(ota.status().active?.source).toBe('lan');
    expect(ota.status().vault).toMatchObject({ on: false, refused: true, lastError: 'Pairing ended. Pair again to get updates from the server.' });
    // Hours later: still off (no request with the dead token).
    requests.length = 0;
    await ota.checkPrivate({ now: Date.now() + 10 * 3_600_000 });
    expect(requests.some((x) => isVault(x.url))).toBe(false);
    // A new pairing (new token): on again by itself.
    const u = update('v4', '2026-10-07T12:00:00.000Z');
    vaultRoutes(u, routes);
    pair({ token: 'tok-new-pairing-9876543210', pairedAt: 2 });
    expect(ota.status().vault).toMatchObject({ on: true, refused: false });
    requests.length = 0;
    expect((await ota.checkPrivate({ now: Date.now() })).status).toBe('staged');
    expect(ota.status().active).toMatchObject({ id: u.manifest.id, source: 'vault' });
    expect(requests.map((x) => [x.url, auth(x)])).toEqual([
      [V_MANIFEST, 'Bearer tok-new-pairing-9876543210'],
      [V_DIR + u.packName, 'Bearer tok-new-pairing-9876543210'],
    ]);
  });

  it('a manifest from the server that does not verify (another key, unsigned) is refused; the PC is used', async () => {
    for (const make of [
      () => update('bad-sig', '2026-10-07T10:00:00.000Z', otherKey).manifest,
      () => ({ ...update('unsigned', '2026-10-07T10:00:00.000Z').manifest, signature: '' }),
    ]) {
      const pc = update(`pc-sig-${++n}`, '2026-10-07T09:00:00.000Z');
      const routes = lanRoutes(pc);
      routes.set(V_MANIFEST, { status: 200, body: JSON.stringify(make()) });
      const { ota, requests } = setup({ routes });
      expect((await ota.checkPrivate({ now: Date.now() })).status).toBe('staged');
      expect(ota.status().active).toMatchObject({ id: pc.manifest.id, source: 'lan' });
      expect(ota.status().vault.lastError).toMatch(/signature/);
      expect(requests.filter((x) => isVault(x.url)).map((x) => x.url)).toEqual([V_MANIFEST]); // no pack fetched
    }
  });

  it('a pack whose sha256 is not the signed one is refused; nothing is staged from it', async () => {
    const u = update('sha', '2026-10-07T10:00:00.000Z');
    const routes = vaultRoutes(u);
    routes.set(V_DIR + u.packName, { status: 200, body: `${u.pack} ` });
    const { ota } = setup({ routes, lan: false });
    const r = await ota.checkPrivate({ now: Date.now() });
    expect(r.status).toBe('error');
    expect(r.message).toMatch(/checksum/);
    expect(ota.status().active).toBeNull();
  });

  it('a signed manifest naming a pack anywhere else (lookalike host, another path) is refused; the token never leaves', async () => {
    for (const ref of ['https://vault-test.example.ts.net.evil.test:8445/v1/app/ota/p.json', `${VAULT}/v1/library/p.json`, 'http://192.168.1.22:5175/x/ota/p.json']) {
      const base = update(`ref-${++n}`, '2026-10-07T10:00:00.000Z');
      const { signature: _s, ...unsigned } = base.manifest;
      const m = signManifest({ ...unsigned, pack: { ...unsigned.pack, url: ref } }, lanKey.privatePem);
      const routes = new Map<string, Answer>([[V_MANIFEST, { status: 200, body: JSON.stringify(m) }]]);
      const { ota, requests } = setup({ routes, lan: false });
      expect((await ota.checkPrivate({ now: Date.now() })).message).toMatch(/pack reference/);
      expect(requests.map((x) => x.url)).toEqual([V_MANIFEST]);
      expect(ota.status().active).toBeNull();
    }
  });

  it('a GitHub-signed manifest is not trusted from the server', async () => {
    const u = update('gh', '2026-10-07T10:00:00.000Z', ghKey);
    const { ota } = setup({ routes: vaultRoutes(u), lan: false });
    expect((await ota.checkPrivate({ now: Date.now() })).message).toMatch(/signature/);
    expect(ota.status().active).toBeNull();
  });

  it('pairing and unpairing take effect by themselves; an http pairing never serves updates', async () => {
    const u = update('later', '2026-10-07T10:00:00.000Z');
    const { ota, pair, unpair, requests } = setup({ routes: vaultRoutes(u), pair: null, lan: false });
    expect(ota.privateConfigured).toBe(false);
    pair({ url: 'http://100.101.102.103:8445' });
    expect(ota.privateConfigured).toBe(false);
    pair({});
    expect(ota.privateConfigured).toBe(true);
    expect((await ota.checkPrivate({ now: Date.now() })).status).toBe('staged');
    unpair();
    expect(ota.privateConfigured).toBe(false);
    expect(ota.status().vault.on).toBe(false);
    tokenOnlyToVault(requests);
  });

  it('the PC never gets the token, even when both are set and the server fails', async () => {
    const pc = update('pcx', '2026-10-07T10:00:00.000Z');
    const routes = lanRoutes(pc);
    routes.set(V_MANIFEST, { status: 503, body: '' });
    const { ota, requests } = setup({ routes });
    await ota.checkPrivate({ now: Date.now() });
    await ota.sendDiag({ hello: 1 });
    const pcReqs = requests.filter((x) => x.url.startsWith('http://192.168.1.22'));
    expect(pcReqs.length).toBeGreaterThanOrEqual(3);
    for (const r of pcReqs) expect(auth(r)).toBeUndefined();
    tokenOnlyToVault(requests);
  });
});

describe('App Update row says where the update came from', () => {
  const base = { configured: true, running: { source: 'ota' as const, id: 'b1', version: '2.0.1', builtAt: RUNNING }, lastError: null };
  it('Home Server / This PC / neither', () => {
    expect(sourceFor({ ...base, active: { id: 'b1', version: '2.0.1', builtAt: RUNNING, source: 'vault' }, lastSource: 'vault' })).toBe('Updates: Home Server');
    expect(sourceFor({ ...base, active: { id: 'b1', version: '2.0.1', builtAt: RUNNING, source: 'lan' } })).toBe('Updates: This PC');
    expect(sourceFor({ ...base, active: null })).toBe('');
    expect(labelFor({ ...base, active: { id: 'b1', version: '2.0.1', builtAt: RUNNING, source: 'vault' }, lastSource: 'vault', vault: { on: true, refused: false } })).toBe('2.0.1 (web update) · Updates: Home Server');
    expect(labelFor({ ...base, active: null, vault: { on: true, refused: false } })).toBe('2.0.1 (web update) · private updates on');
  });
});
