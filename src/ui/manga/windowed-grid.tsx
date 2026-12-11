/**
 * A long library grid, windowed (project rule: lists over 200 items are virtualized; robustness audit 2026-12-11:
 * the Manhwa library mounted all 500 tiles at once).
 *
 * The items are cut into chunks of whole rows. Only chunks near the viewport (IntersectionObserver on the scroller,
 * a screen and a half either way) mount a real NovelGrid; the rest are empty boxes of their last measured height
 * (or the first chunk's row height times their rows before they were ever shown), so the scroll height, the scroll
 * position and the scrollbar stay put while chunks come and go. Every NovelGrid feature stays: selection (`selected`
 * is passed to each chunk), long-press (each chunk attaches its own), Continue, badges, every display mode.
 * Short lists render one plain NovelGrid, exactly as before.
 */
import type { VNode } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { NovelGrid, type GridNovel, type NovelGridProps } from '@v1/ui/components/novel-grid.tsx';

/** Window only past this many items (below it, one grid: nothing to gain). */
export const WINDOW_FROM = 200;
/** Rows per chunk. */
const CHUNK_ROWS = 8;

/** A row's height before any chunk was measured (tokens-a.css: 20 pt margins, 12 pt columns, 2:3 covers). */
function estimateRow(display: NovelGridProps<GridNovel>['display'], perRow: number): number {
  if (display === 'list') return 88;
  const tile = (window.innerWidth - 40 - (perRow - 1) * 12) / perRow;
  return display === 'compact' ? tile * 1.5 + 12 : tile * 1.5 + 60 + 22;
}

export function WindowedGrid<T extends GridNovel>(props: NovelGridProps<T> & { scroller: { current: HTMLElement | null } }): VNode {
  const { scroller, testId, ...grid } = props;
  const many = grid.items.length > WINDOW_FROM;
  const perRow = grid.display === 'list' ? 1 : Math.max(1, grid.columns);
  const size = perRow * (grid.display === 'list' ? CHUNK_ROWS * 3 : CHUNK_ROWS);
  // Stable slices, so a chunk that stays mounted isn't rendered again when another one comes or goes.
  const slices = useMemo(() => {
    const out: T[][] = [];
    for (let i = 0; i < grid.items.length; i += size) out.push(grid.items.slice(i, i + size));
    return out;
  }, [grid.items, size]);
  const [shown, setShown] = useState<ReadonlySet<number>>(() => new Set([0, 1]));
  const heights = useRef(new Map<number, number>());
  const rowH = useRef(0);
  const host = useRef<HTMLDivElement>(null);
  // A new layout (columns or display) changes every chunk's height: measure again.
  const layout = `${grid.display}:${perRow}`;
  const lastLayout = useRef(layout);
  if (lastLayout.current !== layout) {
    lastLayout.current = layout;
    heights.current.clear();
    rowH.current = 0;
  }

  // Chunks mount within a screen and a half of the viewport and unmount only past three and a half, so a chunk
  // isn't torn down and rebuilt while the finger goes back and forth.
  useEffect(() => {
    const root = scroller.current;
    const el = host.current;
    if (!el || !many) return;
    const near = new Set<number>();
    const far = new Set<number>();
    let cur = new Set<number>([0, 1]);
    const update = (): void => {
      const next = new Set<number>(near);
      for (const i of cur) if (far.has(i)) next.add(i);
      if (next.size === 0) next.add(0);
      if (next.size === cur.size && [...next].every((i) => cur.has(i))) return;
      cur = next;
      setShown(next);
    };
    const watch = (set: Set<number>, margin: string): IntersectionObserver =>
      new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            const i = Number((e.target as HTMLElement).dataset['chunk']);
            if (e.isIntersecting) set.add(i);
            else set.delete(i);
          }
          update();
        },
        { root, rootMargin: `${margin} 0px` },
      );
    const ios = [watch(near, '150%'), watch(far, '350%')];
    for (const c of Array.from(el.children)) for (const io of ios) io.observe(c);
    return () => {
      for (const io of ios) io.disconnect();
    };
  }, [scroller, slices.length, layout, many]);

  // Remember each mounted chunk's height (and the row height, for chunks never shown yet).
  useLayoutEffect(() => {
    const el = host.current;
    if (!el || !many) return;
    for (const c of Array.from(el.children) as HTMLElement[]) {
      if (!c.firstElementChild) continue;
      const i = Number(c.dataset['chunk']);
      const h = c.offsetHeight;
      if (h <= 0) continue;
      heights.current.set(i, h);
      if (i === 0) rowH.current = h / Math.max(1, Math.ceil((slices[0]?.length ?? 1) / perRow));
    }
  });

  if (!many) return <NovelGrid {...grid} {...(testId ? { testId } : {})} />;
  const guess = rowH.current > 0 ? rowH.current : estimateRow(grid.display, perRow);
  // The test id stays on the outer box, so `[data-testid=…] .grid-hit` finds every mounted tile.
  return (
    <div class={`mg-win is-${grid.display}`} ref={host} data-testid={testId}>
      {slices.map((slice, i) => (
        <Chunk key={i} i={i} on={shown.has(i)} height={heights.current.get(i) ?? guess * Math.ceil(slice.length / perRow)} grid={grid} slice={slice} />
      ))}
    </div>
  );
}

/** One chunk: the grid while near the viewport, else an empty box of the same height. */
function Chunk<T extends GridNovel>(props: { i: number; on: boolean; height: number; grid: Omit<NovelGridProps<T>, 'testId'>; slice: T[] }): VNode {
  const g = props.grid;
  // The same VNode while nothing it shows changed: Preact skips it, so scrolling only renders the chunk that came in.
  const inner = useMemo(
    () => (props.on ? <NovelGrid {...g} items={props.slice} /> : null),
    [props.on, props.slice, g.display, g.columns, g.onOpen, g.onLongPress, g.onContinue, g.canContinue, g.badges, g.selected, g.selecting, g.footer],
  );
  return (
    <div class="mg-win-chunk" data-chunk={props.i} style={props.on ? undefined : { height: `${props.height}px` }}>
      {inner}
    </div>
  );
}
