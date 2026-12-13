/**
 * The genre-cards script's loader (main bundle side of www/ui-genre-cards.js): <GenreCards view=…> draws one of its
 * views, and a placeholder of the same height until it has run (nothing shifts); `globalThis.__TN_GENRES__` is the
 * hook tools/v1-genre-cards.ts patches v1's novel page and Genres sheet to call; genreArt() gives ERO cards
 * (ero-card.ts) their colour and picture.
 */
import './lazy.css';
import { type FunctionComponent, h, type VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Icon } from '@v1/ui/components/icon.tsx';
import { lazyScript } from '../shell/lazy-script.tsx';
import type { Paint } from './ero-art.ts';
import type { GenreCardsUi } from './entry.ts';

export const genreCardsScript = lazyScript<GenreCardsUi>('ui-genre-cards.js', '__tnGenreCardsUi', 'Couldn’t load genres.');

type Views = GenreCardsUi['views'];
type PropsOf<C> = C extends (p: infer P) => unknown ? P : never;

/** Placeholder heights per view (lazy.css; the genre-cards walker checks them against the drawn cards). */
const WAIT: Record<keyof Views, string> = { NovelBrowseRow: 'gb-wait is-cards', NovelSeries: 'gb-wait is-series', SeriesGenres: 'gb-wait is-series', NovelRecent: 'gb-wait is-recent', NovelAll: 'gb-wait is-all' };

/** What stands in until the script has run: nothing where the view draws nothing, else a box of its height. */
function Wait(p: { view: keyof Views; props: object }): VNode | null {
  if (p.view === 'NovelBrowseRow') {
    const q = p.props as PropsOf<Views['NovelBrowseRow']>;
    if (q.genres && q.genres.length === 0 && !q.onForYou) return null;
    // The row's own header (already working: See All opens the Genres sheet), then the cards' box.
    return (
      <section class="dc-row gb-row" aria-busy="true">
        <div class="dc-row-head">
          <h2 class="dc-row-title">
            {q.genres ? (
              <button type="button" class="dc-row-more tap tap-dim" onClick={q.onMore} aria-label="Genres, See All">
                Genres
                <Icon name="chevron.right" size={18} class="dc-row-chev" />
              </button>
            ) : (
              'Genres'
            )}
          </h2>
        </div>
        <div class={WAIT.NovelBrowseRow} aria-hidden="true" />
      </section>
    );
  }
  if ((p.view === 'NovelSeries' || p.view === 'SeriesGenres') && (p.props as { genres: readonly string[] }).genres.length === 0) return null;
  if (p.view === 'NovelRecent' && (p.props as PropsOf<Views['NovelRecent']>).searches.length === 0) return null;
  return <div class={WAIT[p.view]} aria-hidden="true" />;
}

export function GenreCards<N extends keyof Views>(props: { view: N; props: PropsOf<Views[N]> }): VNode | null {
  const [ui, setUi] = useState(genreCardsScript.loaded());
  useEffect(() => {
    if (!ui) void genreCardsScript.load().then(setUi, () => undefined);
  }, [ui]);
  if (!ui) return <Wait view={props.view} props={props.props} />;
  // The view named by `view` as its own component (its hooks stay its own), with the props checked at the call.
  return h(ui.views[props.view] as FunctionComponent<object>, props.props as object);
}

interface GenresHook {
  series(p: PropsOf<Views['NovelSeries']>): VNode | null;
  recent(p: PropsOf<Views['NovelRecent']>): VNode;
  all(p: PropsOf<Views['NovelAll']>): VNode;
}

declare global {
  /** Web Novels' genres as cards in v1's novel page and Genres sheet (tools/v1-genre-cards.ts). */
  var __TN_GENRES__: GenresHook | undefined;
}

globalThis.__TN_GENRES__ = {
  series: (p) => <GenreCards view="NovelSeries" props={p} />,
  recent: (p) => <GenreCards view="NovelRecent" props={p} />,
  all: (p) => <GenreCards view="NovelAll" props={p} />,
};

/** ERO genre cards under `root`: their colour, look and pictures (loads the script first). */
export function genreArt(root: ParentNode, paint: Paint): void {
  void genreCardsScript.load().then((ui) => ui.watchGenreArt(root, paint), () => undefined);
}
