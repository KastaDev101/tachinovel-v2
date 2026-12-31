/** The reader's and series page's pure parts (no UI imports, so unit tests load them directly). */
import type { TapZones } from './prefs.ts';
import type { MangaChapter, MangaPageImage } from './types.ts';

/** A spread: one page, two pages (double mode), or the end-of-chapter card. */
export type Spread = { kind: 'pages'; pages: number[] } | { kind: 'end' };

/** Pages grouped for the paged modes. Double: the first page alone, wide pages alone, the rest in pairs. */
export function makeSpreads(pages: readonly MangaPageImage[], double: boolean): Spread[] {
  const out: Spread[] = [];
  if (!double) for (const p of pages) out.push({ kind: 'pages', pages: [p.index] });
  else {
    let i = 0;
    while (i < pages.length) {
      const p = pages[i] as MangaPageImage;
      const wide = (p.width ?? 0) > (p.height ?? 1);
      const next = pages[i + 1];
      const nextWide = next ? (next.width ?? 0) > (next.height ?? 1) : true;
      if (i === 0 || wide || !next || nextWide) {
        out.push({ kind: 'pages', pages: [p.index] });
        i += 1;
      } else {
        out.push({ kind: 'pages', pages: [p.index, next.index] });
        i += 2;
      }
    }
  }
  out.push({ kind: 'end' });
  return out;
}

/**
 * Which tap zone a point is in: 'prev' | 'next' | 'menu' (x, y in 0..1 of the screen). Layouts as in Mihon:
 * edges = left/right thirds; lr = L shape; kindle = top third is the menu, below it the left third goes back and the
 * rest goes on; edge = both side columns go on, the bottom of the middle goes back. Invert swaps back and on.
 */
export function tapZone(x: number, y: number, zones: TapZones, rtl: boolean, invert = false): 'prev' | 'next' | 'menu' {
  if (zones === 'off') return 'menu';
  const midX = x > 0.33 && x < 0.67;
  let side: 'left' | 'right' | 'mid';
  if (zones === 'edges') side = x < 0.3 ? 'left' : x > 0.7 ? 'right' : 'mid';
  else if (zones === 'kindle') side = y < 0.33 ? 'mid' : x < 0.33 ? 'left' : 'right';
  else if (zones === 'edge') {
    // Both edges go on (whatever the direction), so it skips the direction swap below.
    const z = !midX ? 'next' : y > 0.67 ? 'prev' : 'menu';
    return z === 'menu' || !invert ? z : z === 'next' ? 'prev' : 'next';
  } else {
    // L shape: the top band and the left column go back, the bottom band and the right column go on.
    if (midX && y > 0.33 && y < 0.67) side = 'mid';
    else if (y <= 0.33 || (x <= 0.33 && y < 0.67)) side = 'left';
    else side = 'right';
  }
  if (side === 'mid') return 'menu';
  const forward = (rtl ? side === 'left' : side === 'right') !== invert;
  return forward ? 'next' : 'prev';
}

/**
 * The chapter to start or resume. `lastKey`: the chapter last opened (manga.progress.last, what the Library's Continue
 * opens): it wins while it isn't read (left on its first page counts too); once read, the first unread one after it.
 * Without it (or when it's gone from the list): the one in progress, else the first unread after the newest read,
 * else the first. Marking the last-opened chapter unread forgets it (the core clears it), so Mark as Unread still
 * starts over.
 */
export function resumeChapter(chapters: readonly MangaChapter[], lastKey?: string): { chapter: MangaChapter | null; started: boolean } {
  // `chapters` is newest first.
  const at = lastKey ? chapters.findIndex((c) => c.key === lastKey) : -1;
  const last = chapters[at];
  if (last && !last.read && !last.locked) return { chapter: last, started: true };
  if (last?.read) {
    for (let i = at - 1; i >= 0; i--) {
      const c = chapters[i];
      if (c && !c.read && !c.locked) return { chapter: c, started: true };
    }
  }
  const inProgress = chapters.find((c) => !c.read && (c.lastPage ?? 0) > 0);
  if (inProgress) return { chapter: inProgress, started: true };
  const newestRead = chapters.findIndex((c) => c.read);
  if (newestRead > 0) {
    for (let i = newestRead - 1; i >= 0; i--) if (!chapters[i]?.locked) return { chapter: chapters[i] ?? null, started: true };
  }
  if (newestRead === 0) return { chapter: chapters[0] ?? null, started: true };
  const first = [...chapters].reverse().find((c) => !c.locked) ?? null;
  return { chapter: first, started: false };
}

/** A chapter that reads only in the site's own reader: its one page is the "Read in App" card (MangaPageImage.web). */
export function webOnlyChapter(pages: readonly MangaPageImage[]): boolean {
  return pages.length === 1 && typeof pages[0]?.web === 'string' && pages[0].web !== '';
}

/**
 * Webtoon: how tall a page of unknown size stands until its image arrives, as height / width. A chapter joining the
 * strip has no page sizes yet; with every page held at a fixed 70vh, a chapter of tall slices stood at half its real
 * length or less, so a fling over the join flew through all of it (still empty) into the chapter after (Kasta
 * 2026-12-31, "it will like skip a chapter"). The pages already measured in this series say what its pages look like:
 * the median of the last ones (at least SHAPE_MIN), within sane bounds. Too few measured: undefined (70vh).
 */
export const SHAPE_MIN = 3;
export const SHAPE_KEEP = 40;
export const SHAPE_BOUNDS = [0.4, 16] as const;
export function shapeEstimate(ratios: Iterable<number>): number | undefined {
  const r = [...ratios].filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (r.length < SHAPE_MIN) return undefined;
  const m = r.length % 2 ? (r[(r.length - 1) / 2] as number) : ((r[r.length / 2 - 1] as number) + (r[r.length / 2] as number)) / 2;
  return Math.min(SHAPE_BOUNDS[1], Math.max(SHAPE_BOUNDS[0], m));
}
/** Notes one measured page (by its id, so a page loaded again counts once); keeps the newest SHAPE_KEEP. */
export function noteShape(shapes: Map<string, number>, id: string, width: number, height: number): void {
  if (!(width > 0 && height > 0)) return;
  shapes.delete(id);
  shapes.set(id, height / width);
  while (shapes.size > SHAPE_KEEP) shapes.delete(shapes.keys().next().value as string);
}
