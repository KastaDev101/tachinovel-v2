/**
 * Moving files between the phone and the home server (CONTRACT.md "Upload", "Fast transfer to the phone" and its
 * "Changes" of 2026-12-17, as the server implements them):
 *   upload    PUT /v1/upload/{scope}/{kind}/{ref}/{item}/{name}: ~4 MB chunks with Content-Range and the whole file's
 *             SHA-256 (hex) in X-Sha256. HEAD first: 404 = nothing yet, else X-Received + X-Done; a chunk at the
 *             wrong offset gets 409 with the server's X-Received (we continue from there); a hash mismatch resets the
 *             file to byte 0. The item's last file carries `X-Last: 1`: the server then lists the item's files and
 *             marks it onServer. Needs the native HTTP's binary body (bodyBase64): CI build.
 *   pack      GET /v1/pack/{scope}/{kind}/{ref}?items=a,b: an uncompressed tar whose first entry is manifest.json,
 *             then "<index of the item>/<file>". X-Pack-Manifest is that JSON in base64 ([{item, name, sha256, bytes,
 *             w?, h?}]) or `in-tar` when too big for a header. Fetched in 4 MB Range pieces with If-Range (a pack
 *             that changed meanwhile answers 200 from byte 0: started over once), parsed as it arrives (tar.ts),
 *             every file checked against the manifest.
 */
import { base64Decode, base64Encode, sha256Hex, utf8Decode } from './bytes.ts';
import { VaultError, type VaultClient, type VaultHttpResponse } from './client.ts';
import { TarReader } from './tar.ts';
import { seg } from './url.ts';

/** Bytes per upload PUT: a multiple of 3, so each piece is a plain slice of the file's base64 (no decoding in JS). */
export const UPLOAD_CHUNK = 3 * 1_398_101;
export const PACK_CHUNK = 4 * 1024 * 1024;
const TRIES = 3;
const RETRY = new Set(['UNREACHABLE', 'TIMEOUT', 'BUSY', 'SERVER']);

export type VaultScope = 'main' | 'ero';
export type VaultKind = 'manga' | 'novel' | 'anime' | 'gallery';

export interface UploadFile {
  name: string;
  /** The file as base64, read lazily (one file in memory at a time); null when it's gone. */
  readBase64(): string | null;
}

export interface UploadResult {
  /** Files the server has now. */
  files: number;
  /** Bytes sent this time. */
  bytes: number;
  /** True when a file was missing or empty on the phone: the item was left unfinished (no X-Last). */
  incomplete: boolean;
}

/** Byte length of standard base64 (no whitespace). */
export function base64Bytes(b64: string): number {
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - pad;
}

/** SHA-256 (hex) of base64 bytes: natively when the app can (CryptoKit), else in JS. */
export type HashBase64 = (b64: string) => string;
export const jsHashBase64: HashBase64 = (b64) => sha256Hex(base64Decode(b64));

async function retried<T>(run: () => Promise<T>): Promise<T> {
  for (let tries = 0; ; ) {
    try {
      return await run();
    } catch (err) {
      if (++tries >= TRIES || !(err instanceof VaultError) || !RETRY.has(err.code)) throw err;
    }
  }
}

/** The server's resume point after a 409 (null when the error is something else). */
function conflictAt(err: unknown): number | null {
  if (!(err instanceof VaultError) || err.status !== 409) return null;
  const n = Number(err.headers['x-received']);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/**
 * One file, resumable. `last`: the item's last file (its final chunk carries X-Last: 1). Returns bytes sent
 * (0 when the server already had it whole).
 */
export async function uploadFile(c: VaultClient, path: string, b64: string, sha: string, last: boolean): Promise<number> {
  const size = base64Bytes(b64);
  if (size === 0) throw new VaultError('BAD_REQUEST', 'An empty file can’t be uploaded.');
  let bytes: Uint8Array | null = null;
  const piece = (a: number, z: number): string => {
    if (a % 3 === 0 && (z === size || z % 3 === 0)) return b64.slice((a / 3) * 4, z === size ? b64.length : (z / 3) * 4);
    // A resume point off a 3-byte edge (another client's chunking): slice the bytes instead.
    bytes ??= base64Decode(b64);
    return base64Encode(bytes.subarray(a, z));
  };
  const put = (a: number, z: number): Promise<VaultHttpResponse> =>
    c.request('PUT', path, {
      bodyBase64: piece(a, z),
      headers: { 'Content-Range': `bytes ${a}-${z - 1}/${size}`, 'X-Sha256': sha, 'Content-Type': 'application/octet-stream', ...(last && z === size ? { 'X-Last': '1' } : {}) },
      timeoutMs: 120_000,
    });
  let from = 0;
  let done = false;
  try {
    const h = await c.request('HEAD', path, { timeoutMs: 10_000 });
    done = h.headers['x-done'] === '1';
    const got = Number(h.headers['x-received'] ?? '0');
    if (!done && Number.isFinite(got) && got > 0 && got < size) from = got;
  } catch (err) {
    if (!(err instanceof VaultError) || err.code !== 'NOT_FOUND') throw err;
  }
  if (done) {
    // Done with which hash? One byte at the end asks: the same file answers 200, another one 409 (start over).
    try {
      await retried(() => put(size - 1, size));
      return 0;
    } catch (err) {
      const at = conflictAt(err);
      if (at === null) throw err;
      from = at;
    }
  }
  let sent = 0;
  let conflicts = 0;
  let restarted = false;
  while (from < size) {
    const a = from;
    const end = Math.min(size, a + UPLOAD_CHUNK);
    try {
      await retried(() => put(a, end));
    } catch (err) {
      const at = conflictAt(err);
      if (at !== null && at < size && ++conflicts <= 3) {
        from = at;
        continue;
      }
      // The whole file didn't hash right: the server dropped it; once more from byte 0.
      if (err instanceof VaultError && err.code === 'BAD_REQUEST' && end === size && !restarted) {
        restarted = true;
        from = 0;
        continue;
      }
      throw err;
    }
    sent += end - a;
    from = end;
  }
  return sent;
}

/** Every file of one item, in order; the last one finishes the item on the server (X-Last). */
export async function uploadItem(c: VaultClient, scope: VaultScope, kind: VaultKind, ref: string, item: string, files: readonly UploadFile[], stop: () => boolean, hash: HashBase64 = jsHashBase64): Promise<UploadResult> {
  const base = `/v1/upload/${scope}/${kind}/${seg(ref)}/${seg(item)}`;
  let bytes = 0;
  let n = 0;
  for (const [i, f] of files.entries()) {
    if (stop()) throw new VaultError('BUSY', 'Upload paused');
    const b64 = f.readBase64();
    // A page gone from the phone: leave the item unfinished rather than finish it with a hole.
    if (b64 === null || b64.length === 0) return { files: n, bytes, incomplete: true };
    bytes += await uploadFile(c, `${base}/${seg(f.name)}`, b64, hash(b64), i === files.length - 1);
    n++;
  }
  return { files: n, bytes, incomplete: false };
}

export interface PackManifestRow {
  item: string;
  /** "<index of the item>/<file>" in the tar. */
  name: string;
  sha256: string;
  bytes: number;
  w?: number;
  h?: number;
}

function manifestRows(v: unknown): PackManifestRow[] | null {
  if (!Array.isArray(v)) return null;
  const rows: PackManifestRow[] = [];
  for (const r of v) {
    if (!r || typeof r !== 'object') return null;
    const o = r as Record<string, unknown>;
    if (typeof o.name !== 'string' || typeof o.sha256 !== 'string' || typeof o.bytes !== 'number') return null;
    const item = typeof o.item === 'string' ? o.item : typeof o.item === 'number' ? String(o.item) : '';
    rows.push({ item, name: o.name, sha256: o.sha256.toLowerCase(), bytes: o.bytes, ...(typeof o.w === 'number' && typeof o.h === 'number' ? { w: o.w, h: o.h } : {}) });
  }
  return rows;
}

/** X-Pack-Manifest: base64 of the JSON list, `in-tar` (read manifest.json from the tar), or null when unusable. */
export function parsePackManifest(h: string | undefined): PackManifestRow[] | 'in-tar' | null {
  if (!h) return null;
  if (h.trim() === 'in-tar') return 'in-tar';
  try {
    const text = h.trimStart().startsWith('[') ? h : utf8Decode(base64Decode(h.trim()));
    return manifestRows(JSON.parse(text));
  } catch {
    return null;
  }
}

export interface PackFile {
  item: string;
  /** The file's own name (the tar's "<index>/" folder taken off). */
  name: string;
  data: Uint8Array;
  sha256: string;
  /** The file as base64 (what the downloads folder writes). */
  base64: string;
  w?: number;
  h?: number;
}

export interface PackResult {
  files: PackFile[];
  bytes: number;
  /** Time spent parsing and hashing (the core has no JIT; measured in tests/vault-core.test.ts). */
  parseMs: number;
}

/** Items of one series in one pack, resumable piece by piece; every file checked against the manifest. */
export async function fetchPack(
  c: VaultClient,
  scope: VaultScope,
  kind: VaultKind,
  ref: string,
  items: readonly string[],
  now: () => number,
  stop: () => boolean = () => false,
  /** Native SHA-256 of base64 bytes (CryptoKit, app builds from 2026-12-17); absent: hashed in JS while parsing. */
  hashBase64?: HashBase64,
): Promise<PackResult> {
  const path = `/v1/pack/${scope}/${kind}/${seg(ref)}`;
  // The server reads items=a,b after URL decoding, splits on commas, then decodes each.
  const query = { items: items.map((x) => encodeURIComponent(x)).join(',') };
  for (let restarts = 0; ; restarts++) {
    const reader = new TarReader({ hash: !hashBase64 });
    let manifest: PackManifestRow[] | 'in-tar' | null = null;
    let etag = '';
    let at = 0;
    let total = -1;
    let parseMs = 0;
    let changed = false;
    while (total < 0 || at < total) {
      if (stop()) throw new VaultError('BUSY', 'Transfer paused');
      const headers: Record<string, string> = { Range: `bytes=${at}-${at + PACK_CHUNK - 1}`, ...(at > 0 && etag ? { 'If-Range': etag } : {}) };
      const r = await retried(() => c.request('GET', path, { query, headers, responseType: 'base64', timeoutMs: 120_000 }));
      if (at > 0 && r.status === 200) {
        changed = true; // the pack changed since the first piece: its bytes start over
        break;
      }
      if (at === 0) {
        manifest = parsePackManifest(r.headers['x-pack-manifest']);
        etag = r.headers.etag ?? '';
        if (!manifest) throw new VaultError('SERVER', 'The pack came without its file list.');
      }
      const t0 = now();
      const bytes = base64Decode(r.base64 ?? '');
      if (r.status === 206) {
        const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(r.headers['content-range'] ?? '');
        if (!m || Number(m[1]) !== at) throw new VaultError('SERVER', 'The pack piece doesn’t fit.');
        total = Number(m[3]);
      } else {
        // No Range support: the whole pack in one answer.
        total = bytes.length;
      }
      reader.push(bytes);
      parseMs += now() - t0;
      at += bytes.length;
      if (bytes.length === 0) break;
    }
    if (changed) {
      if (restarts >= 1) throw new VaultError('SERVER', 'The pack kept changing.');
      continue;
    }
    if (reader.inFile) throw new VaultError('SERVER', 'The pack ended early.');
    const t0 = now();
    const byName = new Map(reader.files.map((f) => [f.name, f]));
    let rows = manifest;
    if (rows === 'in-tar') {
      const m = byName.get('manifest.json');
      rows = m ? manifestRows(JSON.parse(utf8Decode(m.data)) as unknown) : null;
      if (!rows) throw new VaultError('SERVER', 'The pack came without its file list.');
    }
    const files: PackFile[] = [];
    for (const row of rows ?? []) {
      const f = byName.get(row.name);
      if (!f) throw new VaultError('SERVER', 'The pack is missing a file.');
      const base64 = base64Encode(f.data);
      const sha = hashBase64 ? hashBase64(base64) : f.sha256;
      if (f.data.length !== row.bytes || sha !== row.sha256) throw new VaultError('SERVER', 'A file in the pack is damaged.');
      const slash = row.name.indexOf('/');
      const index = slash > 0 ? Number(row.name.slice(0, slash)) : 0;
      const item = row.item || items[index] || '';
      files.push({ item, name: slash > 0 ? row.name.slice(slash + 1) : row.name, data: f.data, sha256: sha, base64, ...(row.w !== undefined && row.h !== undefined ? { w: row.w, h: row.h } : {}) });
    }
    parseMs += now() - t0;
    return { files, bytes: at, parseMs };
  }
}
