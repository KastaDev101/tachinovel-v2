/**
 * The count filter on a screen (count-filter.ts): `useCountView` filters a screen's items by the range its screen type
 * keeps and asks the background counter for the ones whose count isn't known; `CountBadge` is a tile's count corner.
 * The bar above the results is count-bar.tsx (compiled with the sheet, in the scripts that show them).
 *
 * Never a wrong pass: an item shows only once its count is known and passes; one still being counted stays in place
 * marked "Counting…" (the tile reads `counting`), one that fails the range once known is hidden, one that couldn't be
 * counted is hidden too (the bar says how many).
 */
import './count-filter.css';
import type { VNode } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { createCounter, FRESH_FOR_MAX_MS, type CountJob, type Counter, type CountStore } from './count-cache.ts';
import { countFilters, countLabel, countPasses, type CountRange, type CountScreen, type CountUnit } from './count-filter.ts';

/** How long a known count is trusted under this range (a "fewer than" filter wants a fresh one). */
export const maxAgeFor = (r: CountRange | null): number | undefined => (r?.max !== undefined ? FRESH_FOR_MAX_MS : undefined);

export interface CountView<T> {
  range: CountRange | null;
  /** What to show (everything while no range is set). */
  items: T[] | null;
  /** Shown but still being counted. */
  counting: number;
  /** Hidden: couldn't be counted. */
  failed: number;
}

/**
 * `look(item, maxAge)`: its count if known (undefined if not) and how to count it (null: it can't be counted, so it
 * stays hidden under a range).
 */
export function useCountView<T>(store: CountStore, screen: CountScreen, items: readonly T[] | null, look: (x: T, maxAge: number | undefined) => { count: number | undefined; job: CountJob | null }): CountView<T> {
  const range = countFilters.value[screen] ?? null;
  // Re-read as counts arrive.
  void store.version.value;
  const counter = useRef<Counter | null>(null);
  const age = maxAgeFor(range);
  const jobs: CountJob[] = [];
  let out: T[] | null = items ? [...items] : null;
  let counting = 0;
  let failed = 0;
  if (range && items) {
    out = [];
    for (const x of items) {
      const { count, job } = look(x, age);
      const pass = countPasses(range, count);
      if (pass === true) out.push(x);
      else if (pass === undefined) {
        if (!job || store.failed(job.id)) failed++;
        else {
          counting++;
          out.push(x);
          jobs.push(job);
        }
      }
    }
  }
  useEffect(() => {
    if (!range) {
      counter.current?.stop();
      counter.current = null;
      return;
    }
    counter.current ??= createCounter(store, age);
    counter.current.want(jobs);
  });
  // A new range (another max age) starts a new counter; closing the screen drops what hasn't started.
  useEffect(
    () => () => {
      counter.current?.stop();
      counter.current = null;
    },
    [range?.min, range?.max],
  );
  return { range, items: out, counting, failed };
}

/** A tile's count corner: "167 ch" when known; "Counting…" while a range is set and it's being counted. */
export function CountBadge(props: { count: number | undefined; unit: CountUnit; counting?: boolean }): VNode | null {
  if (props.count !== undefined)
    return (
      <span class="cf-badge tabular" data-testid="count-badge">
        {countLabel(props.count, props.unit)}
      </span>
    );
  return props.counting ? (
    <span class="cf-badge is-counting" data-testid="count-badge-counting">
      Counting…
    </span>
  ) : null;
}
