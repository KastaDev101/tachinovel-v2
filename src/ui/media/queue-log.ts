/**
 * ERO › Downloads: a small ring of what the download queue decided on its own (a retry, a skip and why, a download
 * adopted after the page reloaded, a start-up clean-up). Kept in the app's own storage
 * (localStorage), never sent anywhere; Settings › Diagnostics can show it (queueLog / queueLogText).
 */

export type QueueLogKind = 'retry' | 'skip' | 'adopt' | 'drop' | 'watchdog' | 'cancel' | 'clean' | 'format' | 'pause';
export interface QueueLogEntry {
  /** ms since 1970. */
  t: number;
  /** 'dl' (downloads); 'enh' only in entries older builds wrote (the removed Enhance feature). */
  q: 'dl' | 'enh';
  kind: QueueLogKind;
  id: string;
  why: string;
}

const KEY = 'tachinovel.v2.queueLog';
const MAX = 150;
let memory: QueueLogEntry[] = [];

function read(): QueueLogEntry[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as QueueLogEntry[]).filter((x) => x && typeof x.t === 'number').slice(-MAX) : [];
  } catch {
    return memory;
  }
}

/** Adds one line (the oldest fall off past 150). */
export function logQueue(q: 'dl' | 'enh', kind: QueueLogKind, id: string, why: string): void {
  const list = [...read(), { t: Date.now(), q, kind, id: id.slice(0, 120), why: why.slice(0, 300) }].slice(-MAX);
  memory = list;
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // storage unavailable: kept in memory until the app closes
  }
}

/** Newest first. */
export function queueLog(): QueueLogEntry[] {
  return read().reverse();
}

/** One line per entry, for the Diagnostics screen or a copied report. */
export function queueLogText(): string {
  return queueLog()
    .map((x) => `${new Date(x.t).toISOString().slice(5, 19).replace('T', ' ')} ${x.q} ${x.kind} ${x.id}: ${x.why}`)
    .join('\n');
}

export function clearQueueLog(): void {
  memory = [];
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
}
