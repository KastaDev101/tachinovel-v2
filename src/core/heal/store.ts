/**
 * Self-healing sources, the core's side (the engine runs in the UI, src/ui/heal):
 *   - which sources the UI found broken, per section, so the update checks (pull-to-refresh and the background run)
 *     skip them until they work again (heal.skip.set; local heal/skip.json, this device only: a source that is down
 *     here may work on another network; the UI sends the list again at every launch and after a restore);
 *   - series the background update checks found gone (not found on their source), queued for the UI's next scan
 *     (heal.signals.take; local heal/signals.json).
 */
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { cleanIds } from '../source-switches.ts';

export type HealSection = 'novels' | 'manga' | 'ero';
const SECTIONS: readonly HealSection[] = ['novels', 'manga', 'ero'];
export const isHealSection = (v: unknown): v is HealSection => typeof v === 'string' && (SECTIONS as readonly string[]).includes(v);

export interface HealSignal {
  section: 'novels' | 'manga';
  sourceId: string;
  key: string;
  at: number;
}

const SKIP = 'heal/skip.json';
const SIGNALS = 'heal/signals.json';
const MAX_SIGNALS = 200;

/** Not found on its source (the site answered: the series is gone), as opposed to the source itself failing. */
export function seriesGoneError(err: unknown): boolean {
  const e = (err ?? {}) as { code?: unknown; reason?: unknown; message?: unknown };
  if (e.code !== 'NOT_FOUND' && e.reason !== 'not-found') return false;
  const msg = typeof e.message === 'string' ? e.message : '';
  return !/not installed|unknown source|unknown novel/i.test(msg);
}

export class HealStore {
  private readonly store: FileStore;
  private skip: Record<HealSection, string[]> | null = null;
  private signals: HealSignal[] | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(store: FileStore) {
    this.store = store;
  }

  private async read<T>(path: string): Promise<T | null> {
    try {
      const text = await this.store.readText(path);
      return text ? (JSON.parse(text) as T) : null;
    } catch {
      return null;
    }
  }

  private write(path: string, value: unknown): Promise<void> {
    this.writing = this.writing
      .catch(() => undefined)
      .then(async () => {
        this.store.mkdirp('heal');
        await this.store.writeText(path, JSON.stringify(value));
      });
    return this.writing;
  }

  private async skips(): Promise<Record<HealSection, string[]>> {
    if (this.skip) return this.skip;
    const v = await this.read<{ schemaVersion?: unknown } & Partial<Record<HealSection, unknown>>>(SKIP);
    this.skip = { novels: cleanIds(v?.novels), manga: cleanIds(v?.manga), ero: cleanIds(v?.ero) };
    return this.skip;
  }

  /** The sources the update checks of `section` skip. */
  async skipped(section: HealSection): Promise<string[]> {
    return [...(await this.skips())[section]];
  }

  async setSkipped(section: unknown, ids: unknown): Promise<{ section: HealSection; ids: string[] }> {
    if (!isHealSection(section)) throw Object.assign(new Error('section must be novels, manga or ero'), { code: 'INVALID_ARGS' });
    const all = await this.skips();
    const list = cleanIds(ids);
    if (list.join('\u0001') !== all[section].join('\u0001')) {
      all[section] = list;
      await this.write(SKIP, { schemaVersion: 1, ...all });
    }
    return { section, ids: [...list] };
  }

  private async queued(): Promise<HealSignal[]> {
    if (this.signals) return this.signals;
    const v = await this.read<{ signals?: unknown }>(SIGNALS);
    const list = Array.isArray(v?.signals) ? v.signals : [];
    this.signals = list.filter((s): s is HealSignal => {
      const x = s as Partial<HealSignal> | null;
      return !!x && (x.section === 'novels' || x.section === 'manga') && typeof x.sourceId === 'string' && typeof x.key === 'string' && typeof x.at === 'number';
    });
    return this.signals;
  }

  /** A series the update check found gone. */
  async signal(s: Omit<HealSignal, 'at'>, now: number): Promise<void> {
    const list = await this.queued();
    if (list.some((x) => x.section === s.section && x.sourceId === s.sourceId && x.key === s.key)) return;
    list.push({ ...s, at: now });
    if (list.length > MAX_SIGNALS) list.splice(0, list.length - MAX_SIGNALS);
    await this.write(SIGNALS, { schemaVersion: 1, signals: list });
  }

  /** The queued signals, handed over once (the UI keeps them in its own state). */
  async take(): Promise<{ signals: HealSignal[] }> {
    const list = await this.queued();
    if (!list.length) return { signals: [] };
    const out = [...list];
    this.signals = [];
    await this.write(SIGNALS, { schemaVersion: 1, signals: [] });
    return { signals: out };
  }
}
