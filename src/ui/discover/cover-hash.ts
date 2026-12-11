/**
 * Cover fingerprints for the borderline "same series?" calls (series-match.ts): a 64-bit difference hash of the cover
 * shrunk to 9x8 grey pixels. Only asked for when two titles are borderline, only for covers the page may read
 * (CORS: a cover whose host doesn't allow it taints the canvas and counts as unreadable), and cached for the run.
 */
import { dhashFromGray } from './series-match.ts';

const cache = new Map<string, string | null>();
const inflight = new Map<string, Promise<string | null>>();

/** The cached hash: a hex string, null (unreadable), or undefined (not looked at yet). */
export function cachedCoverHash(url: string): string | null | undefined {
  return cache.get(url);
}

function remember(url: string, h: string | null): string | null {
  if (cache.size > 3000) cache.clear();
  cache.set(url, h);
  return h;
}

/** Loads one cover and hashes it (null when it can't load, isn't readable, or takes longer than `timeoutMs`). */
export function coverHash(url: string, timeoutMs = 2500): Promise<string | null> {
  const known = cache.get(url);
  if (known !== undefined) return Promise.resolve(known);
  const running = inflight.get(url);
  if (running) return running;
  if (typeof Image === 'undefined' || typeof document === 'undefined' || !/^(?:https?:|data:image\/|blob:)/i.test(url)) return Promise.resolve(remember(url, null));
  const p = new Promise<string | null>((resolve) => {
    const img = new Image();
    let done = false;
    const finish = (h: string | null): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      inflight.delete(url);
      resolve(remember(url, h));
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    if (!/^data:/i.test(url)) img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = 9;
        c.height = 8;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        if (!ctx) return finish(null);
        ctx.drawImage(img, 0, 0, 9, 8);
        const px = ctx.getImageData(0, 0, 9, 8).data;
        const gray = new Array<number>(72);
        for (let i = 0; i < 72; i++) gray[i] = 0.299 * (px[i * 4] as number) + 0.587 * (px[i * 4 + 1] as number) + 0.114 * (px[i * 4 + 2] as number);
        finish(dhashFromGray(gray));
      } catch {
        finish(null); // a tainted canvas: the host doesn't allow reading it
      }
    };
    img.onerror = () => finish(null);
    img.src = url;
  });
  inflight.set(url, p);
  return p;
}

/** Hashes several covers, at most `limit` at once. */
export async function coverHashes(urls: readonly string[], limit = 4): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < urls.length) await coverHash(urls[next++] as string);
  };
  await Promise.all(Array.from({ length: Math.min(limit, urls.length) }, worker));
}
