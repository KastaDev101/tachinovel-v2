/**
 * The merged Browse homes (Manhwa, Anime) ask every enabled source for several rows at once. Unbounded, 25-30 sources
 * meant 150+ list calls in one burst: the core's queue, the bridge and the hidden browser all filled at once, and a
 * reader page waited behind them. Every home request goes through one of these instead:
 *   - at most `total` requests run at once across all sources, and at most `perSource` per source;
 *   - the rest wait in the order they were asked (popular/latest are asked first, the taste rows after they paint);
 *   - `stop()` (the screen closed or reloaded) drops what hasn't started.
 */

export interface Fanout {
  run<T>(sourceId: string, fn: () => Promise<T>): Promise<T>;
  stop(): void;
}

export const HOME_TOTAL = 6;
export const HOME_PER_SOURCE = 2;

interface Waiting {
  sourceId: string;
  start(): void;
  cancel(): void;
}

export function createFanout(total = HOME_TOTAL, perSource = HOME_PER_SOURCE): Fanout {
  const running = new Map<string, number>();
  let active = 0;
  let stopped = false;
  const waiting: Waiting[] = [];

  const pump = (): void => {
    for (let i = 0; i < waiting.length && active < total; ) {
      const w = waiting[i] as Waiting;
      if ((running.get(w.sourceId) ?? 0) >= perSource) {
        i++;
        continue;
      }
      waiting.splice(i, 1);
      w.start();
    }
  };

  return {
    run<T>(sourceId: string, fn: () => Promise<T>): Promise<T> {
      if (stopped) return Promise.reject(Object.assign(new Error('Browse closed'), { code: 'CANCELLED' }));
      return new Promise<T>((resolve, reject) => {
        waiting.push({
          sourceId,
          start: () => {
            active++;
            running.set(sourceId, (running.get(sourceId) ?? 0) + 1);
            // A call that throws instead of rejecting still frees its slot.
            const p = Promise.resolve().then(fn);
            p.then(resolve, reject).finally(() => {
              active--;
              running.set(sourceId, (running.get(sourceId) ?? 1) - 1);
              pump();
            });
          },
          cancel: () => reject(Object.assign(new Error('Browse closed'), { code: 'CANCELLED' })),
        });
        pump();
      });
    },
    stop(): void {
      stopped = true;
      for (const w of waiting.splice(0)) w.cancel();
    },
  };
}

/** Sources the home asks (rows merge into 20 tiles, so more add little but cost a burst of calls). */
export const HOME_SOURCES = 12;
/** Sources the taste rows ask (up to 4 genre queries each). */
export const TASTE_SOURCES = 8;

/**
 * The sources the home asks, most used first: `used` lists a source id once per library entry or recent read; ties
 * keep their order (the source list's order).
 */
export function homeSources<S extends { id: string }>(sources: readonly S[], used: readonly string[], max = HOME_SOURCES): S[] {
  const count = new Map<string, number>();
  for (const id of used) count.set(id, (count.get(id) ?? 0) + 1);
  return sources
    .map((s, i) => ({ s, i, n: count.get(s.id) ?? 0 }))
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .slice(0, max)
    .map((x) => x.s);
}
