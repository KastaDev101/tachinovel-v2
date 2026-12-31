/**
 * The recs script's loader (main bundle side of www/ui-recs.js, personal flavor): <Recs view=…> draws one of its views,
 * a skeleton row of the same size until it has run (an error with Retry if it can't load); RecsScreen draws its
 * screens (spinner first). `globalThis.__TN_RECS__` is the hook tools/v1-recs.ts patches v1's novel page to call.
 */
import { type FunctionComponent, h, type VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { ErrorState } from '@v1/ui/components/feedback.tsx';
import { lazyScreens, lazyScript } from '../shell/lazy-script.tsx';
import type { RecsUi } from './entry.ts';

export const recsScript = lazyScript<RecsUi>('ui-recs.js', '__tnRecsUi', 'Top Rated didn’t load.');

type Views = RecsUi;
type PropsOf<C> = C extends (p: infer P) => unknown ? P : never;

/** The screens (See All) by name, with a spinner until the script has run. */
export const RecsScreen = lazyScreens(recsScript, { testId: 'recs-loading', message: 'Top Rated didn’t load.' });

function Skeleton(p: { title: string; failed: boolean; onRetry: () => void }): VNode {
  return (
    <section class="dc-row" aria-busy={p.failed ? undefined : 'true'} data-testid="recs-wait">
      <div class="dc-row-head">
        <h2 class="dc-row-title">{p.title}</h2>
      </div>
      {p.failed ? (
        <div class="dc-state">
          <ErrorState error={{ code: 'UNKNOWN', message: 'Top Rated didn’t load.', retryable: true, offline: false }} onRetry={p.onRetry} compact />
        </div>
      ) : (
        <div class="dc-hrow hscroll" data-noswipe>
          {Array.from({ length: 4 }, (_, i) => (
            <span class="dc-skel-tile" key={i} aria-hidden="true">
              <span class="dc-skel-cover skel" />
              <span class="dc-skel-line skel" />
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

const ROW_TITLE: Partial<Record<keyof Views, string>> = { MoreLikeThis: 'More Like This', NovelMoreLikeThis: 'More Like This' };

/** A row view of the recs script (Top Rated, More Like This). */
export function Recs<N extends keyof Views>(props: { view: N; props: PropsOf<Views[N]> }): VNode {
  const [ui, setUi] = useState(recsScript.loaded());
  const [failed, setFailed] = useState(false);
  const load = (): void => {
    setFailed(false);
    recsScript.load().then(setUi, () => setFailed(true));
  };
  useEffect(() => {
    if (!ui) load();
  }, []);
  if (!ui) return <Skeleton title={ROW_TITLE[props.view] ?? (props.props as { title?: string }).title ?? 'Top Rated'} failed={failed} onRetry={load} />;
  return h(ui[props.view] as FunctionComponent<object>, props.props as object);
}

interface RecsHook {
  novel(p: PropsOf<Views['NovelMoreLikeThis']>): VNode;
}

declare global {
  /** More Like This on v1's novel page (tools/v1-recs.ts). */
  var __TN_RECS__: RecsHook | undefined;
}

if (__FLAVOR__ === 'personal') globalThis.__TN_RECS__ = { novel: (p) => <Recs view="NovelMoreLikeThis" props={p} /> };
