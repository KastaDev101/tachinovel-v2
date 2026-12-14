/**
 * Timers for the download queues, injected so the same queue code runs in the core (native timers: host.timers,
 * NativeHostAPI.swift; they keep firing with the screen off) and in the page (setTimeout: demo mode, app builds whose
 * core can't drive the native downloaders).
 */
export interface Timers {
  set(ms: number, fn: () => void): unknown;
  clear(id: unknown): void;
}

export function sleep(t: Timers, ms: number): Promise<void> {
  return new Promise((resolve) => void t.set(ms, resolve));
}

/** Calls `fn` every `ms` until stopped (a chain of one-shot timers). */
export function every(t: Timers, ms: number, fn: () => void): { stop(): void } {
  let id: unknown = null;
  let on = true;
  const next = (): void => {
    id = t.set(ms, () => {
      if (!on) return;
      fn();
      if (on) next();
    });
  };
  next();
  return {
    stop() {
      on = false;
      if (id !== null) t.clear(id);
    },
  };
}
