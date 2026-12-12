/**
 * Web Novels › Browse in the design of Manhwa, Anime and ERO (owner, 2026-12-12; design A, docs/design/directions):
 * large title, one search field (searches every source: v1's global search), then the discovery home built from the
 * shared pieces (src/ui/discover): a featured carousel, Continue Reading, Popular and Latest Updates merged from your
 * sources, Genres (+ For You), and the Sources row whose header opens the Sources list (sources.tsx). Everything v1's
 * Browse had stays one tap away: a source's own browse (cards, the list, long-press menu), Latest by source, the
 * Genres sheet and genre search, For You, Languages, Extensions (bar button, the Get Sources card, the list), the
 * first-run Get Started card, In Library marks (live, from the library).
 */
import './novels.css';
import type { VNode } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { HistoryEntry } from '@v1/shared/contracts/domain.ts';
import type { BrowseItem } from '@v1/shared/contracts/protocol.ts';
import { bridge } from '@v1/ui/bridge/client.ts';
import { BarButton, SearchField } from '@v1/ui/components/controls.tsx';
import { Cover } from '@v1/ui/components/cover.tsx';
import { EmptyState, ErrorState } from '@v1/ui/components/feedback.tsx';
import { useAsync } from '@v1/ui/components/hooks.ts';
import { Icon } from '@v1/ui/components/icon.tsx';
import { useRefreshWhenShown } from '@v1/ui/components/navigator.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { inLanguages, languageName } from '@v1/ui/screens/browse.tsx';
import { GenresSheet, itemLabel } from '@v1/ui/screens/genre.tsx';
import { openNovel, openReader, push } from '@v1/ui/state/nav.ts';
import { library, libraryKeys, progressVersion, reloadSources, settings, sources } from '@v1/ui/state/store.ts';
import { DiscoverHero, DiscoverRow, GenreChips, type HeroSlide } from '../discover/home.tsx';
import { dismissGetStarted, getStartedDismissed, v1Browse } from './browse-v1.ts';
import { GENRE_CHIPS, heroArt, itemKey, loadNovelHome, LOADING, readNow, type NovelHome } from './home-data.ts';
import { NovelSourcesRow, openExtensions, orderedSources } from './sources.tsx';

/** Featured slides on top. */
const HERO = 5;
/** Continue Reading: the most recent reads. */
const RECENT = 12;

/** The Get Started card showed this session: it stays while you install the first suggestions (v1's rule). */
let welcomeShownThisSession = false;

function NovelTile({ it, inLibrary, source }: { it: BrowseItem; inLibrary: boolean; source: string | undefined }): VNode {
  return (
    <button
      type="button"
      class={`gs-item tap tap-scale${inLibrary ? ' is-in-library' : ''}`}
      onClick={() => openNovel(it)}
      aria-label={source ? `${itemLabel(it.name, { inLibrary })}, ${source}` : itemLabel(it.name, { inLibrary })}
      data-testid="novel-browse-tile"
      data-key={itemKey(it)}
    >
      <span class="grid-cover-wrap">
        <Cover src={it.cover} pluginId={it.pluginId} title={it.name} />
        {inLibrary && (
          <span class="badges">
            <span class="badge badge-library">In library</span>
          </span>
        )}
      </span>
      <span class="gs-name clamp-2">{it.name}</span>
      {source && <span class="dc-tile-sub ellipsis">{source}</span>}
    </button>
  );
}

function ResumeTile({ h }: { h: HistoryEntry }): VNode {
  return (
    <button type="button" class="gs-item tap tap-scale" onClick={() => openReader(h.pluginId, h.path, h.chapterPath, h.novelName)} aria-label={`${h.novelName}, continue ${h.chapterName}`} data-testid="novel-continue-item">
      <span class="grid-cover-wrap">
        <Cover src={h.cover} pluginId={h.pluginId} title={h.novelName} />
      </span>
      <span class="gs-name clamp-2">{h.novelName}</span>
      <span class="dc-tile-sub ellipsis">{h.chapterName}</span>
    </button>
  );
}

/** Featured: popular novels with a cover, ones not in your library first. */
function heroItems(popular: readonly BrowseItem[], keys: ReadonlySet<string>): BrowseItem[] {
  const withCover = popular.filter((it) => it.cover);
  return [...withCover.filter((it) => !keys.has(itemKey(it))), ...withCover.filter((it) => keys.has(itemKey(it)))].slice(0, HERO);
}

export function NovelBrowseScreen(): VNode {
  const all = sources.value;
  const languages = settings.value.languages;
  const list = useMemo(() => orderedSources(all, languages), [all, languages]);
  const names = useMemo(() => new Map(all.map((s) => [s.id, s.name] as const)), [all]);
  const keys = libraryKeys.value;
  const [home, setHome] = useState<NovelHome>(LOADING);
  const [round, setRound] = useState(0);
  const [query, setQuery] = useState('');
  const [langOpen, setLangOpen] = useState(false);
  const [genresOpen, setGenresOpen] = useState(false);
  const [dismissed, setDismissed] = useState(getStartedDismissed);
  const [art, setArt] = useState<ReadonlyMap<string, string | undefined>>(new Map());

  // Continue Reading follows your reading (reloads when progress changes while Browse is shown).
  const recent = useAsync(() => bridge().call('history.list', { limit: RECENT }), []);
  useRefreshWhenShown('browse', () => progressVersion.value, () => void recent.reload({ silent: true }));

  // The rows reload when the set of sources changes (not when their order does), and on pull-to-refresh.
  const setKey = list
    .map((s) => `${s.id}@${s.version}`)
    .sort()
    .join(',');
  useEffect(() => {
    let live = true;
    if (list.length === 0) {
      setHome({ popular: [], latest: [], genres: [], offline: false });
      return;
    }
    setHome(LOADING);
    void loadNovelHome(list, (patch) => live && setHome((h) => ({ ...h, ...patch })), () => live).catch(
      () => live && setHome((h) => ({ popular: h.popular ?? [], latest: h.latest ?? [], genres: h.genres ?? [], offline: h.offline })),
    );
    return () => {
      live = false;
    };
  }, [setKey, round]);

  const hero = useMemo(() => (home.popular ? heroItems(home.popular, keys) : null), [home.popular, keys]);
  // Hero art: covers some sites only serve to their own pages come through the core (like every cover in the app).
  useEffect(() => {
    let live = true;
    for (const it of hero ?? []) {
      const url = it.cover;
      if (!url || art.has(url)) continue;
      void heroArt(it.pluginId, url).then((src) => live && setArt((m) => new Map(m).set(url, src)));
    }
    return () => {
      live = false;
    };
  }, [hero]);

  const refresh = async (): Promise<void> => {
    await reloadSources();
    void recent.reload({ silent: true });
    setRound((n) => n + 1);
  };

  const entries = library.value;
  const slides: HeroSlide[] | null = hero
    ? hero.map((it) => {
        const entry = entries.find((e) => e.key === itemKey(it));
        const resume = entry?.lastChapterPath !== undefined;
        const count = it.chapterCount;
        return {
          id: itemKey(it),
          title: it.name,
          art: it.cover ? art.get(it.cover) : undefined,
          kicker: `Popular on ${names.get(it.pluginId) ?? it.pluginId}`,
          ...(entry ? { meta: 'In Library' } : count ? { meta: `${count} ${count === 1 ? 'chapter' : 'chapters'}` } : {}),
          playLabel: resume ? 'Continue' : 'Read Now',
          onPlay: () => void readNow(it),
          onInfo: () => openNovel(it),
        };
      })
    : null;

  const reads = recent.data ?? null;
  const canForYou = list.some((s) => s.hasFilters) && entries.some((e) => e.lastReadAt !== undefined);
  const firstRun = all.every((s) => s.builtIn);
  if (firstRun && !dismissed) welcomeShownThisSession = true;
  const showWelcome = !dismissed && (firstRun || welcomeShownThisSession);
  const otherLang = all.filter((s) => s.enabled && !inLanguages(s.lang, languages)).length;
  const loaded = home.popular !== null && home.latest !== null;
  const nothing = loaded && home.popular?.length === 0 && home.latest?.length === 0 && (reads?.length ?? 0) === 0;
  const tile = (it: BrowseItem): VNode => <NovelTile key={itemKey(it)} it={it} inLibrary={keys.has(itemKey(it))} source={names.get(it.pluginId)} />;
  const v1 = v1Browse();

  let body: VNode;
  if (list.length === 0)
    body = (
      <div class="dc-state">
        <EmptyState
          icon="puzzlepiece.extension"
          title="No Sources"
          message={
            all.length > 0 && otherLang > 0
              ? `None of your sources are in ${languages.map(languageName).join(' or ')}. Change Languages, or add sources in Extensions.`
              : 'Add sources in Extensions: a plugin repository or a pasted plugin.'
          }
          action={{ label: 'Open Extensions', onClick: openExtensions }}
          testId="novel-browse-empty"
        />
      </div>
    );
  else if (nothing && home.offline)
    body = (
      <>
        <div class="dc-state">
          <ErrorState error={{ code: 'NETWORK', message: 'Browsing needs a connection. Downloaded chapters still open.', retryable: true, offline: true }} onRetry={() => setRound((n) => n + 1)} />
        </div>
        <NovelSourcesRow />
      </>
    );
  else
    body = (
      <div data-testid="novel-discover">
        <DiscoverHero slides={slides} testId="novel-hero" />
        {reads && reads.length > 0 && <DiscoverRow title="Continue Reading" items={reads} testId="novel-row-continue" render={(h) => <ResumeTile key={itemKey(h)} h={h} />} />}
        <DiscoverRow title="Popular" items={home.popular} testId="novel-row-popular" render={tile} />
        <DiscoverRow title="Latest Updates" items={home.latest} testId="novel-row-latest" onMore={() => push({ name: 'latest' })} render={tile} />
        <GenreChips
          genres={home.genres}
          max={GENRE_CHIPS}
          onPick={(genre) => push({ name: 'genre', genre })}
          onMore={() => setGenresOpen(true)}
          testId="novel-genres"
          lead={
            canForYou ? (
              <button type="button" class="chip pressable dc-chip tn-nv-foryou" onClick={() => push({ name: 'forYou' })} data-testid="novel-browse-foryou">
                <Icon name="star.fill" size={13} />
                For You
              </button>
            ) : undefined
          }
        />
        {nothing && (
          <div class="dc-state">
            <EmptyState icon="books.vertical.fill" title="Nothing to Show Yet" message="Your sources had nothing to list. Pull down to try again, or open a source below." testId="novel-browse-nothing" />
          </div>
        )}
        <NovelSourcesRow />
      </div>
    );

  return (
    <Screen
      title="Browse"
      large
      tab="browse"
      testId="screen-browse"
      onRefresh={refresh}
      right={
        <>
          <BarButton icon="translate" label="Languages" onClick={() => setLangOpen(true)} testId="language-filter" />
          <BarButton icon="puzzlepiece.extension" label="Extensions" onClick={openExtensions} testId="browse-extensions" />
        </>
      }
      accessory={
        <div class="tn-nv-acc">
          <SearchField value={query} onInput={setQuery} onSubmit={(v) => v.trim() && push({ name: 'globalSearch', query: v.trim() })} placeholder="Search all sources" testId="novel-browse-search" />
        </div>
      }
    >
      {showWelcome && v1 && (
        <v1.GetStartedCard
          onOpenExtensions={openExtensions}
          onDismiss={() => {
            dismissGetStarted();
            setDismissed(true);
          }}
        />
      )}
      {body}
      <div class="list-bottom-pad" />
      {v1 && <v1.LanguageSheet open={langOpen} onClose={() => setLangOpen(false)} />}
      <GenresSheet open={genresOpen} onClose={() => setGenresOpen(false)} />
    </Screen>
  );
}
