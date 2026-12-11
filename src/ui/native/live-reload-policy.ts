/**
 * Live Reload rules (Settings › Developer › Live Reload, personal flavor): the iPhone loads the web UI and the core JS
 * from the PC (`npm run dev:phone`, tools/dev-phone.ts) over home Wi-Fi. Pure functions, no imports: the UI screen
 * (live-reload.ts) checks what is typed with them, the PC server (tools/live-reload/server.ts) uses the same code, and
 * ios/App/App/Native/Core/LiveReload*.swift mirrors them (tests/live-reload.test.ts checks the Swift side keeps the
 * same constants and rules).
 *
 *   - Only private (RFC 1918: 10/8, 172.16/12, 192.168/16) and link-local (169.254/16) IPv4 PC addresses.
 *   - Every request carries the pairing code the PC prints (header X-Live-Token): nothing else on the network can
 *     push code to the phone.
 *   - One build at a time: every downloaded file must match the manifest's SHA-256, so the UI and the core always come
 *     from the same build; a file that doesn't match refuses the whole build.
 */

export const LIVE_DEFAULT_PORT = 5174;
export const LIVE_TOKEN_HEADER = 'x-live-token';
/** No 0/O, 1/I/L: the code is read off a PC screen and typed on a phone. */
export const LIVE_TOKEN_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const LIVE_TOKEN_LENGTH = 8;
/** Manifest format version (LiveReloadSync.swift accepts only this). */
export const LIVE_MANIFEST_VERSION = 1;
/** Limits the phone enforces on a manifest (a PC build is ~25 files, ~4 MB). */
export const LIVE_MAX_FILES = 500;
export const LIVE_MAX_BYTES = 64 * 1024 * 1024;

export interface LiveHost {
  ip: string;
  port: number;
}

/** Dotted IPv4 → its four numbers, or null (no leading zeros, no extra parts). */
function ipv4Parts(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/** RFC 1918 private or 169.254/16 link-local. */
export function isPrivateIPv4(ip: string): boolean {
  const p = ipv4Parts(ip);
  if (!p) return false;
  const [a = -1, b = -1] = p;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/** Loopback (the PC server also answers itself) or a private/link-local peer; IPv4-mapped IPv6 is unwrapped. */
export function isAllowedPeer(address: string | undefined | null): boolean {
  if (!address) return false;
  const ip = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
  if (ip === '::1') return true;
  const p = ipv4Parts(ip);
  if (p?.[0] === 127) return true;
  return isPrivateIPv4(ip);
}

/** "192.168.1.23" or "192.168.1.23:5174" (spaces and a pasted "http://" or trailing "/" tolerated) → the PC, or null. */
export function parseLiveHost(text: string): LiveHost | null {
  const t = text
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  const m = /^([0-9.]+)(?::(\d{1,5}))?$/.exec(t);
  if (!m?.[1]) return null;
  const port = m[2] === undefined ? LIVE_DEFAULT_PORT : Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return isPrivateIPv4(m[1]) ? { ip: m[1], port } : null;
}

export function formatLiveHost(h: LiveHost): string {
  return `${h.ip}:${h.port}`;
}

/** What was typed → the code as the PC compares it: upper case, without spaces or dashes. */
export function normalizeToken(text: string | null | undefined): string {
  return (text ?? '').toUpperCase().replace(/[\s-]+/g, '');
}

export function isValidToken(token: string): boolean {
  return token.length === LIVE_TOKEN_LENGTH && [...token].every((c) => LIVE_TOKEN_ALPHABET.includes(c));
}

/** "ABCDEFGH" → "ABCD-EFGH" (easier to read off the PC screen). */
export function displayToken(token: string): string {
  return token.length === LIVE_TOKEN_LENGTH ? `${token.slice(0, 4)}-${token.slice(4)}` : token;
}

/** A served file's path: relative, forward slashes, plain characters, no "." or ".." parts. */
export function isSafeLivePath(p: string): boolean {
  if (!p || p.length > 200 || p.startsWith('/') || !/^[A-Za-z0-9._/-]+$/.test(p)) return false;
  return p.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

export interface LiveManifestFile {
  path: string;
  sha256: string;
  size: number;
}

export interface LiveManifest {
  v: number;
  /** Id of this build (from both hashes). */
  build: string;
  /** SHA-256 over core/** (what the native JSContext runs): a change restarts the core. */
  coreHash: string;
  /** SHA-256 over everything else (the page): a change reloads the page only. */
  uiHash: string;
  /** ISO time the build finished on the PC. */
  builtAt: string;
  files: LiveManifestFile[];
}

/** Problems with a manifest itself (the phone refuses it), or [] when it can be downloaded. */
export function manifestProblems(m: LiveManifest): string[] {
  const out: string[] = [];
  if (m.v !== LIVE_MANIFEST_VERSION) out.push(`manifest version ${m.v}, this app reads ${LIVE_MANIFEST_VERSION}`);
  if (!/^[0-9a-f]{12,64}$/.test(m.build)) out.push('bad build id');
  if (m.files.length === 0 || m.files.length > LIVE_MAX_FILES) out.push(`${m.files.length} files`);
  const total = m.files.reduce((s, f) => s + f.size, 0);
  if (total > LIVE_MAX_BYTES) out.push(`${total} bytes`);
  const paths = new Set<string>();
  for (const f of m.files) {
    if (!isSafeLivePath(f.path)) out.push(`unsafe path ${JSON.stringify(f.path)}`);
    if (!/^[0-9a-f]{64}$/.test(f.sha256)) out.push(`bad hash for ${f.path}`);
    if (paths.has(f.path)) out.push(`duplicate ${f.path}`);
    paths.add(f.path);
  }
  for (const need of ['index.html', 'core/core.js']) if (!paths.has(need)) out.push(`missing ${need}`);
  return out;
}

export type LiveSyncCheck = { ok: true } | { ok: false; reason: string };

/**
 * The downloaded files (path → SHA-256 of the bytes received) against the manifest they were downloaded for. Any
 * missing, extra or different file refuses the build: the PC rebuilt mid-download, so the UI and the core would come
 * from two builds (the phone then fetches the new manifest and tries again, or keeps what it runs).
 */
export function checkLiveFiles(m: LiveManifest, got: Readonly<Record<string, string>>): LiveSyncCheck {
  const problems = manifestProblems(m);
  if (problems.length > 0) return { ok: false, reason: `bad manifest: ${problems.join(', ')}` };
  for (const f of m.files) {
    const h = got[f.path];
    if (h === undefined) return { ok: false, reason: `missing ${f.path}` };
    if (h !== f.sha256) return { ok: false, reason: `${f.path} is from another build (the PC rebuilt during the download)` };
  }
  const extra = Object.keys(got).find((p) => !m.files.some((f) => f.path === p));
  return extra ? { ok: false, reason: `unexpected ${extra}` } : { ok: true };
}

/** What a new PC build needs on the phone: a page reload, or a core restart first (its code changed, or none runs). */
export function liveSwapKind(runningCoreHash: string | null, next: Pick<LiveManifest, 'coreHash'>): 'page' | 'core' {
  return runningCoreHash === next.coreHash ? 'page' : 'core';
}

/** The pairing link in the PC's QR code: the iPhone Camera opens it in TachiNovel (DeepLinks → LiveReload.openLink). */
export function liveLink(host: LiveHost, token: string): string {
  return `tachinovel://live?host=${formatLiveHost(host)}&code=${token}`;
}
