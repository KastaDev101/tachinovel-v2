/**
 * The update checks' scheduler (Manhwa and Anime; pure, unit-tested in tests/section-updates.test.ts). One code path for
 * the pull-to-refresh and the background run (BackgroundRefresh.swift → updates.backgroundCheck):
 *   - a few checks at a time (`concurrency`);
 *   - a deadline: no new check starts after it, and the run answers at it even while checks are still out (their results
 *     still land in the library files when they finish; only this run's counts miss them);
 *   - round robin: units run in a stable order (sorted ids) starting after `cursor`, and the answer's cursor is the last
 *     unit of the unbroken run of finished ones, so the next run goes on where this one stopped (a unit that failed counts
 *     as done: one broken source never blocks the rest).
 */

export interface UpdateUnit {
  /** Stable id (a series ref, or "src:<sourceId>" for a source's feed). */
  id: string;
}

export interface UnitFindings {
  /** New chapters / episodes found. */
  items: number;
  /** The series they belong to (refs), for "N new chapters in M series". */
  series: string[];
  /** Display name per series ref (the notification names a lone series). */
  names?: Record<string, string>;
}

export interface RoundRobinResult {
  checked: number;
  failed: number;
  newItems: number;
  /** Unique series with something new. */
  series: string[];
  names: Record<string, string>;
  /** Where the next run starts (after this id); undefined when there was nothing to check. */
  cursor?: string;
  /** Every unit was checked (or failed) in this run: the pass is complete. */
  complete: boolean;
}

export interface RoundRobinOptions<U extends UpdateUnit> {
  units: readonly U[];
  cursor?: string | undefined;
  concurrency: number;
  /** Absolute time (now() clock) after which no check starts; undefined = no limit. */
  deadline?: number | undefined;
  now(): number;
  /** Resolves after ms (the deadline race); without it the run waits for every check it started. */
  sleep?(ms: number): Promise<void>;
  check(unit: U): Promise<UnitFindings>;
  onError?(unit: U, err: unknown): void;
}

/** The units in run order: sorted by id, starting with the first id after `cursor` (wrapping around). */
export function rotate<U extends UpdateUnit>(units: readonly U[], cursor?: string): U[] {
  const sorted = [...units].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (cursor === undefined) return sorted;
  const start = sorted.findIndex((u) => u.id > cursor);
  return start <= 0 ? sorted : [...sorted.slice(start), ...sorted.slice(0, start)];
}

export async function runRoundRobin<U extends UpdateUnit>(o: RoundRobinOptions<U>): Promise<RoundRobinResult> {
  const order = rotate(o.units, o.cursor);
  const done: boolean[] = order.map(() => false);
  const series = new Set<string>();
  const names: Record<string, string> = {};
  let next = 0;
  let checked = 0;
  let failed = 0;
  let newItems = 0;
  let open = true;
  const isOpen = (): boolean => open;
  const timeLeft = (): boolean => o.deadline === undefined || o.now() < o.deadline;
  const worker = async (): Promise<void> => {
    while (isOpen() && next < order.length && timeLeft()) {
      const i = next++;
      const unit = order[i] as U;
      try {
        const f = await o.check(unit);
        if (!isOpen()) return;
        checked++;
        newItems += f.items;
        for (const s of f.series) series.add(s);
        Object.assign(names, f.names ?? {});
      } catch (err) {
        if (!isOpen()) return;
        failed++;
        o.onError?.(unit, err);
      }
      done[i] = true;
    }
  };
  const workers = Promise.all(Array.from({ length: Math.max(1, Math.min(o.concurrency, order.length || 1)) }, worker));
  if (o.deadline !== undefined && o.sleep) {
    const wait = Math.max(0, o.deadline - o.now());
    await Promise.race([workers, o.sleep(wait)]);
  } else await workers;
  open = false;
  let prefix = 0;
  while (prefix < order.length && done[prefix]) prefix++;
  const complete = prefix === order.length;
  const last = prefix > 0 ? order[prefix - 1] : undefined;
  return {
    checked,
    failed,
    newItems,
    series: [...series],
    names,
    ...(last ? { cursor: last.id } : o.cursor !== undefined && order.length ? { cursor: o.cursor } : {}),
    complete,
  };
}
