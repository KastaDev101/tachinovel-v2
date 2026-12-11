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

export function pageRelayUrl(p: MangaPageImage, native = Capacitor.isNativePlatform()): string | null {
  if (!native || p.local || p.text !== undefined || p.web || !/^https?:\/\//i.test(p.url)) return null;
  try {
    const h = btoa(JSON.stringify(p.headers ?? {}));
    return `tnimg://i?u=${encodeURIComponent(p.url)}&h=${encodeURIComponent(h)}`;
  } catch {
    // A header value outside Latin-1 (btoa throws): the core path sends it instead.
    return null;
  }
}
