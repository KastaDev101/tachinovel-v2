/**
 * Home server (vault), the building blocks: base64 / UTF-8 / SHA-256 against Node's own, the streaming tar reader
 * (any chunking), server address rules, the client against tools/vault-mock.ts (pairing, token kept out of logs,
 * error codes, unpair), uploads (chunked, hashed, resumed) and packs (Range pieces, manifest check), and adopting a
 * pulled chapter into Manhwa › Downloads exactly like a finished download. Demo data only, loopback only.
 */
import { createHash, randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { base64Decode, base64Encode, Sha256, sha256Hex, utf8Decode, utf8Encode } from '../src/core/vault/bytes.ts';
import { makeTar, parseTar, TarReader } from '../src/core/vault/tar.ts';
import { canonicalUrl, isTailnetIPv4, maskUrls, vaultBase, vaultUrlProblem } from '../src/core/vault/url.ts';
import { STATE_FILE, VaultClient, VaultError, vaultErrorText } from '../src/core/vault/client.ts';
import { fetchPack, uploadItem, UPLOAD_CHUNK } from '../src/core/vault/transfer.ts';
import { cleanVaultSettings, eroAllowed, transferAllowed, DEFAULT_VAULT_SETTINGS } from '../src/core/vault/settings.ts';
import { downloadId, MangaDownloads, pageName, type JsonSlot, type MangaDownloadFolder } from '../src/core/manga/downloads.ts';
import { demoPage, startVaultMock, type VaultMock } from '../tools/vault-mock.ts';
import { memStore, nodeHttp } from './helpers/vault-rig.ts';

let mock: VaultMock | null = null;
afterEach(async () => {
  await mock?.close();
  mock = null;
});

describe('vault bytes', () => {
  it('base64 and SHA-256 match Node for every size around the block edges', () => {
    for (const n of [0, 1, 2, 3, 55, 56, 63, 64, 65, 119, 1000, 70_001]) {
      const b = new Uint8Array(randomBytes(n));
      expect(base64Encode(b)).toBe(Buffer.from(b).toString('base64'));
      expect([...base64Decode(Buffer.from(b).toString('base64'))]).toEqual([...b]);
      expect(sha256Hex(b)).toBe(createHash('sha256').update(b).digest('hex'));
    }
    // url-safe and whitespace forms decode too; junk throws
    expect([...base64Decode('-_8=')]).toEqual([0xfb, 0xff]);
    expect([...base64Decode('gP8=\n')]).toEqual([0x80, 0xff]);
    expect(() => base64Decode('ab$c')).toThrow();
  });

  it('hashes in pieces the same as in one go', () => {
    const b = new Uint8Array(randomBytes(10_000));
    const h = new Sha256();
    for (let i = 0; i < b.length; i += 777) h.update(b.subarray(i, i + 777));
    expect(h.hex()).toBe(sha256Hex(b));
  });

  it('UTF-8 round-trips text with every width of character', () => {
    const t = 'plain é 中文 😀 end';
    expect(Buffer.from(utf8Encode(t)).toString('utf8')).toBe(t);
    expect(utf8Decode(new Uint8Array(Buffer.from(t, 'utf8')))).toBe(t);
  });
});

describe('vault tar', () => {
  const files = [0, 1, 511, 512, 513, 5000].map((n, i) => ({ name: `${String(i + 1).padStart(4, '0')}.jpg`, data: new Uint8Array(randomBytes(n)) }));

  it('reads what it writes, in any chunking, with each file’s hash', () => {
    const tar = makeTar(files);
    for (const step of [1, 7, 512, 1000, tar.length]) {
      const r = new TarReader();
      for (let i = 0; i < tar.length; i += step) r.push(tar.subarray(i, i + step));
      expect(r.inFile).toBe(false);
      expect(r.files.map((f) => f.name)).toEqual(files.map((f) => f.name));
      r.files.forEach((f, i) => {
        expect([...f.data]).toEqual([...files[i]!.data]);
        expect(f.sha256).toBe(sha256Hex(files[i]!.data));
      });
    }
    expect(parseTar(tar).length).toBe(files.length);
  });

  it('refuses a damaged header and unsafe names', () => {
    const tar = makeTar(files.slice(0, 1));
    const bad = tar.slice();
    bad[10] = (bad[10] ?? 0) ^ 0xff;
    expect(() => parseTar(bad)).toThrow();
    expect(() => parseTar(makeTar([{ name: '../x.jpg', data: new Uint8Array(1) }]))).toThrow();
  });
});

describe('vault addresses', () => {
  it('takes the tailnet (https *.ts.net, 100.64/10) and the home network, nothing else', () => {
    expect(vaultUrlProblem('https://box.tail1234.ts.net')).toBeNull();
    expect(vaultUrlProblem('https://box.tail1234.ts.net:8443/vault')).toBeNull();
    expect(vaultUrlProblem('https://box.tail1234.ts.net:8445')).toBeNull(); // the live server's shape
    expect(vaultUrlProblem('http://100.101.102.103:8080')).toBeNull();
    expect(vaultUrlProblem('http://192.168.1.231:8080')).toBeNull();
    expect(vaultUrlProblem('https://10.0.0.5')).toBeNull();
    expect(vaultUrlProblem('http://box.tail1234.ts.net')).not.toBeNull(); // a name needs https
    expect(vaultUrlProblem('https://example.com')).not.toBeNull();
    expect(vaultUrlProblem('http://8.8.8.8')).not.toBeNull();
    expect(vaultUrlProblem('http://127.0.0.1:9000')).not.toBeNull(); // the app never pairs with itself
    expect(vaultUrlProblem('http://127.0.0.1:9000', { allowLoopback: true })).toBeNull(); // tests only
    expect(vaultUrlProblem('javascript:alert(1)')).not.toBeNull();
    expect(isTailnetIPv4('100.64.0.1')).toBe(true);
    expect(isTailnetIPv4('100.128.0.1')).toBe(false);
    expect(maskUrls('failed https://box.ts.net/v1/x?y=1 here')).toBe('failed <url> here');
    // A default port never makes the server's own file addresses look foreign.
    expect(vaultBase('https://Box.ts.net:443/')).toBe('https://box.ts.net');
    expect(vaultBase('http://192.168.1.231:8080/tn/')).toBe('http://192.168.1.231:8080/tn');
    expect(canonicalUrl('https://BOX.ts.net:443/v1/file/a?x=1')).toBe('https://box.ts.net/v1/file/a?x=1');
    expect(canonicalUrl('ftp://box')).toBeNull();
  });
});

describe('vault settings', () => {
  it('cleans input, and big transfers wait for Wi-Fi unless allowed on cellular', () => {
    expect(cleanVaultSettings({ keepNext: 999, upload: 'yes' })).toMatchObject({ keepNext: 20, upload: true });
    expect(cleanVaultSettings({ keepNext: -3 }).keepNext).toBe(0);
    const s = DEFAULT_VAULT_SETTINGS;
    expect(transferAllowed(s, { cellular: true }).ok).toBe(false);
    expect(transferAllowed({ ...s, cellular: true }, { cellular: true }).ok).toBe(true);
    expect(transferAllowed({ ...s, cellular: true }, { constrained: true }).ok).toBe(false);
    expect(transferAllowed(s, { lowPower: true }).ok).toBe(false);
    expect(transferAllowed(s, {}).ok).toBe(true);
    expect(eroAllowed({ ...s, adult: true, ero: true }, true)).toBe(true);
    expect(eroAllowed({ ...s, adult: false, ero: false }, true)).toBe(true); // no app switch any more
    expect(cleanVaultSettings({ ero: false, adult: false })).toMatchObject({ ero: true, adult: true });
    expect(eroAllowed({ ...s, adult: true, ero: true }, false)).toBe(false);
  });
});

function client(m: VaultMock, store = memStore(), binary = true): { c: VaultClient; store: ReturnType<typeof memStore>; logs: string[] } {
  const logs: string[] = [];
  const c = new VaultClient({ http: nodeHttp, store, now: () => Date.now(), log: (_l, msg) => logs.push(msg), binaryBodies: binary, urlOptions: { allowLoopback: true } });
  return { c, store, logs };
}

describe('vault client (mock server)', () => {
  it('pairs with a one-time code, keeps the token locally and never logs it', async () => {
    mock = await startVaultMock();
    const { c, store, logs } = client(mock);
    const code = mock.code();
    const st = await c.pair(mock.url, code, 'iPhone');
    expect(st.scopes).toEqual(['main']);
    expect(c.paired).toBe(true);
    const saved = JSON.parse(store.files.get(STATE_FILE)!) as { token: string };
    expect(saved.token.length).toBeGreaterThan(20);
    expect(logs.join('\n')).not.toContain(saved.token);
    // the code is single-use
    const other = client(mock);
    const reused = await other.c.pair(mock.url, code, 'x').then(() => null, (err: unknown) => err as VaultError);
    expect(reused?.code).toBe('BAD_REQUEST');
    expect(reused?.message).toMatch(/wrong or has expired/);
    // a new client on the same store is paired (state survives a relaunch)
    const again = client(mock, store);
    await again.c.load();
    expect(again.c.paired).toBe(true);
    expect(await again.c.call('GET', '/v1/health')).toMatchObject({ ok: true });
    c.unpair();
    expect(store.files.has(STATE_FILE)).toBe(false);
    await expect(c.call('GET', '/v1/health')).rejects.toMatchObject({ code: 'NOT_PAIRED' });
  });

  it('refuses addresses outside the home network and turns errors into plain words', async () => {
    mock = await startVaultMock();
    const { c } = client(mock);
    await expect(c.pair('https://example.com', 'ABCD', 'x')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await c.pair(mock.url, mock.code(), 'x');
    await expect(c.call('GET', '/v1/series/none%3Ax')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(vaultErrorText(new VaultError('FORBIDDEN_SCOPE', 'x'))).toMatch(/Spicy/);
    // a revoked token
    mock.state.tokens.clear();
    await expect(c.call('GET', '/v1/health')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('marks the server down after it doesn’t answer: fast calls skip it at once', async () => {
    mock = await startVaultMock();
    const { c } = client(mock);
    await c.pair(mock.url, mock.code(), 'x');
    mock.state.failNext = { count: 1, how: 'drop' };
    await expect(c.call('GET', '/v1/health')).rejects.toMatchObject({ code: 'UNREACHABLE' });
    expect(c.down).toBe(true);
    const t0 = Date.now();
    await expect(c.call('GET', '/v1/health', { fast: true })).rejects.toMatchObject({ code: 'UNREACHABLE' });
    expect(Date.now() - t0).toBeLessThan(50);
    // background calls still try, and a success clears the mark
    expect(await c.call('GET', '/v1/health')).toMatchObject({ ok: true });
    expect(c.down).toBe(false);
    // an empty 502 (tailscale serve got nothing from the server) is "didn't answer", not a server error
    mock.state.failNext = { count: 1, how: 'gateway' };
    await expect(c.call('GET', '/v1/health')).rejects.toMatchObject({ code: 'UNREACHABLE' });
    expect(c.down).toBe(true);
  });
});

describe('vault uploads and packs (mock server, answering like the real one)', () => {
  it('uploads in ~4 MB chunks with the hash, resumes where the server stopped, and finishes the item with X-Last', async () => {
    mock = await startVaultMock();
    const { c } = client(mock);
    await c.pair(mock.url, mock.code(), 'x');
    const big = new Uint8Array(randomBytes(UPLOAD_CHUNK * 2 + 1234));
    let small = new Uint8Array(demoPage('p2'));
    const files = [
      { name: '0001.jpg', readBase64: () => Buffer.from(big).toString('base64') },
      { name: '0002.jpg', readBase64: () => Buffer.from(small).toString('base64') },
    ];
    // A broken transfer: the server holds the first chunk of the big file under its hash.
    const shaBig = sha256Hex(big);
    await c.request('PUT', '/v1/upload/main/manga/src%3As1/c1/0001.jpg', { bodyBase64: base64Encode(big.subarray(0, UPLOAD_CHUNK)), headers: { 'Content-Range': `bytes 0-${UPLOAD_CHUNK - 1}/${big.length}`, 'X-Sha256': shaBig } });
    const before = mock.state.log.length;
    // …and one chunk PUT drops on the way: retried in place.
    mock.state.failNext = { count: 1, how: 'drop', match: /^PUT .*0001\.jpg$/ };
    const r = await uploadItem(c, 'main', 'manga', 'src:s1', 'c1', files, () => false);
    const puts = mock.state.log.slice(before).filter((l) => l.startsWith('PUT') && l.endsWith('0001.jpg')).length;
    expect(puts).toBe(3); // resumed: chunks 2 and 3 only (+1 retry of the dropped one)
    expect(r).toEqual({ files: 2, bytes: big.length - UPLOAD_CHUNK + small.length, incomplete: false });
    const it = mock.state.series.get('src:s1')?.items.get('c1');
    expect(it?.files?.map((f) => f.name)).toEqual(['0001.jpg', '0002.jpg']);
    expect(sha256Hex(new Uint8Array(it!.files![0]!.data))).toBe(shaBig);
    // A second run sends one byte per file to confirm (HEAD says done; the same hash answers 200).
    const again = await uploadItem(c, 'main', 'manga', 'src:s1', 'c1', files, () => false);
    expect(again.bytes).toBe(0);
    // The page changed on the phone: done under another hash → 409 at byte 0 → sent again whole.
    small = new Uint8Array(demoPage('p2-new', 3000));
    const changed = await uploadItem(c, 'main', 'manga', 'src:s1', 'c1', files, () => false);
    expect(changed.bytes).toBe(3000);
    expect(mock.state.series.get('src:s1')?.items.get('c1')?.files?.[1]?.data.length).toBe(3000);
  });

  it('leaves an item unfinished when a page is gone from the phone (no X-Last)', async () => {
    mock = await startVaultMock();
    const { c } = client(mock);
    await c.pair(mock.url, mock.code(), 'x');
    const r = await uploadItem(c, 'main', 'manga', 'src:s2', 'c1', [{ name: '0001.jpg', readBase64: () => Buffer.from(demoPage('a')).toString('base64') }, { name: '0002.jpg', readBase64: () => null }], () => false);
    expect(r.incomplete).toBe(true);
    expect(mock.state.series.get('src:s2')?.items.get('c1')).toBeUndefined();
  });

  it('won’t upload on an app build without binary bodies', async () => {
    mock = await startVaultMock();
    const { c } = client(mock, memStore(), false);
    await c.pair(mock.url, mock.code(), 'x');
    await expect(uploadItem(c, 'main', 'manga', 'a:b', 'c', [{ name: '0001.jpg', readBase64: () => 'AAAA' }], () => false)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  it('fetches a 100-page pack in Range pieces (manifest in the tar), checks every file, and says how long parsing took', async () => {
    mock = await startVaultMock();
    const { c } = client(mock);
    await c.pair(mock.url, mock.code(), 'x');
    const pages = Array.from({ length: 100 }, (_, i) => ({ name: pageName(i, 'jpg'), data: demoPage(`pg${i}`, 60_000) }));
    mock.addSeries({ ref: 'src:s1', kind: 'manga', items: [{ item: 'c1', files: pages }] });
    const before = mock.state.log.length;
    const p = await fetchPack(c, 'main', 'manga', 'src:s1', ['c1'], () => performance.now());
    expect(p.files.map((f) => f.name)).toEqual(pages.map((_, i) => `${String(i + 1).padStart(3, '0')}.webp`)); // phone variants
    expect(p.files.every((f) => f.item === 'c1' && f.w === 800 && f.h === 1200)).toBe(true);
    expect(p.bytes).toBeGreaterThan(6_000_000);
    expect(mock.state.log.slice(before).filter((l) => l.startsWith('GET /v1/pack')).length).toBe(2); // 4 MB pieces
    expect(p.parseMs).toBeLessThan(2000);
    // the native hash (CryptoKit on the phone; Node's here) gives the same files
    const native = await fetchPack(c, 'main', 'manga', 'src:s1', ['c1'], () => performance.now(), () => false, (b64) => createHash('sha256').update(Buffer.from(b64, 'base64')).digest('hex'));
    expect(native.files.map((f) => f.sha256)).toEqual(p.files.map((f) => f.sha256));
    expect(native.files[5]!.base64).toBe(Buffer.from(pages[5]!.data).toString('base64'));
  });

  it('takes several items in one pack (manifest in the header), and starts over once when the pack changes mid-way', async () => {
    mock = await startVaultMock();
    const { c } = client(mock);
    await c.pair(mock.url, mock.code(), 'x');
    const ch = (n: number, size: number): { name: string; data: Buffer }[] => Array.from({ length: 3 }, (_, i) => ({ name: pageName(i, 'jpg'), data: demoPage(`c${n}-${i}`, size) }));
    mock.addSeries({ ref: 'src:s/1', kind: 'manga', items: [{ item: 'c,1', files: ch(1, 2000) }, { item: 'c/2', files: ch(2, 2000) }, { item: 'big', files: ch(3, 2_000_000) }] });
    const two = await fetchPack(c, 'main', 'manga', 'src:s/1', ['c,1', 'c/2'], () => 0);
    expect(two.files.map((f) => `${f.item}|${f.name}`)).toEqual(['c,1|001.webp', 'c,1|002.webp', 'c,1|003.webp', 'c/2|001.webp', 'c/2|002.webp', 'c/2|003.webp']);
    // The pack changes after the first 4 MB piece: If-Range no longer matches, the server sends it all from byte 0.
    let calls = 0;
    const wrapped = {
      request: async (...a: Parameters<VaultClient['request']>) => {
        const r = await c.request(...a);
        if (++calls === 1) mock!.state.packVersion++;
        return r;
      },
    } as unknown as VaultClient;
    const big = await fetchPack(wrapped, 'main', 'manga', 'src:s/1', ['big'], () => 0);
    expect(big.files.length).toBe(3);
    expect(calls).toBe(4); // piece 1, the changed whole (dropped), then 2 pieces again
  });

  it('refuses a pack whose file doesn’t match its manifest, or misses one', async () => {
    const pages = [0, 1].map((i) => ({ name: `0/00${i + 1}.webp`, data: new Uint8Array(demoPage(`m${i}`, 6000)) }));
    const tar = makeTar(pages);
    const header = (rows: unknown): Record<string, string> => ({ 'x-pack-manifest': Buffer.from(JSON.stringify(rows)).toString('base64') });
    const fake = {
      request: () => Promise.resolve({ status: 200, headers: header([{ item: 'c1', name: pages[0]!.name, sha256: sha256Hex(pages[0]!.data), bytes: 6000 }, { item: 'c1', name: pages[1]!.name, sha256: '0'.repeat(64), bytes: 6000 }]), base64: base64Encode(tar) }),
    } as unknown as VaultClient;
    await expect(fetchPack(fake, 'main', 'manga', 'src:s1', ['c1'], () => 0)).rejects.toThrow(/damaged/);
    const missing = { request: () => Promise.resolve({ status: 200, headers: header([{ item: 'c1', name: '0/zz.webp', sha256: '0'.repeat(64), bytes: 1 }]), base64: base64Encode(tar) }) } as unknown as VaultClient;
    await expect(fetchPack(missing, 'main', 'manga', 'src:s1', ['c1'], () => 0)).rejects.toThrow(/missing/);
    const none = { request: () => Promise.resolve({ status: 200, headers: {}, base64: base64Encode(tar) }) } as unknown as VaultClient;
    await expect(fetchPack(none, 'main', 'manga', 'src:s1', ['c1'], () => 0)).rejects.toThrow(/file list/);
  });
});

describe('vault pulls into Manhwa › Downloads', () => {
  function memSlot(): JsonSlot & { text: string | null } {
    const s = { text: null as string | null, read: () => Promise.resolve(s.text), write: (t: string) => ((s.text = t), Promise.resolve()) };
    return s;
  }
  function memFolder(): MangaDownloadFolder & { files: Map<string, Map<string, string>> } {
    const files = new Map<string, Map<string, string>>();
    return {
      files,
      ids: () => [...files.keys()],
      size: (id, name) => (files.get(id)?.get(name)?.length ?? 0),
      read: (id, name) => files.get(id)?.get(name) ?? null,
      readBase64: (id, name) => files.get(id)?.get(name) ?? null,
      write: (id, name, data) => {
        let d = files.get(id);
        if (!d) files.set(id, (d = new Map<string, string>()));
        d.set(name, data);
      },
      remove: (id) => void files.delete(id),
    };
  }
  const mk = (): { dl: MangaDownloads; folder: ReturnType<typeof memFolder>; state: ReturnType<typeof memSlot> } => {
    const folder = memFolder();
    const state = memSlot();
    const dl = new MangaDownloads({
      state,
      settings: memSlot(),
      folder,
      now: () => 5_000,
      log: () => undefined,
      chapter: (_s, _m, key) => Promise.resolve({ key }),
      pages: () => Promise.resolve([]),
      image: () => Promise.reject(new Error('no network in this test')),
      cap: () => Promise.resolve(2),
    });
    return { dl, folder, state };
  };

  it('a pulled chapter is a finished download: same folder, page names, .chapter.json, badges and offline list', async () => {
    const { dl, folder, state } = mk();
    const files = [0, 1, 2].map((i) => ({ name: pageName(i, 'jpg'), base64: Buffer.from(demoPage(`x${i}`)).toString('base64') }));
    expect(await dl.adopt({ sourceId: 'src', manga: { key: 's1', title: 'Demo' }, chapter: { key: 'c1', title: 'Chapter 1', number: 1 }, files })).toBe(true);
    const id = downloadId('src', 's1', 'c1');
    expect([...folder.files.get(id)!.keys()].sort()).toEqual(['.chapter.json', '0001.jpg', '0002.jpg', '0003.jpg']);
    const s = await dl.list();
    expect(s.queue).toEqual([]);
    expect(s.series).toEqual([expect.objectContaining({ sourceId: 'src', key: 's1', chapters: 1 })]);
    expect(Object.keys((await dl.series('src', 's1')).saved)).toEqual(['c1']);
    expect((await dl.hooks().savedKeys('src', 's1')).has('c1')).toBe(true);
    expect((await dl.hooks().offlineChapters('src', 's1')).map((c) => c.key)).toEqual(['c1']);
    expect((await dl.hooks().counts()).get('src\u0001s1')).toBe(1);
    expect(await dl.local('src', 's1', 'c1')).not.toBeNull();
    expect(await dl.doneChapters()).toEqual([{ sourceId: 'src', key: 's1', chapterKey: 'c1', id, names: ['0001.jpg', '0002.jpg', '0003.jpg'], bytes: expect.any(Number) as number }]);
    // already saved: nothing written again
    expect(await dl.adopt({ sourceId: 'src', manga: { key: 's1', title: 'Demo' }, chapter: { key: 'c1' }, files })).toBe(false);
    // the queue file is rebuilt from the folder alone (like any download), e.g. after the state file is lost
    const again = mk();
    for (const [k, v] of folder.files) again.folder.files.set(k, new Map(v));
    expect(state.text).toContain('c1');
    expect((await again.dl.hooks().savedKeys('src', 's1')).has('c1')).toBe(true);
  });

  it('refuses a file that isn’t an image and leaves nothing behind', async () => {
    const { dl, folder } = mk();
    await expect(dl.adopt({ sourceId: 'src', manga: { key: 's1', title: 'Demo' }, chapter: { key: 'c2' }, files: [{ name: '0001.html', base64: Buffer.from('<html>').toString('base64') }] })).rejects.toThrow();
    expect(folder.files.size).toBe(0);
  });
});
