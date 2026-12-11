/**
 * Build-time patch (both flavors): v1's novel reader goes full screen while its bars are hidden, like the Manhwa
 * reader (the status bar fades out, the home indicator auto-hides; src/ui/native/immersive.ts). It calls the global v2
 * sets at boot (`globalThis.__TN_IMMERSIVE__`; a v1 build has none, so nothing happens) and turns it off on close.
 * Its text keeps clear of the status bar area as before (v1's `.reader::before` band in the theme colour).
 * Must match exactly once (tools/v1.ts).
 */
import type { Patch } from './v1.ts';

const ANCHOR = `  const barsRef = useRef(barsVisible);
  barsRef.current = barsVisible;`;

export function immersivePatches(): Patch[] {
  return [
    {
      file: 'ui/screens/reader/reader.tsx',
      find: new RegExp(ANCHOR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      replace: `${ANCHOR}
  // v2 (tools/v1-immersive.ts): full screen while the bars are hidden; off again when the reader closes.
  useEffect(() => globalThis.__TN_IMMERSIVE__?.(!(barsVisible || findOpen)), [barsVisible, findOpen]);
  useEffect(() => () => globalThis.__TN_IMMERSIVE__?.(false), []);`.replaceAll('$', '$$$$'),
      why: 'novel reader: full screen while the bars are hidden',
    },
  ];
}
