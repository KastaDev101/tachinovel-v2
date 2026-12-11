/**
 * Anime › More (New Episodes, Lists, Anime Settings). Settings › Anime (settings.tsx), the Downloads tab
 * (downloads-screen.tsx) and Lists with the series page's list picker (lists-manage.tsx) are their own script, ui-anime-more.js (more-entry.ts, tools/ui-chunk.ts), loaded the first
 * time one opens, when More is tapped, or when the page is idle after Anime opens.
 */
import type { ComponentProps, VNode } from 'preact';
import { useEffect } from 'preact/hooks';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { pushV2 } from '../shell/routes.tsx';
import { lazyScreens, lazyScript } from '../shell/lazy-script.tsx';
import type { AnimeMigrateUi } from './migrate-entry.ts';
import type { AnimeMoreUi } from './more-entry.ts';

/** ui-anime-more.js: Anime › Downloads and Settings › Anime. */
export const animeMoreScript = lazyScript<AnimeMoreUi>('ui-anime-more.js', '__tnAnimeMoreUi', 'The Anime screens didn’t load');
const MoreLazy = lazyScreens(animeMoreScript, { testId: 'anime-loading', message: 'The Anime screens didn’t load.' });

function MRow(props: { id: string; title: string; icon: string; run: () => void }): VNode {
  return (
    <button type="button" class="mrow tap tap-row" onClick={props.run} data-testid={props.id}>
      <Icon name={props.icon} size={24} class="mrow-icon" />
      <span class="mrow-title">{props.title}</span>
      <Icon name="chevron.right" size={14} class="mrow-chevron" />
    </button>
  );
}

export function AnimeMoreScreen(): VNode {
  // More was tapped: Settings' script next, so it opens without a spinner.
  useEffect(() => animeMoreScript.prefetch(), []);
  return (
    <Screen title="More" large testId="screen-anime-more">
      <div class="mlist">
        <div class="mgroup">
          <MRow id="anime-more-new" title="New Episodes" icon="bolt.fill" run={() => pushV2({ name: 'anime', to: { screen: 'updates' } })} />
          <MRow id="anime-more-lists" title="Lists" icon="folder" run={() => pushV2({ name: 'anime', to: { screen: 'lists' } })} />
        </div>
        <div class="mgroup">
          <MRow id="anime-more-settings" title="Anime Settings" icon="gearshape" run={() => pushV2({ name: 'settingsAnime' })} />
        </div>
      </div>
    </Screen>
  );
}

/** Settings › Anime (settings.tsx). */
export const AnimeSettingsScreen = (): VNode => <MoreLazy name="AnimeSettingsScreen" props={{}} testId="anime-loading-settings" />;
/** Anime › More › Lists (lists-manage.tsx). */
export const AnimeListsScreen = (): VNode => <MoreLazy name="AnimeListsScreen" props={{}} />;
/** The series page's Add to Library / Change List picker (lists-manage.tsx). */
export const AnimeListPick = (props: { selected: string; onChange: (id: string) => void }): VNode => <MoreLazy name="AnimeListPick" props={props} testId="anime-list-pick-loading" />;
/** The Library's Sort & Filter sheet content (library-options.tsx). */
export const AnimeLibraryOptionsLazy = (props: ComponentProps<AnimeMoreUi['AnimeLibraryOptions']>): VNode => <MoreLazy name="AnimeLibraryOptions" props={props} testId="anime-options-loading" />;
/** Anime › Downloads (downloads-screen.tsx). */
export const AnimeDownloadsScreen = (): VNode => <MoreLazy name="AnimeDownloadsScreen" props={{}} />;
/** ui-anime-migrate.js: Migrate (migrate-entry.ts), loaded when it opens. */
export const animeMigrateScript = lazyScript<AnimeMigrateUi>('ui-anime-migrate.js', '__tnAnimeMigrateUi', 'The Migrate screen didn’t load');
const MigrateLazy = lazyScreens(animeMigrateScript, { testId: 'anime-loading', message: 'The Migrate screen didn’t load.' });
/** Migrate a show (or the library's selection) to another source (migrate.tsx). */
export const AnimeMigrateScreen = (props: { sourceId: string; animeKey: string; title?: string; keys?: string[] }): VNode => <MigrateLazy name="AnimeMigrateScreen" props={props} />;
