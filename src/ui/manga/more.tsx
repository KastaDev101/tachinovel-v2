/**
 * Manhwa › More (New Chapters, For You, Downloads, Manhwa Settings). The screens behind it (For You: Browse's picks; Downloads:
 * chapters saved on the phone; Manhwa Settings; Categories) are their own script, ui-manga-more.js (more-entry.ts,
 * tools/ui-chunk.ts), loaded the first time one opens or when the page is idle after Manhwa opens.
 */
import type { VNode } from 'preact';
import { useEffect } from 'preact/hooks';
// Type-only: brings in the global `__TN_BACKUP__` declaration (the module itself ships in index.html).
import type {} from '../native/backup-ui.ts';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { pushV2 } from '../shell/routes.tsx';
import { lazyScreens, lazyScript } from '../shell/lazy-script.tsx';
import { mangaChanged } from './data.ts';
import type { MangaBrowseUi } from './browse-entry.ts';
import type { MangaMigrateUi } from './migrate-entry.ts';
import type { MangaMoreUi } from './more-entry.ts';
import type { MangaSummary } from './types.ts';
import type { BrowseGroup } from './source-groups.ts';

/** ui-manga-more.js: the screens behind Manhwa › More. */
export const mangaMoreScript = lazyScript<MangaMoreUi>('ui-manga-more.js', '__tnMangaMoreUi', 'The Manhwa screens didn’t load');
const MoreLazy = lazyScreens(mangaMoreScript, { testId: 'manga-loading', message: 'The Manhwa screens didn’t load.' });

function MRow(props: { id: string; title: string; icon: string; run: () => void }): VNode {
  return (
    <button type="button" class="mrow tap tap-row" onClick={props.run} data-testid={props.id}>
      <Icon name={props.icon} size={24} class="mrow-icon" />
      <span class="mrow-title">{props.title}</span>
      <Icon name="chevron.right" size={14} class="mrow-chevron" />
    </button>
  );
}

export function MangaMoreScreen(): VNode {
  // More was tapped: its screens' script next, so they open without a spinner.
  useEffect(() => mangaMoreScript.prefetch(), []);
  return (
    <Screen title="More" large testId="screen-manga-more">
      <div class="mlist">
        <div class="mgroup">
          <MRow id="manga-more-new" title="New Chapters" icon="bolt.fill" run={() => pushV2({ name: 'mangaUpdates' })} />
          <MRow id="manga-more-foryou" title="For You" icon="star.fill" run={() => pushV2({ name: 'mangaForYou' })} />
          <MRow id="manga-more-downloads" title="Downloads" icon="arrow.down.circle" run={() => pushV2({ name: 'mangaDownloads' })} />
        </div>
        <div class="mgroup">
          <MRow id="manga-more-import" title="Import from Tachimanga" icon="arrow.down.doc" run={() => void globalThis.__TN_BACKUP__?.importTachimanga().then((done) => done && mangaChanged())} />
        </div>
        <div class="mgroup">
          <MRow id="manga-more-settings" title="Manhwa Settings" icon="gearshape" run={() => pushV2({ name: 'settingsManga' })} />
        </div>
      </div>
    </Screen>
  );
}

export const MangaForYouScreen = (): VNode => <MoreLazy name="MangaForYouScreen" props={{}} />;
/** Manhwa › More › Downloads (downloads-screen.tsx). */
export const MangaDownloadsScreen = (): VNode => <MoreLazy name="MangaDownloadsScreen" props={{}} />;
/** Manhwa's Downloads tab (the same screen as a root screen). */
export const MangaDownloadsTab = (): VNode => <MoreLazy name="MangaDownloadsScreen" props={{ tab: true }} />;
/** Manhwa › New Chapters by day (new-chapters.tsx). */
export const MangaNewChaptersScreen = (): VNode => <MoreLazy name="MangaNewChaptersScreen" props={{}} />;
/** Settings › Manhwa (settings.tsx). */
export const MangaSettingsScreen = (): VNode => <MoreLazy name="MangaSettingsScreen" props={{}} />;
/** Settings › Manhwa › Browse Tabs › one tab: which sources feed it (browse-tabs-settings.tsx). */
export const MangaBrowseTabScreen = (props: { tab: BrowseGroup }): VNode => <MoreLazy name="MangaBrowseTabScreen" props={props} />;
/** Settings › Manhwa › Categories (categories.tsx). */
export const MangaCategoriesScreen = (): VNode => <MoreLazy name="MangaCategoriesScreen" props={{}} />;
/** The series page's "Also on" sheet content (also-on-sheet.tsx). */
export const MangaAlsoOnList = (props: { series: MangaSummary; chapterCount?: number; onClose: () => void }): VNode => <MoreLazy name="MangaAlsoOnList" props={props} testId="manga-also-loading" />;
/** The series page's Add to Library / Edit Categories picker (categories.tsx). */
export const MangaCategoryPick = (props: { selected: readonly string[]; onChange: (ids: string[]) => void }): VNode => <MoreLazy name="MangaCategoryPick" props={props} testId="manga-category-loading" />;
/** ui-manga-browse.js: the Browse tab (browse-entry.ts), fetched as soon as Manhwa opens (section.tsx). */
export const mangaBrowseScript = lazyScript<MangaBrowseUi>('ui-manga-browse.js', '__tnMangaBrowseUi', 'Browse didn’t load');
const BrowseLazy = lazyScreens(mangaBrowseScript, { testId: 'manga-loading', message: 'Browse didn’t load.' });
/** Manhwa's Browse tab (browse.tsx). */
export const MangaBrowseScreen = (): VNode => <BrowseLazy name="MangaBrowseScreen" props={{}} />;
/** Search across the Browse group's sources (search.tsx, in the Browse script). */
export const MangaGlobalSearchScreen = (props: { query?: string }): VNode => <BrowseLazy name="MangaGlobalSearchScreen" props={props} />;
/** Every source that's on, each opening its own browse (sources-list.tsx, in the Browse script; like ERO's Sources). */
export const MangaSourcesScreen = (): VNode => <BrowseLazy name="MangaSourcesScreen" props={{}} />;
/** A genre's merged grid (search.tsx, in the Browse script). */
export const MangaGenreScreen = (props: { genre: string; adult?: boolean; group?: BrowseGroup }): VNode => <BrowseLazy name="MangaGenreScreen" props={props} />;
/** ui-manga-migrate.js: Migrate (migrate-entry.ts), loaded when one of its screens opens. */
export const mangaMigrateScript = lazyScript<MangaMigrateUi>('ui-manga-migrate.js', '__tnMangaMigrateUi', 'The Migrate screen didn’t load');
const MigrateLazy = lazyScreens(mangaMigrateScript, { testId: 'manga-loading', message: 'The Migrate screen didn’t load.' });
/** Migrate one series to another source (migrate.tsx). */
export const MangaMigrateScreen = (props: { sourceId: string; mangaKey: string; title?: string }): VNode => <MigrateLazy name="MangaMigrateScreen" props={props} />;
/** Every series of one source (Settings › Manhwa › Migrate Series) or the library's selection (migrate.tsx). */
export const MangaMigrateAllScreen = (props: { sourceId: string; keys?: string[] }): VNode => <MigrateLazy name="MangaMigrateAllScreen" props={props} />;
