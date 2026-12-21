/**
 * ERO › Download Problems: every gallery download or save that failed, with everything known about why, kept on the
 * phone across restarts (owner 2026-12-12: "it put up the caution triangle and gave me a message. It already went
 * away. Is it in diagnostics?"). Kept in the app's own storage (localStorage), never sent anywhere.
 *
 * One record per failed try: when (at), which post (download id, source id, post id, title), the code and message,
 * and `detail`: what the native downloader reported (GalleryDownloadFailure.detail: route, step, kind = hls-ts /
 * hls-fmp4 / hls-packed-audio / file, pieces, bytes, HTTP status, the native error's domain / code / text, the build)
 * plus where the page was (page.step, streams). `outcome`: 'retrying' (another try follows), 'gave-up' (the post was
 * left out: it stays listed in ERO › Downloads with Retry until retried or removed) or 'partial' (the post was saved
 * but some of its videos were left out).
 *
 * Builds up to 432 kept only a one-line reason in the download queue's log (queue-log.ts, never shown anywhere):
 * those lines are taken in once as `legacy` records, so a failure from before this screen existed can still be read.
 */
import type { MediaPost } from '../../core/media/contract.ts';
import { queueLog } from './queue-log.ts';

/** 'fps60': the post is saved; its 60 fps version couldn't be made (core media/fps60.ts). */
export type ProblemOutcome = 'retrying' | 'gave-up' | 'partial' | 'fps60';

export interface DownloadProblem {
  /** Unique key of this record. */
  key: string;
  /** ms since 1970. */
  at: number;
  /** The download id (folder name), e.g. "site3_12345". */
  id: string;
  sourceId: string;
  postId: string;
  title: string;
  code: string;
  message: string;
  detail: Record<string, string>;
  /** The try this was (1-3); 0 when not known (legacy). */
  tries: number;
  outcome: ProblemOutcome;
  /** The post as it was queued (for Retry); absent on legacy records. */
  post?: MediaPost;
  /** Taken in from an older build's queue log: only the message was kept. */
  legacy?: boolean;
  /** Removed from ERO › Downloads (it stays in this list). */
  dismissed?: boolean;
}

const KEY = 'tachinovel.v2.downloadProblems';
const LEGACY_KEY = 'tachinovel.v2.downloadProblems.legacyRead';
const MAX = 120;
/** Fired on window after every change (the Downloads screen and Settings redraw). */
export const PROBLEMS_CHANGED = 'tn-download-problems';

let memory: DownloadProblem[] | null = null;
/** Queue-log lines from before this page loaded are an earlier build's (this build records its own failures). */
const LOADED = Date.now();
let seq = 0;

function valid(x: unknown): x is DownloadProblem {
  const p = x as DownloadProblem | null;
  return !!p && typeof p.key === 'string' && typeof p.at === 'number' && typeof p.id === 'string' && typeof p.message === 'string';
}

function readRaw(): DownloadProblem[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter(valid).map((p) => ({ ...p, detail: p.detail && typeof p.detail === 'object' ? p.detail : {} })) : [];
  } catch {
    return memory ?? [];
  }
}

function write(list: DownloadProblem[]): void {
  const kept = list.sort((a, b) => b.at - a.at).slice(0, MAX);
  memory = kept;
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // storage full or blocked: kept in memory until the app closes
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(PROBLEMS_CHANGED));
}

/** "site3_12345" → source "site3", post "12345" (the part after the last "_" that leaves a known-looking source id). */
export function splitDownloadId(id: string): { sourceId: string; postId: string } {
  const m = /^(site\d+|[a-z][a-z0-9-]*?)_(.+)$/i.exec(id);
  return m ? { sourceId: m[1] as string, postId: m[2] as string } : { sourceId: '', postId: id };
}

/** The download queue's log lines from older builds ('skip' = left out, 'retry' = a failed try), taken in once. */
function takeLegacy(list: DownloadProblem[]): DownloadProblem[] {
  try {
    if (localStorage.getItem(LEGACY_KEY)) return list;
    localStorage.setItem(LEGACY_KEY, '1');
  } catch {
    return list;
  }
  const have = new Set(list.map((p) => `${p.at}|${p.id}`));
  const old: DownloadProblem[] = [];
  for (const e of queueLog()) {
    if (e.q !== 'dl' || (e.kind !== 'skip' && e.kind !== 'retry') || e.t >= LOADED || have.has(`${e.t}|${e.id}`)) continue;
    const { sourceId, postId } = splitDownloadId(e.id);
    const tries = /^try (\d) of/.exec(e.why)?.[1];
    old.push({
      key: `legacy-${e.t}-${e.id}`,
      at: e.t,
      id: e.id,
      sourceId,
      postId,
      title: '',
      code: e.kind === 'skip' ? 'LEFT_OUT' : 'RETRY',
      message: e.why.replace(/^(after \d tries: |try \d of \d failed: )/, ''),
      detail: { recordedBy: 'an earlier build (only this message was kept)' },
      tries: tries ? Number(tries) : 0,
      outcome: e.kind === 'skip' ? 'gave-up' : 'retrying',
      legacy: true,
    });
  }
  return old.length ? [...list, ...old] : list;
}

let legacyChecked = false;
function read(): DownloadProblem[] {
  let list = memory ?? readRaw();
  if (!legacyChecked) {
    legacyChecked = true;
    const merged = takeLegacy(list);
    if (merged !== list) {
      write(merged);
      list = memory ?? merged;
    }
  }
  memory = list;
  return list;
}

/** Newest first. */
export function downloadProblems(): DownloadProblem[] {
  return [...read()].sort((a, b) => b.at - a.at);
}

/** Adds one failure. Returns its record. */
export function recordDownloadProblem(p: Omit<DownloadProblem, 'key' | 'at'> & { at?: number }): DownloadProblem {
  const at = p.at ?? Date.now();
  const rec: DownloadProblem = { ...p, at, key: `${at}-${++seq}-${p.id}`, detail: { ...p.detail } };
  write([rec, ...read()]);
  return rec;
}

/**
 * Posts left out after their tries, newest first, one per post: its latest record when that one gave up, wasn't
 * removed from Downloads, and carries the post (legacy records can't be retried, they stay in Settings only).
 */
export function failedDownloads(): DownloadProblem[] {
  const latest = new Map<string, DownloadProblem>();
  for (const p of downloadProblems()) if (!latest.has(p.id) && p.outcome !== 'partial' && p.outcome !== 'fps60') latest.set(p.id, p);
  return [...latest.values()].filter((p) => p.outcome === 'gave-up' && !p.dismissed && !p.legacy && p.post);
}

/** Takes a post off the Downloads failed list (its records stay in Download Problems). */
export function dismissFailed(id: string): void {
  write(read().map((p) => (p.id === id ? { ...p, dismissed: true } : p)));
}

export function clearDownloadProblems(): void {
  write([]);
}

export function findProblem(key: string): DownloadProblem | undefined {
  return read().find((p) => p.key === key);
}

/** The detail a failure carries: the native rejection's data.detail, a DlError's detail, or a skipped file's. */
export function problemDetailOf(err: unknown): Record<string, string> {
  const e = err as { detail?: unknown; data?: { detail?: unknown } } | null;
  const raw = e?.detail ?? e?.data?.detail;
  const out: Record<string, string> = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (v === undefined || v === null) continue;
      out[k] = (typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 600);
    }
  }
  return out;
}

const KINDS: Record<string, string> = {
  'hls-ts': 'stream (MPEG-TS pieces)',
  'hls-fmp4': 'stream (fMP4 pieces)',
  'hls-packed-audio': 'stream (packed audio)',
  hls: 'stream',
  file: 'whole file',
};

/** One short line: where it failed ("Check copy · stream (MPEG-TS pieces) · HTTP 403 · AVFoundationErrorDomain -11828"). */
export function problemSummary(p: Pick<DownloadProblem, 'detail' | 'code'>): string {
  const d = p.detail;
  const bits: string[] = [];
  const step = d.step ?? d['page.step'];
  if (step) bits.push(step.charAt(0).toUpperCase() + step.slice(1));
  // What the try was doing when it ended (the queue's phase: "downloading 812.4 MB of ~4.06 GB at 1.9 MB/s").
  else if (d.phase) bits.push(d.phase.charAt(0).toUpperCase() + d.phase.slice(1));
  if (d.kind) bits.push(KINDS[d.kind] ?? d.kind);
  if (d.http ?? d['try.http']) bits.push(`HTTP ${d.http ?? d['try.http']}`);
  else if (/^HTTP_\d+$/.test(p.code)) bits.push(`HTTP ${p.code.slice(5)}`);
  if (d.errorDomain) bits.push(`${d.errorDomain} ${d.errorCode ?? ''}`.trim());
  if (d['inApp.step']) bits.push(`app route: ${d['inApp.step']}`);
  return bits.join(' · ');
}

/** Bytes as "18.4 MB". */
function bytes(n: string): string {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return n;
  return v >= 1e9 ? `${(v / 1e9).toFixed(2)} GB` : v >= 1e6 ? `${(v / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(v / 1e3))} KB`;
}

/** The detail rows to show, in a readable order (known keys first), with bytes made readable. */
export function detailRows(p: Pick<DownloadProblem, 'detail'>): [string, string][] {
  const order = ['build', 'phase', 'phase.for', 'try.bytes', 'try.lastData', 'try.http', 'app.background', 'round',
    'route', 'step', 'page.step', 'kind', 'part', 'file', 'filesDone', 'pieces', 'piece', 'bytes', 'fileBytes', 'version', 'http', 'errorDomain', 'errorCode', 'error', 'errorReason', 'underlying'];
  const keys = Object.keys(p.detail).sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.localeCompare(b);
  });
  return keys.map((k) => [k, /bytes$/i.test(k) ? bytes(p.detail[k] as string) : (p.detail[k] as string)]);
}

/** The text Copy Details puts on the clipboard (no addresses: source ids and file names only). */
export function problemText(p: DownloadProblem): string {
  const when = new Date(p.at);
  const lines = [
    `Download problem · ${when.toLocaleString()} (${when.toISOString()})`,
    `Post: ${p.title || '(untitled)'} · ${p.id} (source ${p.sourceId || '?'}, post ${p.postId || '?'})`,
    `Outcome: ${p.outcome === 'gave-up' ? 'left out' : p.outcome === 'partial' ? 'saved, some videos left out' : p.outcome === 'fps60' ? 'saved, no 60 fps version' : 'tried again'}${p.tries ? ` · try ${p.tries}` : ''}`,
    `Code: ${p.code}`,
    `Message: ${p.message}`,
  ];
  for (const [k, v] of detailRows(p)) lines.push(`${k}: ${v}`);
  return lines.join('\n');
}

/** Every record as text (Copy All). */
export function problemsText(list: DownloadProblem[] = downloadProblems()): string {
  return list.map(problemText).join('\n\n');
}
