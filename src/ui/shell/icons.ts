/**
 * SF Symbols the sectioned shell and the Manhwa screens use. On the phone they come from the native renderer
 * (native.symbols, asked once); until then (and on the PC, where there is no renderer) the ones v1 has no drawn
 * fallback for get a simple outline here, so no bar button is ever an empty circle.
 */
import { symbols } from '@v1/ui/state/store.ts';
import { callCore } from '../capacitor-client.ts';

const S = '<path fill="#000" stroke="none" d="';
const FALLBACKS: Record<string, string> = {
  'flame.fill': `${S}M12 2.5c.6 3.2 3.4 5 4.9 7.6 1.9 3.3.9 8.4-4.9 10.9-5.8-2.5-6.8-7.6-4.9-10.9.6-1 1.4-1.8 2-2.4-.2 1.6.2 3 1.4 3.9.1-3.3.6-6.2 1.5-9.1z"/>`,
  'play.rectangle.fill': `${S}M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm6 4v6l5-3z"/>`,
  'tv': '<rect x="3" y="6" width="18" height="12.5" rx="2.2"/><path d="M8.5 2.8 12 6l3.5-3.2M9 21.5h6"/>',
  'square.stack': '<rect x="4" y="7" width="13" height="13" rx="2"/><path d="M8 4h10a2 2 0 0 1 2 2v10"/>',
  'rectangle.portrait': '<rect x="6" y="3" width="12" height="18" rx="2"/>',
  'rectangle.split.2x1': '<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M12 5v14"/>',
  'arrow.left': '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  'arrow.right': '<path d="M5 12h14M13 6l6 6-6 6"/>',
  'arrow.up.circle': '<circle cx="12" cy="12" r="9"/><path d="M12 16V8M8.5 11.5 12 8l3.5 3.5"/>',
  'sparkles': '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',
  'photo': '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 18l5-5 4 4 3-3 4 4"/>',
  'eye.slash': '<path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2.5"/><path d="M4 4l16 16"/>',
  'person.2': '<circle cx="9" cy="8" r="3"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0M16 5.5a3 3 0 0 1 0 5.5M17 14a5 5 0 0 1 3.5 5"/>',
  'arrow.up.left.and.arrow.down.right': '<path d="M4 10V4h6M4 4l6 6M20 14v6h-6M20 20l-6-6"/>',
  'rectangle.and.arrow.up.right.and.arrow.down.left': '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M14 9h3v3M17 9l-4 4"/>',
  // Used by the Manhwa reader, the source lists and the gallery player: asked of the renderer below too, so the
  // phone never shows the drawn circle v1 uses for a symbol nobody asked for.
  'arrow.down.right.and.arrow.up.left': '<path d="M10 4v6H4M10 10 4 4M14 20v-6h6M14 14l6 6"/>',
  'arrow.up.to.line': '<path d="M5 4h14M12 20V9M7.5 13.5 12 9l4.5 4.5"/>',
  'bookmark.circle': '<circle cx="12" cy="12" r="9.5"/><path d="M9 7.5h6v9l-3-2.2-3 2.2z"/>',
  'bookmark.circle.fill': `${S}M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zM9 7v10l3-2.2 3 2.2V7z" fill-rule="evenodd"/>`,
  'minus.circle.fill': `${S}M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zM7 11v2h10v-2z" fill-rule="evenodd"/>`,
  'sun.max.fill': `<circle cx="12" cy="12" r="4.2" fill="#000"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/>`,
  'speaker.wave.2.fill': `${S}M3 9h4l5-4v14l-5-4H3z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>`,
  'speaker.slash.fill': `${S}M3 9h4l5-4v14l-5-4H3z"/><path d="M15.5 9.5l5 5M20.5 9.5l-5 5"/>`,
  'photo.on.rectangle': '<rect x="6" y="3" width="15" height="12" rx="2"/><path d="M3 7v12a2 2 0 0 0 2 2h12M9 12l3-3 3 3 2-2 3 3"/>',
  // ERO › Home (src/ui/ero-home): Shuffle, a photo set's count pill and the post page's site-account bookmark; the
  // phone asks the renderer for them (ensureEroSymbols), these show until then and on the PC.
  'shuffle': '<path d="M3 7h3.5c4.5 0 6.5 10 11 10H21M3 17h3.5c1.6 0 2.8-1.3 3.8-3M21 7h-3.5c-1.6 0-2.8 1.3-3.8 3M18.5 4.5 21 7l-2.5 2.5M18.5 14.5 21 17l-2.5 2.5"/>',
  'square.on.square': '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 5.5V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h.5"/>',
  'person.crop.circle.badge.plus': '<path d="M20.5 11A8.5 8.5 0 1 1 13 3.6"/><circle cx="12" cy="10" r="3"/><path d="M6.5 18.2a7 7 0 0 1 11 0M19 2.5v6M16 5.5h6"/>',
  'person.crop.circle.badge.checkmark': '<path d="M20.5 11A8.5 8.5 0 1 1 13 3.6"/><circle cx="12" cy="10" r="3"/><path d="M6.5 18.2a7 7 0 0 1 11 0M16 5.5l2 2 4-4"/>',
  // Settings › Fixed for You (self-healing sources, src/ui/heal).
  'wrench.and.screwdriver.fill': '<path d="M14.5 4.5a4 4 0 0 0 4.9 5.2l-8.6 8.6a2.1 2.1 0 0 1-3-3l8.6-8.6zM4 4l3 1 4.5 4.5-2 2L5 7z"/><path d="M14 14l5.5 5.5"/>',
};

const SHELL_SYMBOLS = ['flame.fill', 'play.rectangle.fill', 'square.stack', 'rectangle.portrait', 'rectangle.split.2x1', 'arrow.left', 'arrow.right', 'arrow.up.circle', 'sparkles', 'photo', 'book', 'square.grid.2x2.fill', 'magnifyingglass', 'ellipsis.circle.fill', 'safari', 'bolt.fill', 'clock.fill', 'bookmark.fill', 'arrow.down.circle.fill', 'gearshape.fill', 'books.vertical.fill', 'eye.slash', 'person.2', 'exclamationmark.triangle', 'sun.max', 'globe', 'tv', 'arrow.down.right.and.arrow.up.left', 'arrow.up.to.line', 'bookmark.circle', 'bookmark.circle.fill', 'minus.circle.fill', 'sun.max.fill', 'speaker.wave.2.fill', 'speaker.slash.fill', 'photo.on.rectangle', 'wrench.and.screwdriver.fill', 'checkmark.circle.fill'];

function url(body: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

let asked = false;

/** Fallback outlines now (only where no symbol is loaded yet), then the native renderer's symbols once. */
export function ensureShellSymbols(): void {
  if (asked) return;
  asked = true;
  const have = symbols.peek();
  const add: Record<string, string> = {};
  for (const [name, body] of Object.entries(FALLBACKS)) if (!(name in have)) add[name] = url(body);
  if (Object.keys(add).length) symbols.value = { ...have, ...add };
  const names = SHELL_SYMBOLS.filter((n) => !(n in have));
  if (!names.length) return;
  void callCore<Record<string, string>>('native.symbols', { names, size: 64 })
    .then((got) => {
      if (got && Object.keys(got).length > 0) symbols.value = { ...symbols.peek(), ...got };
    })
    .catch(() => undefined);
}
