/**
 * The owner's verdicts on candidate manga sources (Settings › Manhwa › Candidates: Keep or Drop), kept in the synced
 * store (manga/trial-verdicts.json). Drop also turns the source off (core.ts: source switches), so Browse and search
 * skip it; an undecided candidate shows like any other source. Every change, and the first read of a launch, writes one
 * log line, `trial verdicts: msite19=keep, msite20=drop`, so the verdicts travel with the app log / diagnostics export.
 * A change re-reads the file right before it writes and changes only that source, so a verdict iCloud brought from
 * another device in the meantime is kept; a read sees such a change too (the file's modification time moved). Audit
 * 2026-12-10 L3.
 */
import type { FileStore } from '@v1/shared/contracts/platform.ts';

export type TrialVerdict = 'keep' | 'drop';

const MAX = 500;

function clean(v: unknown): Record<string, TrialVerdict> {
  const out: Record<string, TrialVerdict> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [id, verdict] of Object.entries(v as Record<string, unknown>).slice(0, MAX)) {
    if (id.length > 0 && id.length <= 200 && !/[\r\n=,]/.test(id) && (verdict === 'keep' || verdict === 'drop')) out[id] = verdict;
  }
  return out;
}

/** The log line: source ids without the "-manga" suffix (msite19-manga -> msite19), in id order. */
export function trialVerdictLine(v: Readonly<Record<string, TrialVerdict>>): string {
  const parts = Object.keys(v)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .map((id) => `${id.replace(/-manga$/, '')}=${v[id] ?? ''}`);
  return `trial verdicts: ${parts.length ? parts.join(', ') : '(none)'}`;
}

export class TrialVerdicts {
  private value: Record<string, TrialVerdict> | null = null;
  /** The file's modification time when `value` was read or written. */
  private seen: number | null = null;
  private writing: Promise<void> = Promise.resolve();
  private logged = false;
  private readonly store: FileStore;
  private readonly log: (line: string) => void;
  private readonly path: string;

  constructor(store: FileStore, log: (line: string) => void, path = 'manga/trial-verdicts.json') {
    this.store = store;
    this.log = log;
    this.path = path;
  }

  /**
   * The verdicts in the file now, or null when it is missing or unreadable. `strict` (right before a write): a file that
   * can't be read right now (iCloud offline) is an error, never "no verdicts", or one verdict would erase the others.
   */
  private async read(strict = false): Promise<Record<string, TrialVerdict> | null> {
    let text: string | null;
    try {
      text = await this.store.readText(this.path);
    } catch (err) {
      if (!strict) return null;
      throw Object.assign(new Error(`Couldn't read the Keep / Drop list right now (${err instanceof Error ? err.message : String(err)}). Try again.`), { code: 'STORAGE', retryable: true });
    }
    if (!text) return null;
    try {
      const parsed = JSON.parse(text) as { schemaVersion?: unknown; verdicts?: unknown };
      return parsed && parsed.schemaVersion === 1 ? clean(parsed.verdicts) : null;
    } catch {
      return null; // unreadable: no verdicts (the next change rewrites it)
    }
  }

  private mtime(): number | null {
    try {
      return this.store.modifiedAt(this.path);
    } catch {
      return null;
    }
  }

  async get(): Promise<Record<string, TrialVerdict>> {
    await this.writing.catch(() => undefined);
    const at = this.mtime();
    if (!this.value || at !== this.seen) {
      const v = await this.read();
      this.value = v ?? this.value ?? {};
      this.seen = at;
      if (!this.logged && Object.keys(this.value).length > 0) {
        this.logged = true;
        this.log(trialVerdictLine(this.value));
      }
    }
    return { ...this.value };
  }

  /** A backup restore rewrote the file: read it again on next use. */
  async reset(): Promise<void> {
    await this.writing.catch(() => undefined);
    this.value = null;
  }

  /** Set (keep / drop) or clear (null) one source's verdict; answers every verdict. */
  async set(id: unknown, verdict: unknown): Promise<Record<string, TrialVerdict>> {
    if (typeof id !== 'string' || !id || id.length > 200 || /[\r\n=,]/.test(id)) throw Object.assign(new Error('sourceId is required'), { code: 'INVALID_ARGS' });
    if (verdict !== 'keep' && verdict !== 'drop' && verdict !== null) throw Object.assign(new Error('verdict must be keep, drop or null'), { code: 'INVALID_ARGS' });
    await this.get();
    const dir = this.path.slice(0, this.path.lastIndexOf('/'));
    // One write at a time; each reads the file again right before it writes and changes only this source.
    const run = this.writing
      .catch(() => undefined)
      .then(async () => {
        const next = { ...((await this.read(true)) ?? this.value ?? {}) };
        if (verdict === null) delete next[id];
        else next[id] = verdict;
        this.value = next;
        this.logged = true;
        this.log(trialVerdictLine(next));
        if (dir) this.store.mkdirp(dir);
        await this.store.writeText(this.path, JSON.stringify({ schemaVersion: 1, verdicts: next }));
        this.seen = this.mtime();
        return { ...next };
      });
    this.writing = run.then(() => undefined);
    return run;
  }
}
