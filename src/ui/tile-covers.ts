/**
 * v1's cover component (Web Novels and Manhwa grids, lists and the series page) loads remote covers at tile size on
 * the phone: tools/v1-tile-covers.ts patches it to ask `globalThis.__TN_TILE__` first and fall back to its own
 * direct / proxied path if the relayed load fails. Imported before v1's UI evaluates (src/ui/main.ts).
 */
import { Capacitor } from '@capacitor/core';
import { probeTileImages, tileBackground, tileBox, tileImageUrl, tileImagesOn, watchTileScheme } from './tile-image.ts';

declare global {
  /** The tile-sized address for a v1 cover (kind = the cover's class: "hero-cover", "backdrop", ...), or null. */
  var __TN_TILE__: ((url: string, kind: string) => string | null) | undefined;
}

/** Covers are 2:3. The series page's own cover is about half the screen wide; every other one a third or less. */
export function coverTileUrl(url: string, kind: string, native = tileImagesOn()): string | null {
  const box = kind.includes('hero-cover') ? tileBox(2, 1.5) : tileBox(3, 1.5);
  return tileImageUrl(url, box, undefined, native, native ? tileBackground(kind) : undefined);
}

if (Capacitor.isNativePlatform()) {
  globalThis.__TN_TILE__ = (url, kind) => coverTileUrl(url, kind);
  void probeTileImages();
  // A scheme or Appearance change: tiles on screen switch to the new colour's copy (every tile kind, one place).
  watchTileScheme();
}
