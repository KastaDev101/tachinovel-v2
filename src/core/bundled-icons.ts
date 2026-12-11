/**
 * Source icons packed into the app file next to the bundled sources (<prefix>icons.json, e.g.
 * public/manga-sources/icons.json), shared by the gallery, manga and anime services. The PC packer writes
 * `{ version: 1, icons: { <sourceId>: "data:image/png;base64,..." } }`, so a source's picture shows with no network
 * and no new native code (bundle.read is a UTF-8 text reader). A plain `{ <sourceId>: dataUrl }` map is accepted too.
 *
 * Read once per launch; anything malformed is skipped, and a source without an entry keeps its own declared icon URL,
 * then the letter badge.
 */

/** Same shape as the source ids the services accept. */
const ID = /^[A-Za-z0-9._:-]{1,80}$/;
/** Raster data URLs only (no SVG: it can carry script and the UI draws it in an <img> anyway). */
const DATA_URL = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
/** One icon: a 128 px PNG is 2-40 KB; anything far bigger isn't an icon. */
const MAX_ICON_CHARS = 256 * 1024;
const MAX_ICONS = 300;

export type BundledIconMap = ReadonlyMap<string, string>;

export function parseBundledIcons(text: string | null | undefined): BundledIconMap {
  const out = new Map<string, string>();
  if (!text) return out;
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return out;
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return out;
  const icons = (doc as { icons?: unknown }).icons;
  const map = icons && typeof icons === 'object' && !Array.isArray(icons) ? icons : doc;
  for (const [id, url] of Object.entries(map as Record<string, unknown>)) {
    if (out.size >= MAX_ICONS) break;
    if (!ID.test(id) || typeof url !== 'string' || url.length > MAX_ICON_CHARS || !DATA_URL.test(url)) continue;
    out.set(id, url);
  }
  return out;
}

/** The packed icon map of one section, read with that section's bundled-file reader; empty when there is none. */
export function readBundledIcons(read: ((rel: string) => string | null) | undefined): BundledIconMap {
  if (!read) return new Map();
  try {
    return parseBundledIcons(read('icons.json'));
  } catch {
    return new Map();
  }
}

/**
 * A source list entry: marked `bundledIcon` when a packed picture exists, without the picture itself. The pictures
 * are 2-50 KB each as base64 (about 1.3 MB for the manga set), so the lists stay small and the page asks for them once
 * (`<section>.icons` = iconsReply, kept by src/ui/shell/packed-icons.ts). `icon` keeps the source's own URL, so a page
 * that never asks still shows that, then the letter badge.
 */
export function markBundledIcon<T extends { id: string }>(info: T, icons: BundledIconMap): T & { bundledIcon?: true } {
  return icons.has(info.id) ? { ...info, bundledIcon: true } : info;
}

/** Every packed icon of a section, for `<section>.icons` (asked once per page load). */
export function iconsReply(icons: BundledIconMap): { icons: Record<string, string> } {
  return { icons: Object.fromEntries(icons) };
}

/** A source's info with the packed icon in `icon` (the packed picture wins over the source's own icon URL). */
export function withBundledIcon<T extends { id: string; icon?: string }>(info: T, icons: BundledIconMap): T {
  const icon = icons.get(info.id);
  return icon ? { ...info, icon } : info;
}
