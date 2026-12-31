/**
 * Private web updates from the paired home server ("vault", CONTRACT.md 2026-12-31 "app files from the vault"): the
 * same signed manifest and pack the owner's PC publishes (lan.ts), served at
 *   GET <vault>/v1/app/ota/manifest.json   (ETag, If-None-Match → 304)
 *   GET <vault>/v1/app/ota/<pack.url>      (gzip on the wire)
 * with the vault's device token as a Bearer header. Run by ota.ts (checkPrivate: the vault first, then the PC).
 *
 * Rules (tests/ota-vault.test.ts):
 *   - dormant until this iPhone is paired (vault/state.json, written by src/core/vault/client.ts); it takes effect by
 *     itself once the pairing file exists and stops when it goes;
 *   - exactly ONE https origin is allowed besides the PC's private-IPv4 address: the paired server's own scheme, host
 *     and port, under /v1/app/ota/ (not any ts.net host, never plain http);
 *   - the token goes only to that origin and that path (manifest and pack), never to the PC or anywhere else, and is
 *     never logged or shown;
 *   - manifests verify with OTA_LAN_PUBLIC_KEY (the PC's key: the bytes are the PC's) and packs by the signed sha256,
 *     exactly like the PC source;
 *   - a 401 (the token was revoked) switches the vault source off until the iPhone pairs again (a new pairing has a
 *     new token, so `key` changes).
 */
import { parseHttpUrl, resolveLanPackUrl } from './lan.ts';
import { canonicalUrl, vaultBase, vaultUrlProblem } from '../vault/url.ts';

/** The pairing file (local store), the same path as src/core/vault/client.ts STATE_FILE (a test checks). */
export const VAULT_PAIRING_FILE = 'vault/state.json';
/** Under ota/: { version: 1, key, etag?, lastOk?, lastError?, refused? } (device-only, like lan.json). */
export const VAULT_OTA_STATE_FILE = 'vault.json';
export const VAULT_OTA_PATH = '/v1/app/ota/';
/** After a failed vault check (Tailscale off, box down): skip it this long, doubling to VAULT_MAX_RETRY_MS. */
export const VAULT_RETRY_MS = 2 * 60_000;
export const VAULT_MAX_RETRY_MS = 30 * 60_000;

export interface VaultPairing {
  /** scheme://host[:port][/path] without a trailing slash (vaultBase): the API root. */
  base: string;
  token: string;
  /** Identifies this pairing (pairedAt + a token fingerprint): a new pairing has a new key. */
  key: string;
}

export interface VaultOtaState {
  version: 1;
  key: string;
  etag?: string;
  lastOk?: number;
  lastError?: string;
  /** The server answered 401 to this pairing's token: off until the iPhone pairs again. */
  refused?: boolean;
}

/**
 * The paired server from the pairing file's text, or null: not paired, a broken file, or a server the OTA source may
 * not use (only https; the same address rules as pairing, loopback never).
 */
export function readVaultPairing(text: string | null, fingerprint: (token: string) => string): VaultPairing | null {
  if (!text) return null;
  try {
    const o = JSON.parse(text) as { version?: unknown; url?: unknown; token?: unknown; pairedAt?: unknown };
    if (!o || o.version !== 1 || typeof o.url !== 'string' || typeof o.token !== 'string' || !o.token) return null;
    if (vaultUrlProblem(o.url) !== null || parseHttpUrl(o.url)?.scheme !== 'https') return null;
    const pairedAt = typeof o.pairedAt === 'number' ? o.pairedAt : 0;
    return { base: vaultBase(o.url), token: o.token, key: `${pairedAt}:${fingerprint(o.token)}` };
  } catch {
    return null;
  }
}

export function vaultManifestUrl(p: VaultPairing): string {
  return `${p.base}${VAULT_OTA_PATH}manifest.json`;
}

/** Why `url` isn't on the paired server's update path (https, its exact host and port, /v1/app/ota/…), or null. */
export function vaultOtaUrlProblem(url: string, p: VaultPairing): string | null {
  const u = parseHttpUrl(url);
  const base = parseHttpUrl(p.base);
  if (!u || !base) return 'not a plain https address';
  if (u.scheme !== 'https' || base.scheme !== 'https') return 'not https';
  if (u.host !== base.host || u.port !== base.port) return 'not the paired home server';
  const c = canonicalUrl(url);
  if (!c || !c.startsWith(`${p.base}${VAULT_OTA_PATH}`)) return 'not an update address on the home server';
  return null;
}

/** The Bearer header for `url` when it is on the paired server's update path; nothing for any other address. */
export function vaultAuthFor(url: string, p: VaultPairing): Record<string, string> {
  return vaultOtaUrlProblem(url, p) === null ? { Authorization: `Bearer ${p.token}` } : {};
}

/** The pack a vault manifest names: next to the manifest (or an absolute URL there); null anywhere else. */
export function resolveVaultPackUrl(manifestUrl: string, ref: string, p: VaultPairing): string | null {
  const r = resolveLanPackUrl(manifestUrl, ref);
  return r && vaultOtaUrlProblem(r, p) === null ? r : null;
}

/** Skip time after `failures` failed checks in a row (1 → VAULT_RETRY_MS, doubling, capped). */
export function vaultBackoffMs(failures: number): number {
  return Math.min(VAULT_MAX_RETRY_MS, VAULT_RETRY_MS * 2 ** Math.max(0, failures - 1));
}

/** Any address in a message becomes <url> (native network errors name the URL). */
export function maskUrlsIn(s: string): string {
  return s.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"')]+/gi, '<url>').slice(0, 300);
}
