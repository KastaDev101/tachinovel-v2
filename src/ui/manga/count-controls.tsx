/**
 * Manhwa's chapter-count filter on the merged grids (Browse's Everything grid, search, a genre; Browse script,
 * ui-manga-browse.js): `useTileCounts` filters the tiles by the range the screen type keeps (counting the unknown ones
 * in the background), `CountControls` is the bar above the grid and its sheet. The Library has its own (library.tsx).
 */
import type { VNode } from 'preact';
import { useState } from 'preact/hooks';
import { CountFilterSheet } from '../discover/count-sheet.tsx';
import { setCountFilter, type CountScreen } from '../discover/count-filter.ts';
import { CountBar } from '../discover/count-bar.tsx';
import { useCountView, type CountView } from '../discover/count-ui.tsx';
import { countJob, mangaCounts, seriesCount } from './counts.ts';
import type { Tile } from './discover.tsx';

/** Tiles still being counted beyond which an endless grid stops asking for more pages (they fill the screen anyway). */
export const COUNTING_PAGE_LIMIT = 12;

export function useTileCounts(screen: CountScreen, tiles: readonly Tile[] | null): CountView<Tile> {
  return useCountView(mangaCounts, screen, tiles, (g, age) => ({ count: seriesCount(g.items, age), job: countJob(g.shown) }));
}

/** The bar ("Chapters ▾", or the range's chip and how many are being counted) and the sheet it opens. */
export function CountControls(props: { screen: CountScreen; view: CountView<unknown>; testId: string; hideIdle?: boolean }): VNode | null {
  const [open, setOpen] = useState(false);
  return (
    <>
      <CountBar view={props.view} unit="ch" onEdit={() => setOpen(true)} onClear={() => setCountFilter(props.screen, null)} testId={props.testId} {...(props.hideIdle ? { hideIdle: true } : {})} />
      <CountFilterSheet open={open} unit="ch" value={props.view.range} onApply={(r) => setCountFilter(props.screen, r)} onClose={() => setOpen(false)} testId={`${props.testId}-sheet`} />
    </>
  );
}
