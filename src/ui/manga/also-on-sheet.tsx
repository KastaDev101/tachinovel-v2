/**
 * The series page's source switcher (in ui-manga-more.js: opened rarely): the same series on other sources, each with
 * its chapter count, Preferred ones first. Tap a row to open the series there; Read opens its reader where you'd
 * continue (or chapter 1). The listings come from the merged Browse screen the series was opened from (also-on.ts);
 * opened some other way, the sheet asks up to 10 of the enabled sources (Preferred first) for the title and keeps the
 * results that are surely the same series (series-match.ts). It ends with Search All Sources (every result for the
 * title, not only the sure matches): the series page's ⋯ has this one entry for both.
 */
import type { VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Spinner } from '@v1/ui/components/controls.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { formatCount } from '@v1/ui/lib/format.ts';
import { createFanout } from '../discover/fanout.ts';
import { findSameSeries, type SeriesView } from '../discover/series-match.ts';
import { pushV2 } from '../shell/routes.tsx';
import { otherListings, rememberSeries } from './also-on.ts';
import { SourceBadge } from './common.tsx';
import { mangaCall, mangaEnabledSources, mangaSources } from './data.ts';
import { isPreferred, mangaPreferred } from './preferred.ts';
import { resumeChapter } from './reader-logic.ts';
import type { MangaChapter, MangaListPage, MangaSummary } from './types.ts';

/** Sources asked when nothing is known yet. */
const LOOKUP_SOURCES = 10;

interface Found {
  m: MangaSummary;
  chapters?: MangaChapter[];
  failed?: boolean;
}

const idOf = (m: Pick<MangaSummary, 'sourceId' | 'key'>): string => `${m.sourceId}:${m.key}`;
const viewOf = (m: MangaSummary): SeriesView => ({ title: m.title, altTitles: m.altTitles, author: m.author });

export function MangaAlsoOnList(props: { series: MangaSummary; chapterCount?: number; onClose: () => void }): VNode {
  const { series } = props;
  const id = idOf(series);
  const [found, setFound] = useState<Found[] | null>(() => {
    const known = otherListings(id);
    return known.length ? known.map((m) => ({ m })) : null;
  });
  const [looking, setLooking] = useState(false);

  useEffect(() => {
    let live = true;
    const fan = createFanout(4, 1);
    const pre = mangaPreferred.peek();
    const counts = (list: Found[]): void => {
      for (const f of list)
        void fan
          .run(f.m.sourceId, () => mangaCall<MangaChapter[]>('manga.chapters', { sourceId: f.m.sourceId, key: f.m.key, title: f.m.title }))
          .then(
            (chapters) => live && setFound((cur) => cur?.map((x) => (idOf(x.m) === idOf(f.m) ? { ...x, chapters } : x)) ?? cur),
            () => live && setFound((cur) => cur?.map((x) => (idOf(x.m) === idOf(f.m) ? { ...x, failed: true } : x)) ?? cur),
          );
    };
    if (found) counts(found);
    else {
      setLooking(true);
      const sources = (mangaEnabledSources.peek() ?? [])
        .filter((s) => s.id !== series.sourceId)
        .sort((a, b) => Number(!isPreferred(a.id, pre)) - Number(!isPreferred(b.id, pre)))
        .slice(0, LOOKUP_SOURCES);
      void Promise.allSettled(
        sources.map((s) =>
          fan.run(s.id, async () => {
            const page = await mangaCall<MangaListPage>('manga.list', { sourceId: s.id, page: 1, query: series.title, filters: {} });
            const hit = findSameSeries(viewOf(series), page.items, viewOf);
            if (!hit || !live) return;
            const f: Found = { m: hit };
            setFound((cur) => [...(cur ?? []), f]);
            counts([f]);
          }),
        ),
      ).then(() => {
        if (!live) return;
        setLooking(false);
        setFound((cur) => {
          const list = cur ?? [];
          rememberSeries([series, ...list.map((f) => f.m)]);
          return list;
        });
      });
    }
    return () => {
      live = false;
      fan.stop();
    };
  }, [id]);

  const pre = mangaPreferred.value;
  const names = new Map((mangaSources.value ?? []).map((s) => [s.id, s] as const));
  const rows = [...(found ?? [])].sort((a, b) => Number(!isPreferred(a.m.sourceId, pre)) - Number(!isPreferred(b.m.sourceId, pre)));
  const all = [series, ...rows.map((f) => f.m)];

  const open = (m: MangaSummary): void => {
    rememberSeries(all);
    props.onClose();
    pushV2({ name: 'mangaSeries', sourceId: m.sourceId, key: m.key, preview: m });
  };
  const read = (f: Found): void => {
    const c = f.chapters ? resumeChapter(f.chapters).chapter : null;
    if (!c) return open(f.m);
    rememberSeries(all);
    props.onClose();
    pushV2({ name: 'mangaReader', sourceId: f.m.sourceId, key: f.m.key, chapterKey: c.key, title: f.m.title });
  };

  const row = (m: MangaSummary, sub: string, f?: Found): VNode => {
    const s = names.get(m.sourceId);
    return (
      <div class="row mg-src-row mg-also-row" key={idOf(m)} data-testid="manga-also-row" data-source={m.sourceId}>
        <button type="button" class="mg-src-main tap tap-dim" onClick={() => (f ? open(m) : props.onClose())}>
          <SourceBadge name={s?.name ?? m.sourceId} icon={s?.icon} size={32} />
          <span class="row-main">
            <span class="row-title">
              {s?.name ?? m.sourceId}
              {isPreferred(m.sourceId, pre) && <Icon name="star.fill" size={12} class="mg-pref-star is-on mg-also-star" />}
            </span>
            <span class="row-subtitle ellipsis">{sub}</span>
          </span>
        </button>
        {f && (
          <button type="button" class="mg-trial-btn tap tap-dim" onClick={() => read(f)} disabled={!f.chapters?.length} data-testid="manga-also-read">
            Read
          </button>
        )}
      </div>
    );
  };

  const countText = (f: Found): string => (f.chapters ? `${formatCount(f.chapters.length)} ${f.chapters.length === 1 ? 'chapter' : 'chapters'}` : f.failed ? 'Couldn’t load the chapters' : 'Counting chapters…');
  return (
    <div class="sheet-pad" data-testid="manga-also-on-list">
      {row(series, `Showing${props.chapterCount !== undefined ? ` · ${formatCount(props.chapterCount)} chapters` : ''}`)}
      {rows.map((f) => row(f.m, [countText(f), f.m.title !== series.title ? f.m.title : ''].filter(Boolean).join(' · '), f))}
      {looking && (
        <p class="form-note">
          <Spinner size={14} /> Looking on your other sources…
        </p>
      )}
      {!looking && rows.length === 0 && <p class="form-note">Not found on your other sources.</p>}
      <button
        type="button"
        class="row tap tap-row"
        onClick={() => {
          props.onClose();
          pushV2({ name: 'mangaSearch', query: series.title });
        }}
        data-testid="manga-also-search"
      >
        <Icon name="magnifyingglass" size={20} class="mrow-icon" />
        <span class="row-main">
          <span class="row-title">Search All Sources</span>
          <span class="row-subtitle ellipsis">Every result for “{series.title}”, not just the sure matches</span>
        </span>
        <Icon name="chevron.right" size={14} class="mrow-chevron" />
      </button>
    </div>
  );
}
