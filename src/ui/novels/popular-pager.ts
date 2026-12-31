/**
 * Popular's See All (popular.tsx): one endless list merged from every discovery source's own Popular pages (pure apart
 * from timers; unit-tested in tests/novel-discovery.test.ts).
 *
 * A round asks every source that still has pages for its next one (the caller's fetch goes through the shared
 * limiter). Answers are interleaved in source order (each source's #1, then each #2…) and appended, one tile per novel
 * (discovery.ts TitleDedup: the first copy stays, the others count as "also on"). Earlier tiles never move.
 *   - A source stops being asked when it says it has no more pages, returns an empty page, or returns only listings it
 *     already sent (a site that ignores the page number would otherwise loop forever).
 *   - A source that fails is reported (`onResult`: source health) and skipped from then on; the others go on.
 *   - A slow source doesn't hold the rest back: `settleMs` after the round's first answer, what has arrived is shown and
 *     late answers are appended when they land.
 */
import { TitleDedup, type NovelTile } from './discovery.ts';

export interface PagerPage<T> {
  items: readonly T[];
  hasMore: boolean;
}

export interface PagerOptions<T extends { pluginId: string; path: string; name: string }> {
  /** Source ids in display order (the interleave order). */
  sources: readonly string[];
  fetch: (sourceId: string, page: number) => Promise<PagerPage<T> | null>;
  /** After every answer: no error = it answered; an error = it failed (and is skipped from now on). */
  onResult?: (sourceId: string, error?: unknown) => void;
  /** Something visible changed (tiles, loading, hasMore). */
  onChange?: () => void;
  /** Show what has arrived this long after a round's first answer (default 1.5 s). */
  settleMs?: number;
}

export interface MultiSourcePager<T extends { pluginId: string; path: string; name: string }> {
  readonly tiles: readonly NovelTile<T>[];
  /** A round is in flight. */
  readonly loading: boolean;
  /** Some source may have more. */
  readonly hasMore: boolean;
  /** Rounds started (1 = the first pages). */
  readonly rounds: number;
  /** Failures so far (each source fails at most once: it is skipped after). */
  readonly errors: readonly unknown[];
  /** Every source failed and nothing was shown: the screen's error state. */
  readonly failedAll: boolean;
  /** Ask every source with more for its next page; resolves when the round is done (no-op while one runs or when done). */
  more(): Promise<void>;
  /** Stop: answers that arrive later are dropped. */
  cancel(): void;
}

export function createMultiSourcePager<T extends { pluginId: string; path: string; name: string }>(opts: PagerOptions<T>): MultiSourcePager<T> {
  const settleMs = opts.settleMs ?? 1500;
  const dedup = new TitleDedup<T>();
  /** Next page to ask per source; a source that finished or failed is gone. */
  const next = new Map<string, number>(opts.sources.map((id) => [id, 1]));
  const sent = new Map<string, Set<string>>(opts.sources.map((id) => [id, new Set<string>()] as const));
  const errors: unknown[] = [];
  let loading = false;
  let rounds = 0;
  let cancelled = false;
  let round: Promise<void> | null = null;

  const changed = (): void => {
    if (!cancelled) opts.onChange?.();
  };

  /** Appends the answered lists (in source order), interleaved, one tile per novel. */
  function commit(lists: readonly (readonly T[])[]): void {
    const longest = Math.max(0, ...lists.map((l) => l.length));
    for (let i = 0; i < longest; i++) for (const l of lists) if (l[i] !== undefined) dedup.add(l[i] as T);
  }

  async function runRound(): Promise<void> {
    const asked = opts.sources.filter((id) => next.has(id));
    if (asked.length === 0) return;
    rounds++;
    loading = true;
    changed();
    /** This round's answers not shown yet, by source. */
    const pending = new Map<string, readonly T[]>();
    let open = asked.length;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (cancelled || pending.size === 0) return;
      commit(asked.filter((id) => pending.has(id)).map((id) => pending.get(id) ?? []));
      pending.clear();
      changed();
    };
    await Promise.all(
      asked.map(async (id) => {
        const page = next.get(id) ?? 1;
        let items: readonly T[] = [];
        try {
          const res = await opts.fetch(id, page);
          if (cancelled) return;
          opts.onResult?.(id);
          const seen = sent.get(id) ?? new Set<string>();
          const fresh = (res?.items ?? []).filter((it) => !seen.has(`${it.pluginId}:${it.path}`));
          for (const it of fresh) seen.add(`${it.pluginId}:${it.path}`);
          items = fresh;
          if (!res || !res.hasMore || fresh.length === 0) next.delete(id);
          else next.set(id, page + 1);
        } catch (err) {
          if (cancelled) return;
          errors.push(err);
          next.delete(id);
          opts.onResult?.(id, err);
        } finally {
          open--;
        }
        if (cancelled) return;
        pending.set(id, items);
        if (open === 0) flush();
        else if (timer === null && Number.isFinite(settleMs)) timer = setTimeout(flush, settleMs);
      }),
    );
    flush();
    loading = false;
    changed();
  }

  return {
    get tiles() {
      return dedup.tiles;
    },
    get loading() {
      return loading;
    },
    get hasMore() {
      return next.size > 0;
    },
    get rounds() {
      return rounds;
    },
    get errors() {
      return errors;
    },
    get failedAll() {
      return !loading && rounds > 0 && dedup.tiles.length === 0 && errors.length === opts.sources.length;
    },
    more() {
      if (cancelled || next.size === 0) return Promise.resolve();
      round ??= runRound().finally(() => {
        round = null;
      });
      return round;
    },
    cancel() {
      cancelled = true;
    },
  };
}
