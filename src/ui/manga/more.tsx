/**
 * Manhwa › More (For You, Downloads, Manhwa Settings). The screens behind it (For You: Browse's picks; Downloads:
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
import type { MangaMoreUi } from './more-entry.ts';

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
          <MRow id="manga-more-foryou" title="For You" icon="star.fill" run={() => pushV2({ name: 'mangaForYou' })} />
          <MRow id="manga-more-downloads" title="Downloads" icon="arrow.down.circle" run={() => pushV2({ name: 'mangaDownloads' })} />
        </div>
        <div class="mgroup">
          <MRow id="manga-more-import" title="Import from Tachimanga" icon="square.and.arrow.down" run={() => void globalThis.__TN_BACKUP__?.importTachimanga().then((done) => done && mangaChanged())} />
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
/** Settings › Manhwa (settings.tsx). */
export const MangaSettingsScreen = (): VNode => <MoreLazy name="MangaSettingsScreen" props={{}} />;
/** Settings › Manhwa › Categories (categories.tsx). */
export const MangaCategoriesScreen = (): VNode => <MoreLazy name="MangaCategoriesScreen" props={{}} />;
