/**
 * A lazy UI script below a section's own script (tools/ui-chunk.ts sub-chunks: ui-manga-more.js, ui-manga-demo.js,
 * ui-anime-more.js, ui-anime-demo.js). Same mechanism as manga/lazy.tsx: a <script> added with createElement (the
 * CSP's 'strict-dynamic' trusts scripts a trusted script adds), which sets a global when it runs. Screens in it show
 * the same spinner in place until it has run (the pane or the pushed layer is already full size, so nothing shifts),
 * and the same error with Retry if it can't load. Lives in the main bundle so both section scripts share one copy.
 */
import type { VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Spinner } from '@v1/ui/components/controls.tsx';
import { ErrorState } from '@v1/ui/components/feedback.tsx';

export interface LazyScript<T> {
  readonly src: string;
  /** The script's exports once it has run (undefined before). */
  loaded(): T | undefined;
  load(): Promise<T>;
  /** Fetch and run it when the page is idle, after `delayMs`, so the first open is instant. */
  prefetch(delayMs?: number): void;
}

/** `after`: a script this one takes modules from (tools/ui-chunk.ts `uses`), loaded and run first. */
export function lazyScript<T>(src: string, globalKey: string, failMessage: string, after?: LazyScript<unknown>): LazyScript<T> {
  const g = globalThis as unknown as Record<string, T | undefined>;
  let pending: Promise<T> | null = null;
  const loaded = (): T | undefined => g[globalKey];
  const add = (): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      const fail = (): void => {
        pending = null;
        s.remove();
        reject(Object.assign(new Error(failMessage), { code: 'UNKNOWN' }));
      };
      s.onload = () => {
        const ui = g[globalKey];
        if (ui) resolve(ui);
        else fail();
      };
      s.onerror = fail;
      document.head.appendChild(s);
    });
  const load = (): Promise<T> => {
    const ready = g[globalKey];
    if (ready) return Promise.resolve(ready);
    pending ??= after
      ? after.load().then(add, () => {
          pending = null;
          throw Object.assign(new Error(failMessage), { code: 'UNKNOWN' });
        })
      : add();
    return pending;
  };
  const prefetch = (delayMs = 0): void => {
    if (g[globalKey]) return;
    setTimeout(() => {
      const run = (): void => void load().catch(() => undefined);
      const idle = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
      if (idle) idle(run, { timeout: 2000 });
      else run();
    }, delayMs);
  };
  return { src, loaded, load, prefetch };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a table of screen components with their own props.
type ScreenTable = Record<string, (p: any) => VNode | null>;
type PropsOf<C> = C extends (p: infer P) => unknown ? P : never;

/** A component that renders one of the script's screens by name (spinner until it has run, error with Retry). */
export function lazyScreens<U extends ScreenTable>(script: LazyScript<U>, opts: { testId: string; message: string }): <N extends keyof U & string>(props: { name: N; props: PropsOf<U[N]>; testId?: string }) => VNode {
  return function LazyScreen<N extends keyof U & string>(props: { name: N; props: PropsOf<U[N]>; testId?: string }): VNode {
    const [ui, setUi] = useState<U | undefined>(script.loaded());
    const [failed, setFailed] = useState(false);
    const load = (): void => {
      setFailed(false);
      script.load().then(setUi, () => setFailed(true));
    };
    useEffect(() => {
      if (!ui) load();
    }, []);
    if (ui) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- one of the screens, picked by name; its props are checked by the caller's type.
      const C = ui[props.name] as (p: any) => VNode;
      return <C {...(props.props as object)} />;
    }
    return (
      <div class="mg-lazy" data-testid={props.testId ?? opts.testId}>
        {failed ? <ErrorState error={{ code: 'UNKNOWN', message: opts.message, retryable: true, offline: false }} onRetry={load} /> : <Spinner size={28} />}
      </div>
    );
  };
}
