/**
 * Web Novels › Browse in the design of Manhwa, Anime and ERO (owner, 2026-12-12; design A, docs/design/directions):
 * large title, one search field (searches every source: v1's global search), then the discovery home built from the
 * shared pieces (src/ui/discover): a featured carousel, Continue Reading, Popular (See All: popular.tsx), a Popular in
 * <genre> row for each of the 3 genres you read most, Latest Updates, Top Rated (personal flavor, src/ui/recs), Genres (+ For You), and the Sources row whose
 * header opens the Sources list (sources.tsx). Hide Machine-Translated Sources (Settings › Web Novels, discovery.ts)
 * keeps machine-translation sources out of the rows; they stay in the Sources row and in search. Everything v1's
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
import { useRefreshWhenShown } from '@v1/ui/components/navigator.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { inLanguages, languageName } from '@v1/ui/screens/browse.tsx';
import { GenresSheet, itemLabel } from '@v1/ui/screens/genre.tsx';
import { openNovel, openReader, push } from '@v1/ui/state/nav.ts';
import { library, libraryKeys, progressVersion, reloadSources, settings, sources } from '@v1/ui/state/store.ts';
import { DiscoverHero, DiscoverRow, type HeroSlide } from '../discover/home.tsx';
import { GenreCards } from '../genre-cards/lazy.tsx';
import { Recs } from '../recs/lazy.tsx';
import { pushV2 } from '../shell/routes.tsx';
import { dismissGetStarted, getStartedDismissed, v1Browse } from './browse-v1.ts';
import { discoverySources, hidesMachineTranslated, TOP_GENRES } from './discovery.ts';
import { GENRE_CHIPS, heroArt, itemKey, loadNovelHome, LOADING, readNow, recentReads, type NovelHome } from './home-data.ts';
import { NovelSourcesRow, openExtensions, orderedSources } from './sources.tsx';
import { healHidden } from '../heal/state.ts';

/** Featured slides on top. */
const HERO = 5;
/** Continue Reading: the most recent reads. */
const RECENT = 12;

/** The Get Started card showed this session: it stays while you install the first suggestions (v1's rule). */
let welcomeShownThisSession = false;

export function NovelTile({ it, inLibrary, source }: { it: BrowseItem; inLibrary: boolean; source: string | undefined }): VNode {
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

/** Where a Popular in <genre> row will be while the genres you read most are worked out (no title yet, same size). */
function GenreRowPlaceholder(): VNode {
  return (
    <section class="dc-row" aria-busy="true" aria-label="Loading" data-testid="novel-row-genre-loading">
      <div class="dc-row-head">
        <h2 class="dc-row-title">
          <span class="tn-nv-skel-title skel" />
        </h2>
      </div>
      <div class="dc-hrow hscroll" data-noswipe>
        {Array.from({ length: 4 }, (_, i) => (
          <span class="dc-skel-tile" key={i} aria-hidden="true">
            <span class="dc-skel-cover skel" />
            <span class="dc-skel-line skel" />
          </span>
        ))}
      </div>
    </section>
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
  // The rows' sources: machine-translation ones out while Hide Machine-Translated Sources is on (the Sources row keeps them).
  const hideMtl = hidesMachineTranslated(settings.value);
  // Sources self-healing found broken (src/ui/heal) leave the rows until a quiet re-test finds them working again.
  const broken = healHidden.value.novels;
  const discover = useMemo(() => discoverySources(list, hideMtl).filter((s) => !broken.includes(s.id)), [list, hideMtl, broken]);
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
  const setKey = discover
    .map((s) => `${s.id}@${s.version}`)
    .sort()
    .join(',');
  useEffect(() => {
    let live = true;
    if (discover.length === 0) {
      setHome({ popular: [], latest: [], genreRows: [], genres: [], offline: false });
      return;
    }
    setHome(LOADING);
    void loadNovelHome(discover, (patch) => live && setHome((h) => ({ ...h, ...patch })), () => live, recentReads(library.peek())).catch(
      () => live && setHome((h) => ({ popular: h.popular ?? [], latest: h.latest ?? [], genreRows: h.genreRows ?? [], genres: h.genres ?? [], offline: h.offline })),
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
  const hasReads = entries.some((e) => e.lastReadAt !== undefined);
  const canForYou = list.some((s) => s.hasFilters) && hasReads;
  const firstRun = all.every((s) => s.builtIn);
  if (firstRun && !dismissed) welcomeShownThisSession = true;
  const showWelcome = !dismissed && (firstRun || welcomeShownThisSession);
  const otherLang = all.filter((s) => s.enabled && !inLanguages(s.lang, languages)).length;
  const loaded = home.popular !== null && home.latest !== null;
  const nothing = loaded && home.popular?.length === 0 && home.latest?.length === 0 && (reads?.length ?? 0) === 0;
  /** Every source in your languages is a machine-translation one, and they're hidden. */
  const allHidden = list.length > 0 && discover.length === 0;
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
        <DiscoverRow title="Popular" items={home.popular} testId="novel-row-popular" onMore={() => pushV2({ name: 'novelPopular' })} render={tile} />
        {home.genreRows
          ? home.genreRows.map((r) => (
              <DiscoverRow key={r.genre} title={`Popular in ${r.genre}`} items={r.items} testId="novel-row-genre" onMore={() => push({ name: 'genre', genre: r.genre })} render={tile} />
            ))
          : hasReads && discover.length > 0 && Array.from({ length: TOP_GENRES }, (_, i) => <GenreRowPlaceholder key={i} />)}
        <DiscoverRow title="Latest Updates" items={home.latest} testId="novel-row-latest" onMore={() => push({ name: 'latest' })} render={tile} />
        {__FLAVOR__ === 'personal' && <Recs view="NovelTopRow" props={{}} />}
        <GenreCards
          view="NovelBrowseRow"
          props={{ genres: home.genres && home.genres.slice(0, GENRE_CHIPS), onPick: (genre) => push({ name: 'genre', genre }), onMore: () => setGenresOpen(true), onForYou: canForYou ? () => push({ name: 'forYou' }) : undefined }}
        />
        {nothing && (
          <div class="dc-state">
            <EmptyState
              icon="books.vertical.fill"
              title="Nothing to Show Yet"
              message={
                allHidden
                  ? 'Your sources are all machine-translated, and Hide Machine-Translated Sources is on (Settings › Web Novels). Open a source below, or turn it off.'
                  : 'Your sources had nothing to list. Pull down to try again, or open a source below.'
              }
              testId="novel-browse-nothing"
            />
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
