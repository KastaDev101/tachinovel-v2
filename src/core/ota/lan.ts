/**
 * Private web updates from the owner's PC over home Wi-Fi (personal flavor; run by ota.ts and lan-poller.ts).
 *
 * The PC (tools/ota-lan.ts → the private build server) publishes `manifest.json` + a pack under
 * http://<pc>/<secret>/ota/. The phone learns that address once from a deep link
 * (tachinovel://update-source?url=…, SceneDelegate.swift → core `ota.setSource`) and keeps it in
 * <local store>/ota/lan.json: device-only, never in backups, never shown in full (the UI only says "on" and the PC's
 * address without the secret path).
 *
 * Rules (tests/ota-lan.test.ts):
 *   - the source URL is http(s) to a private IPv4 host (192.168.x.x, 10.x.x.x, 172.16–31.x.x), no user info, no
 *     query, and ends in /manifest.json; plain http is accepted ONLY here (the GitHub source stays https);
 *   - its manifests verify ONLY with OTA_LAN_PUBLIC_KEY (public-key.ts), never with the GitHub key, and the GitHub
 *     source never trusts the LAN key;
 *   - the pack is a bare file name next to the manifest, or an absolute URL on the manifest's own origin.
 */

export const LAN_STATE_FILE = 'lan.json';
/** While the app is on screen and the PC answered last time. */
export const LAN_POLL_MS = 15_000;
/** After a failed check (away from home, PC off): try again this much later, or at the next return to the app. */
export const LAN_RETRY_MS = 2 * 60_000;
/** The manifest is small and the PC is one hop away: anything slower means it isn't there. */
export const LAN_MANIFEST_TIMEOUT_MS = 4_000;
export const LAN_PACK_TIMEOUT_MS = 60_000;
/** The LAN pack also carries the private sources (gzip on the wire). */
export const LAN_MAX_PACK_BYTES = 48 * 1024 * 1024;
const MAX_URL = 512;

export interface LanState {
  version: 1;
  url: string;
  /** The manifest's ETag, for a conditional request. */
  etag?: string;
  lastOk?: number;
  lastError?: string;
}

export interface HttpUrl {
  scheme: 'http' | 'https';
  host: string;
  port: number;
  /** Path, starting with "/". */
  path: string;
  /** scheme://host:port (port always written). */
  origin: string;
}

/** RFC 1918 private IPv4 only (10/8, 172.16/12, 192.168/16), dotted decimal without leading zeros. */
export function isPrivateLanIPv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  const n: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || (p.length > 1 && p.startsWith('0'))) return false;
    const v = Number(p);
    if (v > 255) return false;
    n.push(v);
  }
  const [a, b] = n as [number, number, number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Strict parse of an absolute http(s) URL without user info, query or fragment; null otherwise. */
export function parseHttpUrl(url: string): HttpUrl | null {
  if (typeof url !== 'string' || url.length > MAX_URL) return null;
  const m = /^(https?):\/\/([A-Za-z0-9.-]+)(?::(\d{1,5}))?(\/[A-Za-z0-9._~\-/%]*)?$/.exec(url);
  if (!m) return null;
  const scheme = (m[1] as string).toLowerCase() as 'http' | 'https';
  const host = (m[2] as string).toLowerCase();
  const port = m[3] ? Number(m[3]) : scheme === 'https' ? 443 : 80;
  if (!(port >= 1 && port <= 65_535)) return null;
  const path = m[4] ?? '/';
  if (path.split('/').some((s) => s === '..' || s === '.')) return null;
  return { scheme, host, port, path, origin: `${scheme}://${host}:${port}` };
}

/** Why `url` can't be the private update source, or null when it can. */
export function lanSourceProblem(url: string): string | null {
  const u = parseHttpUrl(url);
  if (!u) return 'not a plain http(s) address';
  if (!isPrivateLanIPv4(u.host)) return 'not a home-network address (192.168.x.x, 10.x.x.x or 172.16–31.x.x)';
  if (!u.path.endsWith('/manifest.json')) return 'not an update manifest address';
  return null;
}

/** The PC part of the source, safe to show ("192.168.1.22"): never the secret path. */
export function lanSourceLabel(url: string): string | null {
  const u = parseHttpUrl(url);
  return u ? u.host : null;
}

/**
 * Where the pack named by a LAN manifest lives: a bare file name resolves next to the manifest; an absolute URL must
 * be on the manifest's own origin (scheme, host and port). Null when neither.
 */
export function resolveLanPackUrl(manifestUrl: string, ref: string): string | null {
  const base = parseHttpUrl(manifestUrl);
  if (!base || typeof ref !== 'string') return null;
  if (/^[A-Za-z0-9._-]{1,120}$/.test(ref) && ref !== '.' && ref !== '..') {
    return `${base.origin}${base.path.slice(0, base.path.lastIndexOf('/') + 1)}${ref}`;
  }
  const u = parseHttpUrl(ref);
  if (!u || u.origin !== base.origin) return null;
  return `${u.origin}${u.path}`;
}

/** Where pack_ipa.py and tools/ota-lan.ts note the private sources' fingerprint (next to the gallery sources). */
export const PACK_ID_FILE = 'media-sources/pack.json';

/** The running bundle's private-sources fingerprint ('' when the app file has none: packed before it existed). */
export function readPackedPrivateId(read: (rel: string) => string | null): string {
  try {
    const t = read(PACK_ID_FILE);
    const id = t ? (JSON.parse(t) as { privateId?: unknown }).privateId : undefined;
    return typeof id === 'string' && /^[0-9a-f]{8,64}$/.test(id) ? id : '';
  } catch {
    return '';
  }
}
