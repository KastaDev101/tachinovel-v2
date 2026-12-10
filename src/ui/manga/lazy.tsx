/**
 * The Manhwa screens load as their own script (entry.ts → www/ui-manga.js) the first time they are needed, or a
 * moment after launch, whichever comes first. Until it has run, a screen shows a spinner in place (no layout shift:
 * the pane or the pushed layer is already full size); if it can't load, an error with Retry.
 */
import type { ComponentProps, VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { computed } from '@preact/signals';
import { Spinner } from '@v1/ui/components/controls.tsx';
import { ErrorState } from '@v1/ui/components/feedback.tsx';
import type { MangaUi } from './entry.ts';
import { mangaUnreadUpdates } from './state.ts';
import './shared-registry.ts';

export const MANGA_SCRIPT = 'ui-manga.js';
export const mangaUpdatesBadge = computed(() => mangaUnreadUpdates.value);

const g = globalThis as { __tnMangaUi?: MangaUi };
let pending: Promise<MangaUi> | null = null;

export function loadMangaUi(): Promise<MangaUi> {
  if (g.__tnMangaUi) return Promise.resolve(g.__tnMangaUi);
  pending ??= new Promise<MangaUi>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = MANGA_SCRIPT;
    s.async = true;
    const fail = (): void => {
      pending = null;
      s.remove();
      reject(Object.assign(new Error('The Manhwa screens didn’t load'), { code: 'UNKNOWN' }));
    };
    s.onload = () => (g.__tnMangaUi ? resolve(g.__tnMangaUi) : fail());
    s.onerror = fail;
    document.head.appendChild(s);
  });
  return pending;
}

/** Load it a moment after launch (idle), so the first tap on Manhwa is instant. */
export function preloadMangaUi(delayMs = 1500): void {
  setTimeout(() => void loadMangaUi().catch(() => undefined), delayMs);
}

type Name = keyof MangaUi;

export function MangaLazy<N extends Name>(props: { name: N; props: ComponentProps<MangaUi[N]>; testId?: string }): VNode {
  const [ui, setUi] = useState<MangaUi | undefined>(g.__tnMangaUi);
  const [failed, setFailed] = useState(false);
  const load = (): void => {
    setFailed(false);
    loadMangaUi().then(setUi, () => setFailed(true));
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
    <div class="mg-lazy" data-testid={props.testId ?? 'manga-loading'}>
      {failed ? <ErrorState error={{ code: 'UNKNOWN', message: 'The Manhwa screens didn’t load.', retryable: true, offline: false }} onRetry={load} /> : <Spinner size={28} />}
    </div>
  );
}
