/**
 * The adapters' page renders (ctx.browser.render → the hidden web view, BrowserRenderer in BrowserFetcher.swift) go
 * through here: one at a time (the web view renders one page at a time anyway, up to 20 s each), so this queue, not
 * the native one, decides the order:
 *   - 'user' renders (the reader, a series page, verify) always go before 'background' ones (Browse's merged home,
 *     its taste rows), so Browse never holds the hidden browser ahead of what the owner is looking at;
 *   - a render that waited more than a minute to start is dropped (TIMEOUT, retryable): whoever asked has moved on;
 *   - at most 12 background renders wait; more are refused (BUSY) instead of piling up.
 */

export type RenderPriority = 'user' | 'background';

export interface RenderQueueOptions {
  now(): number;
  /** How long a render may wait to start (default 60 s). */
  maxWaitMs?: number;
  /** Background renders that may wait (default 12). */
  maxBackground?: number;
}

interface Job<O, R> {
  url: string;
  opts: O;
  at: number;
  resolve: (r: R) => void;
  reject: (e: unknown) => void;
}

const err = (message: string, code: string): Error => Object.assign(new Error(message), { code, retryable: true });

/** Wraps a render function; `opts.priority` (default 'user') picks the lane and is not passed on. */
export function createRenderQueue<O extends { priority?: RenderPriority }, R>(render: (url: string, opts: Omit<O, 'priority'>) => Promise<R>, o: RenderQueueOptions): (url: string, opts: O) => Promise<R> {
  const maxWait = o.maxWaitMs ?? 60_000;
  const maxBackground = o.maxBackground ?? 12;
  const lanes: Record<RenderPriority, Job<O, R>[]> = { user: [], background: [] };
  let busy = false;

  const next = (): Job<O, R> | undefined => {
    for (;;) {
      const job = lanes.user.shift() ?? lanes.background.shift();
      if (!job) return undefined;
      if (o.now() - job.at <= maxWait) return job;
      job.reject(err('The page took too long to load: try again', 'TIMEOUT'));
    }
  };

  const pump = (): void => {
    if (busy) return;
    const job = next();
    if (!job) return;
    busy = true;
    const { priority: _priority, ...rest } = job.opts;
    // A render that throws instead of rejecting still frees the queue.
    const p = Promise.resolve().then(() => render(job.url, rest));
    p.then(job.resolve, job.reject).finally(() => {
      busy = false;
      pump();
    });
  };

  return (url, opts) =>
    new Promise<R>((resolve, reject) => {
      const lane: RenderPriority = opts.priority === 'background' ? 'background' : 'user';
      if (lane === 'background' && lanes.background.length >= maxBackground) {
        reject(err('Too many pages are loading: try again in a moment', 'BUSY'));
        return;
      }
      lanes[lane].push({ url, opts, at: o.now(), resolve, reject });
      pump();
    });
}
