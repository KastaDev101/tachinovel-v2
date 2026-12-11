/**
 * The per-source on/off switches of Settings › Anime and Settings › Manhwa, kept by the core (src/core/source-switches.ts:
 * synced, survives restarts, in backups). The page holds a copy in localStorage so the first paint already knows
 * which sources are off; the core's list replaces it once it answers. Builds before this move kept the list in
 * localStorage only: that list is handed to the core once (when the core has none). Demo mode stays on the page.
 */
import { signal, type Signal } from '@preact/signals';

export interface SourceSwitchesOptions {
  /** localStorage key of the page's copy (the old device-only list). */
  storageKey: string;
  /** Core methods: the list, and one switch ({ sourceId, on } → the new list). */
  listMethod: string;
  setMethod: string;
  call<T>(method: string, args?: unknown): Promise<T>;
  /** true while the section runs on demo data (nothing goes to the core). */
  demo(): boolean;
}

export interface SourceSwitches {
  disabled: Signal<ReadonlySet<string>>;
  set: (id: string, on: boolean) => void;
  /** Loads the core's list (call when the section opens and after a restore). */
  load: () => Promise<void>;
}

function readIds(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeIds(key: string, ids: Iterable<string>): void {
  try {
    localStorage.setItem(key, JSON.stringify([...ids]));
  } catch {
    // kept for this run
  }
}

export function createSourceSwitches(o: SourceSwitchesOptions): SourceSwitches {
  const disabled = signal<ReadonlySet<string>>(new Set(readIds(o.storageKey)));
  const movedKey = `${o.storageKey}.inCore`;
  let changes = 0;
  const apply = (ids: readonly string[]): void => {
    disabled.value = new Set(ids);
    writeIds(o.storageKey, ids);
  };

  async function load(): Promise<void> {
    if (o.demo()) return;
    const before = changes;
    let fromCore: string[];
    try {
      fromCore = await o.call<string[]>(o.listMethod);
    } catch {
      return; // an older core: the page's copy stays the list
    }
    if (!Array.isArray(fromCore)) return;
    let moved = false;
    try {
      moved = localStorage.getItem(movedKey) === '1';
    } catch {
      // treated as not moved yet
    }
    const local = readIds(o.storageKey);
    if (!moved && fromCore.length === 0 && local.length > 0) {
      let list = fromCore;
      try {
        for (const id of local) list = await o.call<string[]>(o.setMethod, { sourceId: id, on: false });
      } catch {
        return; // tried again next time
      }
      fromCore = list;
    }
    try {
      localStorage.setItem(movedKey, '1');
    } catch {
      // moved again next time (harmless: the core already has it)
    }
    // A switch flipped while the list was on its way wins (its own answer applies it).
    if (changes === before) apply(fromCore);
  }

  function set(id: string, on: boolean): void {
    changes++;
    const next = new Set(disabled.peek());
    if (on) next.delete(id);
    else next.add(id);
    disabled.value = next;
    writeIds(o.storageKey, next);
    if (o.demo()) return;
    void o
      .call<string[]>(o.setMethod, { sourceId: id, on })
      .then((list) => {
        if (Array.isArray(list)) apply(list);
      })
      .catch(() => undefined); // an older core: this device's copy only
  }

  return { disabled, set, load };
}
