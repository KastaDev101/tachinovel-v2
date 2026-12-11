/**
 * Per-source on/off switches (Settings › Anime and Settings › Manhwa): the ids of the sources turned off, kept in the
 * synced store (anime/sources-off.json, manga/sources-off.json) so they survive restarts, follow iCloud and travel
 * with backups (backup-extras.ts). A source that is off stays installed; Browse, search and genres skip it.
 * Earlier builds kept these lists in the web view's localStorage (this device only); the UI moves them here once.
 * A switch re-reads the file right before it writes and changes only that id, so a change iCloud brought from another
 * device in the meantime is kept; a read sees such a change too (the file's modification time moved). Audit
 * 2026-12-10 L3.
 */
import type { FileStore } from '@v1/shared/contracts/platform.ts';

const MAX_IDS = 500;

/** Source ids as stored: unique non-empty strings of a sane length, in a stable order. */
export function cleanIds(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out = new Set<string>();
  for (const x of v) if (typeof x === 'string' && x.length > 0 && x.length <= 200 && !/[\r\n]/.test(x)) out.add(x);
  return [...out].sort().slice(0, MAX_IDS);
}

export class SourceSwitches {
  private readonly store: FileStore;
  private readonly path: string;
  private value: string[] | null = null;
  /** The file's modification time when `value` was read or written. */
  private seen: number | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(store: FileStore, path: string) {
    this.store = store;
    this.path = path;
  }

  /** The ids turned off (sorted). */
  async disabled(): Promise<string[]> {
    await this.writing.catch(() => undefined);
    const at = this.mtime();
    if (this.value && at === this.seen) return [...this.value];
    const ids = await this.read();
    this.value = ids ?? this.value ?? [];
    this.seen = at;
    return [...this.value];
  }

  private mtime(): number | null {
    try {
      return this.store.modifiedAt(this.path);
    } catch {
      return null;
    }
  }

  /**
   * The list in the file now, or null when it is missing or unreadable. `strict` (right before a write): a file that
   * can't be read right now (iCloud offline, not downloaded yet) is an error, never an empty list, or one switch would
   * turn every other source back on (QA track 4).
   */
  private async read(strict = false): Promise<string[] | null> {
    let text: string | null;
    try {
      text = await this.store.readText(this.path);
    } catch (err) {
      if (!strict) return null;
      throw Object.assign(new Error(`Couldn't read the source switches right now (${err instanceof Error ? err.message : String(err)}). Try again.`), { code: 'STORAGE', retryable: true });
    }
    if (!text) return null;
    try {
      const parsed = JSON.parse(text) as { schemaVersion?: unknown; disabled?: unknown };
      return parsed && parsed.schemaVersion === 1 ? cleanIds(parsed.disabled) : null;
    } catch {
      return null; // unreadable: everything on (the next change rewrites it)
    }
  }

  /** One switch: the file is read again right before the write and only `id` changes in it. */
  async setEnabled(id: unknown, on: unknown): Promise<string[]> {
    if (typeof id !== 'string' || !id) throw Object.assign(new Error('sourceId is required'), { code: 'INVALID_ARGS' });
    await this.disabled();
    return this.queue(async () => {
      const set = new Set((await this.read(true)) ?? this.value ?? []);
      if (on === false) set.add(id);
      else set.delete(id);
      return cleanIds([...set]);
    });
  }

  /** The whole list at once (restore from a backup). */
  async replace(ids: unknown): Promise<string[]> {
    await this.disabled();
    const list = cleanIds(ids);
    return this.queue(() => Promise.resolve(list));
  }

  /** One write at a time, in order: `next` builds the list right before it is written. */
  private queue(next: () => Promise<string[]>): Promise<string[]> {
    const dir = this.path.slice(0, this.path.lastIndexOf('/'));
    const run = this.writing
      .catch(() => undefined)
      .then(async () => {
        const list = await next();
        this.value = list;
        if (dir) this.store.mkdirp(dir);
        await this.store.writeText(this.path, JSON.stringify({ schemaVersion: 1, disabled: list }));
        this.seen = this.mtime();
        return [...list];
      });
    this.writing = run.then(() => undefined);
    return run;
  }
}
