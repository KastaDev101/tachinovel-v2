/**
 * Settings › Manhwa › Browse Tabs (owner, 2026-12-12): which sources feed which Browse tab (General · Romance · Manga ·
 * ERO). Each tab's default membership comes from the adapter (its `groups` and 18+ flag, src/ui/manga/source-groups.ts);
 * this file keeps only the owner's changes to it, per tab and keyed by source id (true = in the tab, false = out), so
 * they hold through adapter updates, reinstalls and restores, and a source with no change follows its default (a new
 * source included). Kept in the synced store (manga/browse-tabs.json), in backups (backup/sections.ts). A change
 * re-reads the file right before it writes and changes only that entry, like the source switches (audit 2026-12-10 L3).
 */
import type { FileStore } from '@v1/shared/contracts/platform.ts';

export const BROWSE_TABS = ['general', 'romance', 'manga', 'ero'] as const;
export type BrowseTab = (typeof BROWSE_TABS)[number];
/** Per tab: source id → in the tab (true) or out (false). A source not listed follows its default. */
export type TabOverrides = Partial<Record<BrowseTab, Record<string, boolean>>>;

const MAX = 500;

export function isBrowseTab(v: unknown): v is BrowseTab {
  return typeof v === 'string' && (BROWSE_TABS as readonly string[]).includes(v);
}

const okId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200 && !/[\r\n]/.test(id);

/** Overrides as stored: known tabs only, sane ids, booleans only, tabs without entries left out. */
export function cleanTabs(v: unknown): TabOverrides {
  const out: TabOverrides = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const tab of BROWSE_TABS) {
    const t = (v as Record<string, unknown>)[tab];
    if (!t || typeof t !== 'object' || Array.isArray(t)) continue;
    const ids: Record<string, boolean> = {};
    for (const [id, on] of Object.entries(t as Record<string, unknown>).slice(0, MAX)) if (okId(id) && typeof on === 'boolean') ids[id] = on;
    if (Object.keys(ids).length) out[tab] = ids;
  }
  return out;
}

/** A backup merge: this phone's change wins for a source it has one for, the backup's fill in the rest. */
export function mergeTabs(current: unknown, backup: unknown): TabOverrides {
  const c = cleanTabs(current);
  const b = cleanTabs(backup);
  const out: TabOverrides = {};
  for (const tab of BROWSE_TABS) {
    const ids = { ...b[tab], ...c[tab] };
    if (Object.keys(ids).length) out[tab] = ids;
  }
  return out;
}

const copy = (v: TabOverrides): TabOverrides => Object.fromEntries(Object.entries(v).map(([k, ids]) => [k, { ...ids }]));

export class BrowseTabs {
  private value: TabOverrides | null = null;
  /** The file's modification time when `value` was read or written. */
  private seen: number | null = null;
  private writing: Promise<void> = Promise.resolve();
  private readonly store: FileStore;
  private readonly path: string;

  constructor(store: FileStore, path = 'manga/browse-tabs.json') {
    this.store = store;
    this.path = path;
  }

  /** `strict` (right before a write): a file that can't be read right now is an error, never "no changes". */
  private async read(strict = false): Promise<TabOverrides | null> {
    let text: string | null;
    try {
      text = await this.store.readText(this.path);
    } catch (err) {
      if (!strict) return null;
      throw Object.assign(new Error(`Couldn't read the Browse tabs right now (${err instanceof Error ? err.message : String(err)}). Try again.`), { code: 'STORAGE', retryable: true });
    }
    if (!text) return null;
    try {
      const parsed = JSON.parse(text) as { schemaVersion?: unknown; tabs?: unknown };
      return parsed && parsed.schemaVersion === 1 ? cleanTabs(parsed.tabs) : null;
    } catch {
      return null; // unreadable: every tab on its defaults (the next change rewrites it)
    }
  }

  private mtime(): number | null {
    try {
      return this.store.modifiedAt(this.path);
    } catch {
      return null;
    }
  }

  async get(): Promise<TabOverrides> {
    await this.writing.catch(() => undefined);
    const at = this.mtime();
    if (!this.value || at !== this.seen) {
      this.value = (await this.read()) ?? this.value ?? {};
      this.seen = at;
    }
    return copy(this.value);
  }

  /** A backup restore rewrote the file: read it again on next use. */
  async reset(): Promise<void> {
    await this.writing.catch(() => undefined);
    this.value = null;
  }

  /**
   * One source in one tab: `on` true / false = in / out of the tab, null = back to its default. `reset: true` (no
   * source): the whole tab back to its defaults. Answers every tab's changes.
   */
  async set(args: { tab?: unknown; sourceId?: unknown; on?: unknown; reset?: unknown } | undefined): Promise<TabOverrides> {
    const tab = args?.tab;
    if (!isBrowseTab(tab)) throw Object.assign(new Error('tab must be general, romance, manga or ero'), { code: 'INVALID_ARGS' });
    const reset = args?.reset === true;
    const id = args?.sourceId;
    const on = args?.on;
    if (!reset && !okId(id)) throw Object.assign(new Error('sourceId is required'), { code: 'INVALID_ARGS' });
    if (!reset && on !== true && on !== false && on !== null) throw Object.assign(new Error('on must be true, false or null'), { code: 'INVALID_ARGS' });
    await this.get();
    const dir = this.path.slice(0, this.path.lastIndexOf('/'));
    const run = this.writing
      .catch(() => undefined)
      .then(async () => {
        const next = copy((await this.read(true)) ?? this.value ?? {});
        if (reset) delete next[tab];
        else {
          const ids = { ...next[tab] };
          if (on === null) delete ids[id as string];
          else ids[id as string] = on as boolean;
          if (Object.keys(ids).length) next[tab] = ids;
          else delete next[tab];
        }
        const clean = cleanTabs(next);
        this.value = clean;
        if (dir) this.store.mkdirp(dir);
        await this.store.writeText(this.path, JSON.stringify({ schemaVersion: 1, tabs: clean }));
        this.seen = this.mtime();
        return copy(clean);
      });
    this.writing = run.then(() => undefined);
    return run;
  }
}
