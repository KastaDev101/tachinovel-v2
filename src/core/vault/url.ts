/**
 * Which addresses may be the home server (vault). It is reached only over Kasta's tailnet (CONTRACT.md "Hard rules" 2):
 *   - https to a `*.ts.net` name (tailscale serve's certificate): the normal case;
 *   - http(s) to a tailnet IP (100.64.0.0/10) or a home-network IP (RFC 1918): tests and a server without its name;
 *   - loopback (127.0.0.1) ONLY when the caller says so (the PC mock server in tests and demo mode).
 * No user info, no query, no fragment; the path is the API root (anything after it is ignored as "/").
 */
import { isPrivateLanIPv4, parseHttpUrl } from '../ota/lan.ts';

export interface VaultUrlOptions {
  /** Tests and demo mode only: http://127.0.0.1:<port>. */
  allowLoopback?: boolean;
}

/** Tailnet CGNAT range 100.64.0.0/10. */
export function isTailnetIPv4(ip: string): boolean {
  const m = /^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const [b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if ([m[1], m[2], m[3]].some((p) => (p as string).length > 1 && (p as string).startsWith('0'))) return false;
  return b >= 64 && b <= 127 && c <= 255 && d <= 255;
}

const TS_NET = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ts\.net$/;

/** Why `url` can't be the home server, or null when it can. */
export function vaultUrlProblem(url: string, opts: VaultUrlOptions = {}): string | null {
  const u = parseHttpUrl(url);
  if (!u) return 'not a plain http(s) address';
  if (u.scheme === 'https' && TS_NET.test(u.host)) return null;
  if (isTailnetIPv4(u.host) || isPrivateLanIPv4(u.host)) return null;
  if (opts.allowLoopback && u.scheme === 'http' && u.host === '127.0.0.1') return null;
  if (TS_NET.test(u.host)) return 'a tailnet name needs https';
  return 'not your home server (it must be its tailnet address)';
}

/** The API base: scheme://host:port plus the path without a trailing slash. */
export function vaultBase(url: string): string {
  const u = parseHttpUrl(url);
  if (!u) throw new Error('Bad home server address');
  const path = u.path.replace(/\/+$/, '');
  return `${u.scheme}://${u.host}${u.port === (u.scheme === 'https' ? 443 : 80) ? '' : `:${u.port}`}${path}`;
}

/**
 * `url` with its scheme and host lowercased and a default port dropped (query kept), so a server's own file address
 * compares equal to vaultBase()'s form; null when it isn't http(s).
 */
export function canonicalUrl(url: string): string | null {
  const m = /^(https?):\/\/([A-Za-z0-9.-]+)(?::(\d{1,5}))?([/?#].*)?$/.exec(url);
  if (!m) return null;
  const scheme = (m[1] as string).toLowerCase();
  const port = m[3] && Number(m[3]) !== (scheme === 'https' ? 443 : 80) ? `:${Number(m[3])}` : '';
  return `${scheme}://${(m[2] as string).toLowerCase()}${port}${m[4] ?? ''}`;
}

/** What the screen shows: the host only (never the token, never a path). */
export function vaultLabel(url: string): string {
  return parseHttpUrl(url)?.host ?? '';
}

/** Log lines: any URL becomes <url>. */
export function maskUrls(s: string): string {
  return s.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"')]+/gi, '<url>');
}

/** One path segment (a ref like "msite11:abc/def" or an item key). */
export function seg(s: string): string {
  return encodeURIComponent(s);
}
