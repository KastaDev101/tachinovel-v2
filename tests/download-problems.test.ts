/**
 * ERO › Download Problems (src/ui/media/download-problems.ts) and its wiring into the download queue: every failed
 * try is kept with its full detail across restarts (localStorage), the posts left out show in ERO › Downloads until
 * retried or removed, the native rejection's data.detail survives the queue, older builds' queue-log lines are taken
 * in once, Copy Details text. The native bridge and the core are fakes; no site is ever contacted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const native = {
  downloadFiles: vi.fn(),
  cancelDownload: vi.fn(() => Promise.resolve(undefined)),
  deleteDownload: vi.fn(() => Promise.resolve(undefined)),
  downloadStatus: vi.fn(() => Promise.resolve({ active: false, done: 0, total: 0, fraction: 0, files: [] })),
  activeDownloads: vi.fn(() => Promise.resolve({ ids: [] as string[] })),
  addListener: vi.fn(() => Promise.resolve({ remove: () => Promise.resolve() })),
};
vi.mock('../src/ui/native/prelude.ts', () => ({ TachiNative: native }));
vi.mock('../src/ui/capacitor-client.ts', () => ({ callCore: () => Promise.resolve(undefined) }));

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

let storage = memoryStorage();
beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { dispatchEvent: () => true });
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const post = { id: '123', title: 'A post', hasVideo: true };
/** What the plugin's call.reject(message, code, nil, ["detail": …]) arrives as (Capacitor puts it in err.data). */
function nativeReject(message: string, code: string, detail: Record<string, string>): Error {
  return Object.assign(new Error(message), { code, data: { detail } });
}

describe('download problems store', () => {
  it('keeps every record with its detail across a restart, newest first; failed posts until retried or removed', async () => {
    const m = await import('../src/ui/media/download-problems.ts');
    m.recordDownloadProblem({ id: 'site3_123', sourceId: 'site3', postId: '123', title: 'A post', code: 'UNSUPPORTED', message: 'Couldn’t save', detail: { step: 'check copy', kind: 'hls-ts' }, tries: 1, outcome: 'retrying', post, at: 1000 });
    m.recordDownloadProblem({ id: 'site3_123', sourceId: 'site3', postId: '123', title: 'A post', code: 'UNSUPPORTED', message: 'Couldn’t save', detail: { step: 'check copy', kind: 'hls-ts', errorDomain: 'AVFoundationErrorDomain', errorCode: '-11828' }, tries: 3, outcome: 'gave-up', post, at: 3000 });
    vi.resetModules();
    const again = await import('../src/ui/media/download-problems.ts');
    const list = again.downloadProblems();
    expect(list.map((x) => x.tries)).toEqual([3, 1]);
    expect(list[0]?.detail).toMatchObject({ step: 'check copy', errorDomain: 'AVFoundationErrorDomain' });
    expect(again.problemSummary(list[0] as never)).toBe('Check copy · stream (MPEG-TS pieces) · AVFoundationErrorDomain -11828');
    expect(again.failedDownloads().map((x) => x.id)).toEqual(['site3_123']);
    again.dismissFailed('site3_123');
    expect(again.failedDownloads()).toEqual([]);
    expect(again.downloadProblems()).toHaveLength(2); // still in Settings › ERO › Download Problems
    const copied = again.problemText(list[0] as never);
    expect(copied).toContain('Code: UNSUPPORTED');
    expect(copied).toContain('step: check copy');
    expect(copied).toContain('errorDomain: AVFoundationErrorDomain');
    expect(copied).not.toMatch(/https?:/);
    again.clearDownloadProblems();
    expect(again.downloadProblems()).toEqual([]);
  });

  it('takes in an older build’s queue-log lines once (skip + retry), as legacy records without Retry', async () => {
    storage.setItem(
      'tachinovel.v2.queueLog',
      JSON.stringify([
        { t: 1000, q: 'dl', kind: 'retry', id: 'site3_9', why: "try 1 of 3 failed: Apple's downloader fetched it, but it couldn't be copied to a file (MP4, MOV and re-encode refused)." },
        { t: 2000, q: 'dl', kind: 'skip', id: 'site3_9', why: "after 3 tries: Apple's downloader fetched it, but it couldn't be copied to a file (MP4, MOV and re-encode refused)." },
        { t: 2500, q: 'dl', kind: 'clean', id: 'x', why: 'start-up clean-up' },
      ]),
    );
    const m = await import('../src/ui/media/download-problems.ts');
    const list = m.downloadProblems();
    expect(list.map((x) => [x.outcome, x.tries, x.sourceId, x.postId, x.legacy])).toEqual([
      ['gave-up', 0, 'site3', '9', true],
      ['retrying', 1, 'site3', '9', true],
    ]);
    expect(list[0]?.message).toBe("Apple's downloader fetched it, but it couldn't be copied to a file (MP4, MOV and re-encode refused).");
    expect(m.failedDownloads()).toEqual([]); // no post kept: nothing to retry from Downloads
    vi.resetModules();
    const again = await import('../src/ui/media/download-problems.ts');
    expect(again.downloadProblems()).toHaveLength(2); // not taken in twice
  });

  it('reads the detail from a native rejection, a DlError and a skipped file', async () => {
    const m = await import('../src/ui/media/download-problems.ts');
    expect(m.problemDetailOf(nativeReject('x', 'UNSUPPORTED', { step: 'pieces', http: '403' }))).toEqual({ step: 'pieces', http: '403' });
    expect(m.problemDetailOf({ detail: { kind: 'file', bytes: '12' } })).toEqual({ kind: 'file', bytes: '12' });
    expect(m.problemDetailOf(new Error('plain'))).toEqual({});
    expect(m.detailRows({ detail: { bytes: '18400000', zeta: 'z', step: 'pieces' } })).toEqual([
      ['step', 'pieces'],
      ['bytes', '18.4 MB'],
      ['zeta', 'z'],
    ]);
  });
});

describe('the queue records its failures', () => {
  it('each failed try and the final skip land in Download Problems with the native detail and the page step', async () => {
    const { createDownloadQueue, annotate } = await import('../src/ui/media/download-queue.ts');
    const probs = await import('../src/ui/media/download-problems.ts');
    const seen: { final: boolean; err: unknown }[] = [];
    const q = createDownloadQueue({
      run: () => Promise.reject(annotate(nativeReject('the saved copy didn’t open on this iPhone', 'UNSUPPORTED', { step: 'check copy', kind: 'hls-fmp4', route: 'in-app' }), { 'page.step': 'native download', streams: 'hls ×1' })),
      abort: () => Promise.resolve(),
      discard: () => Promise.resolve(),
      load: () => null,
      save: () => undefined,
      log: () => undefined,
      failed: (it, err, final) => {
        seen.push({ final, err });
        probs.recordDownloadProblem({ id: it.id, sourceId: it.sourceId, postId: it.post.id, title: it.post.title, code: 'UNSUPPORTED', message: (err as Error).message, detail: probs.problemDetailOf(err), tries: it.tries, outcome: final ? 'gave-up' : 'retrying', post: it.post });
      },
      backoffMs: [5, 5, 5],
      watchdogMs: 1000,
    });
    q.start();
    const r = q.add({ id: 'site3_123', sourceId: 'site3', post });
    await r.done.catch(() => undefined);
    expect(seen.map((x) => x.final)).toEqual([false, false, true]);
    const list = probs.downloadProblems();
    expect(list).toHaveLength(3);
    // The native detail and the page step, plus the phase the try was in (download-queue.ts withPhase).
    expect(list[0]?.detail).toEqual({ step: 'check copy', kind: 'hls-fmp4', route: 'in-app', 'page.step': 'native download', streams: 'hls ×1', phase: 'downloading · no data yet', 'phase.for': '0 s' });
    expect(probs.failedDownloads().map((x) => x.id)).toEqual(['site3_123']);
  });

  it('annotate keeps the code and message the queue decides on (throttle, no space, cancel)', async () => {
    const { annotate, isThrottle } = await import('../src/ui/media/download-queue.ts');
    const t = annotate(nativeReject('slow down, retry after 30 s', 'HTTP_429', { http: '429' }), { 'page.step': 'native download' });
    expect(isThrottle(t)).toBe(true);
    expect(t.message).toBe('slow down, retry after 30 s');
    expect(t.detail).toEqual({ http: '429', 'page.step': 'native download' });
    expect(annotate(Object.assign(new Error('x'), { code: 'CANCELLED' }), {}).code).toBe('CANCELLED');
  });
});
