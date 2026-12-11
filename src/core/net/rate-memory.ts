/**
 * What each site host taught the request pacing (rate.ts LearnedRate: allowance, spacing, the rate it allowed), kept
 * on the device (local store net/rates.json) so the next launch starts at the learned pace instead of finding the
 * limit again. Written a moment after a change; entries older than RATE_DEFAULTS.memoryMs are dropped on load.
 */
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { type LearnedRate, RATE_DEFAULTS, type RateMemory } from '../media/rate.ts';

const FILE = 'net/rates.json';
const WRITE_DELAY_MS = 2000;
const MAX_HOSTS = 400;

export class StoredRateMemory implements RateMemory {
  private rows = new Map<string, LearnedRate>();
  private writeId: number | undefined;
  private readonly store: FileStore;
  private readonly now: () => number;
  private readonly timer: { set(ms: number, cb: () => void): number; clear(id: number): void } | undefined;

  private constructor(store: FileStore, now: () => number, timer?: { set(ms: number, cb: () => void): number; clear(id: number): void }) {
    this.store = store;
    this.now = now;
    this.timer = timer;
  }

  /**
   * A memory that starts empty and fills from net/rates.json in the background (no file read on the launch path; a
   * host saved meanwhile keeps its newer value). Missing or unreadable file: an empty memory.
   */
  static start(store: FileStore, now: () => number, timer?: { set(ms: number, cb: () => void): number; clear(id: number): void }): StoredRateMemory {
    const m = new StoredRateMemory(store, now, timer);
    m.ready = store
      .readText(FILE)
      .then((text) => {
        const o = text ? (JSON.parse(text) as { v?: number; hosts?: Record<string, LearnedRate> }) : null;
        if (o?.v !== 1 || !o.hosts || typeof o.hosts !== 'object') return;
        const t = now();
        for (const [host, r] of Object.entries(o.hosts)) {
          if (m.rows.has(host)) continue;
          if (r && typeof r.cur === 'number' && typeof r.gapMs === 'number' && typeof r.at === 'number' && t - r.at < RATE_DEFAULTS.memoryMs) m.rows.set(host, r);
        }
      })
      .catch(() => undefined);
    return m;
  }

  /** Resolves once the file was read (tests). */
  ready: Promise<void> = Promise.resolve();

  load(host: string): LearnedRate | undefined {
    return this.rows.get(host);
  }

  save(host: string, r: LearnedRate): void {
    this.rows.delete(host);
    this.rows.set(host, r);
    while (this.rows.size > MAX_HOSTS) {
      const first = this.rows.keys().next().value;
      if (first === undefined) break;
      this.rows.delete(first);
    }
    if (!this.timer) {
      void this.flush();
      return;
    }
    if (this.writeId === undefined) {
      this.writeId = this.timer.set(WRITE_DELAY_MS, () => {
        this.writeId = undefined;
        void this.flush();
      });
    }
  }

  async flush(): Promise<void> {
    if (this.writeId !== undefined) this.timer?.clear(this.writeId);
    this.writeId = undefined;
    const t = this.now();
    const hosts: Record<string, LearnedRate> = {};
    for (const [h, r] of this.rows) if (t - r.at < RATE_DEFAULTS.memoryMs) hosts[h] = r;
    try {
      this.store.mkdirp('net');
      await this.store.writeText(FILE, JSON.stringify({ v: 1, hosts }));
    } catch {
      // best effort: the pace is learned again
    }
  }
}
