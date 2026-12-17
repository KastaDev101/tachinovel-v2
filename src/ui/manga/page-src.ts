/**
 * Where a reader page's <img> loads from on the phone: the app's native image relay, tnimg://i?u=<url>&h=<headers>
 * (ios/App/App/Native/Shell/MangaImageProxy.swift). It fetches the image natively with the source's headers (a
 * Referer the page can't send), the app's user agent and the cookies a passed site check left, so hosts that refuse
 * hotlinks or answer Cross-Origin-Resource-Policy still load, and WebKit lazy-loads, caches and frees the pages like
 * any image (no data: URL per page through the core and the bridge, no 30 s bridge timeout per page). Every answer
 * allows any origin, so the page loads it with crossOrigin="anonymous" and a canvas may read its pixels (Crop
 * Borders, Auto background). Elsewhere (the PC shell, demo pages, saved pages, text/web pages): null, and the
 * reader keeps its plain-URL / manga.image path, which is also the fallback when a relayed load fails.
 */
import { Capacitor } from '@capacitor/core';
import type { MangaPageImage } from './types.ts';

/**
 * This launch's relay record. A build whose page may not load tnimg: (or without the relay) fails every relayed page
 * at once; after RELAY_GIVE_UP failures and no success the reader stops asking it (no failed load per page first).
 */
const relay = { ok: 0, failed: 0 };
export const RELAY_GIVE_UP = 3;
export function relayLoaded(): void {
  relay.ok++;
}
export function relayFailed(): void {
  relay.failed++;
}
/** Tests. */
export function resetRelay(): void {
  relay.ok = 0;
  relay.failed = 0;
}

export function pageRelayUrl(p: MangaPageImage, native = Capacitor.isNativePlatform()): string | null {
  if (!native || p.local || p.text !== undefined || p.web || !/^https?:\/\//i.test(p.url)) return null;
  if (relay.ok === 0 && relay.failed >= RELAY_GIVE_UP) return null;
  // Home server pages carry its Bearer token; the relay only forwards Referer/Origin/User-Agent/Accept, so the
  // server would close the socket (a failed load per page, and the relay switched off for site pages after 3).
  // They load through the core instead (manga.image → the vault client adds the token itself).
  if (p.headers && Object.keys(p.headers).some((k) => k.toLowerCase() === 'authorization')) return null;
  try {
    const h = btoa(JSON.stringify(p.headers ?? {}));
    return `tnimg://i?u=${encodeURIComponent(p.url)}&h=${encodeURIComponent(h)}`;
  } catch {
    // A header value outside Latin-1 (btoa throws): the core path sends it instead.
    return null;
  }
}
