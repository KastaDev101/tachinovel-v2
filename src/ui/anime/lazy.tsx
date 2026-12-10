/**
 * The Anime screens load as their own script (entry.ts → www/ui-anime.js, tools/ui-chunk.ts) the first time they
 * are needed, or a moment after launch, whichever comes first. Until it has run, a screen shows a spinner in place
 * (the pane or the pushed layer is already full size, so nothing shifts); if it can't load, an error with Retry.
 */
import type { ComponentProps, VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { computed } from '@preact/signals';
import { Spinner } from '@v1/ui/components/controls.tsx';
import { ErrorState } from '@v1/ui/components/feedback.tsx';
import type { AnimeUi } from './entry.ts';
import { animeNewEpisodes } from './state.ts';

export const ANIME_SCRIPT = 'ui-anime.js';
export const animeUpdatesBadge = computed(() => animeNewEpisodes.value);

const g = globalThis as { __tnAnimeUi?: AnimeUi };
let pending: Promise<AnimeUi> | null = null;

export function loadAnimeUi(): Promise<AnimeUi> {
  if (g.__tnAnimeUi) return Promise.resolve(g.__tnAnimeUi);
  pending ??= new Promise<AnimeUi>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = ANIME_SCRIPT;
    s.async = true;
    const fail = (): void => {
      pending = null;
      s.remove();
      reject(Object.assign(new Error('The Anime screens didn’t load'), { code: 'UNKNOWN' }));
    };
    s.onload = () => (g.__tnAnimeUi ? resolve(g.__tnAnimeUi) : fail());
    s.onerror = fail;
    document.head.appendChild(s);
  });
  return pending;
}

/** Load it a moment after launch (idle), so the first tap on Anime is instant. */
export function preloadAnimeUi(delayMs = 2500): void {
  setTimeout(() => void loadAnimeUi().catch(() => undefined), delayMs);
}

type Name = keyof AnimeUi;

export function AnimeLazy<N extends Name>(props: { name: N; props: ComponentProps<AnimeUi[N]>; testId?: string }): VNode {
  const [ui, setUi] = useState<AnimeUi | undefined>(g.__tnAnimeUi);
  const [failed, setFailed] = useState(false);
  const load = (): void => {
    setFailed(false);
    loadAnimeUi().then(setUi, () => setFailed(true));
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
    <div class="mg-lazy" data-testid={props.testId ?? 'anime-loading'}>
      {failed ? <ErrorState error={{ code: 'UNKNOWN', message: 'The Anime screens didn’t load.', retryable: true, offline: false }} onRetry={load} /> : <Spinner size={28} />}
    </div>
  );
}
