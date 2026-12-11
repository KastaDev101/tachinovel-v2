/**
 * Source migration screens shared by Manhwa and Anime (compiled into ui-manga-more.js and ui-anime-more.js; each
 * section passes a MigrateAdapter: its search, counts, dry run and apply).
 *
 * MigrateSearch (one series): searches every other enabled source for its title (at most 3 at once, results stream
 * in) and lists every result in one list, best first: title similarity (src/ui/discover/series-match.ts, shared with Browse), then how close the
 * chapter/episode count is (asked for the strongest few). Picking one opens a sheet: how sure the match is (title,
 * author, length), what carries (a dry run: read marks, bookmarks, where reading resumes), "Delete downloads", Migrate.
 *
 * MigrateAll (every series of one source, Settings › Sources): pick where to look (every other source, or one), each
 * series is matched by title (strong matches only: it never guesses), review and untick, then they move one by one.
 */
import type { VNode } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { errorText, toUiError, type UiError } from '@v1/ui/bridge/client.ts';
import { Button, CheckRow, Row, SearchField, Section, Spinner, SwitchRow } from '@v1/ui/components/controls.tsx';
import { Cover } from '@v1/ui/components/cover.tsx';
import { EmptyState, ErrorState, SkeletonLine } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { formatCount, plural } from '@v1/ui/lib/format.ts';
import { matchConfidence, runLimited, similarLength, type MatchConfidence } from '@v1/ui/lib/migrate-match.ts';
// Title matching shared with the merged Browse screens (main title / alt titles / typos, sequel and generic-title guards).
import { bestMatch, rankMatches, STRONG_MATCH } from '../discover/series-match.ts';
import { replaceTop, stack, type Route } from '@v1/ui/state/nav.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import type { V2Route } from '../shell/route-types.ts';
import './migrate.css';

const IN_FLIGHT = 3;
/** Results whose count is asked for (each costs the source one chapter/episode list). */
const COUNTED = 6;

export interface MigrateCandidate {
  sourceId: string;
  key: string;
  title: string;
  cover?: string;
  author?: string;
}

export interface MigrateFrom extends MigrateCandidate {
  sourceName: string;
  /** Chapters / episodes it has (as last seen). */
  count?: number;
  /** Its source is not installed (removed, or a Tachimanga "Source missing" entry). */
  gone?: boolean;
  /** Saved on this phone (the sheet offers to delete them). */
  downloads?: number;
}

export interface MigrateTarget {
  id: string;
  name: string;
}

export interface MigrateAdapter {
  /** 'series' / 'show'; 'chapter' / 'episode'. */
  noun: string;
  unit: string;
  targets: readonly MigrateTarget[];
  search(sourceId: string, query: string): Promise<MigrateCandidate[]>;
  /** Chapters / episodes the candidate has (its list). */
  count?(c: MigrateCandidate): Promise<number | undefined>;
  /** What would carry, as short lines ("All 120 read chapters keep their read marks", "Resumes at Chapter 121"). */
  preview(from: MigrateFrom, to: MigrateCandidate): Promise<string[]>;
  apply(from: MigrateFrom, to: MigrateCandidate, opts: { deleteDownloads: boolean }): Promise<void>;
  /** The source shows a check a person has to pass: show it; true = passed. */
  verify?(sourceId: string): Promise<boolean>;
  inLibrary?(c: MigrateCandidate): boolean;
  image?(c: MigrateCandidate): string | undefined;
}

type Found = MigrateCandidate & { score: number; count?: number };
type SourceState = { status: 'pending' | 'loading' | 'ok' | 'error'; items: Found[]; error?: UiError };

/** Title similarity, nudged by how close the count is once it is known (a mirror lags a little; a reboot doesn't). */
export function candidateRank(score: number, fromCount: number | undefined, toCount: number | undefined): number {
  if (!fromCount || !toCount) return score;
  return score + (similarLength(fromCount, toCount) ? 0.08 : -0.08);
}

const CONFIDENCE: Record<MatchConfidence['level'], string> = { high: 'Looks like the same', medium: 'Check before migrating', low: 'Probably a different' };

function confidenceTitle(level: MatchConfidence['level'], noun: string): string {
  return level === 'medium' ? CONFIDENCE.medium : `${CONFIDENCE[level]} ${noun}`;
}

function Thumb(props: { src?: string | undefined; title: string }): VNode {
  return <Cover src={props.src} title={props.title} class="mig2-thumb" />;
}

// ---------- one series ----------

/** After a move: the new series' page in place of this screen (and of the old series' page right under it). */
export function openMigrated(from: { sourceId: string; key: string }, to: V2Route): void {
  const s = stack.value;
  const below = s[s.length - 2]?.route as unknown as V2Route | undefined;
  const stale = below && ((below.name === 'mangaSeries' && below.sourceId === from.sourceId && below.key === from.key) || (below.name === 'anime' && below.to.screen === 'series' && below.to.sourceId === from.sourceId && below.to.key === from.key));
  if (stale && s.length > 2) stack.value = s.slice(0, -1);
  replaceTop(to as unknown as Route);
}


export function MigrateSearch(props: { adapter: MigrateAdapter; from: MigrateFrom; onDone: (to: MigrateCandidate) => void }): VNode {
  const { adapter, from } = props;
  const [input, setInput] = useState(from.title);
  const [query, setQuery] = useState(from.title);
  const [results, setResults] = useState<Map<string, SourceState>>(new Map());
  const [counts, setCounts] = useState<Map<string, number | null>>(new Map());
  const [target, setTarget] = useState<Found | null>(null);
  const generation = useRef(0);
  const targets = adapter.targets;

  const put = (g: number, id: string, r: SourceState): void => {
    if (g === generation.current) setResults((m) => new Map(m).set(id, r));
  };
  async function searchOne(g: number, id: string, q: string): Promise<void> {
    put(g, id, { status: 'loading', items: [] });
    try {
      const items = await adapter.search(id, q);
      put(g, id, { status: 'ok', items: rankMatches(from.title, items.map((c) => ({ ...c, name: c.title }))) });
    } catch (err) {
      put(g, id, { status: 'error', items: [], error: toUiError(err) });
    }
  }
  async function run(q: string): Promise<void> {
    const g = ++generation.current;
    if (!q) {
      setResults(new Map());
      return;
    }
    setResults(new Map(targets.map((t) => [t.id, { status: 'pending', items: [] }])));
    await runLimited(
      targets.map((t) => t.id),
      IN_FLIGHT,
      (id) => searchOne(g, id, q),
      () => g === generation.current,
    );
  }
  useLayoutEffect(() => {
    void run(query);
    return () => {
      generation.current++;
    };
  }, [query]);

  const all = [...results.values()];
  const found = useMemo(() => all.flatMap((r) => r.items), [results]);
  const idOf = (c: MigrateCandidate): string => `${c.sourceId}\u0001${c.key}`;
  // The count of the strongest few (a list per candidate): asked once each, two at a time.
  useEffect(() => {
    if (!adapter.count) return;
    const want = [...found]
      .sort((a, b) => b.score - a.score)
      .filter((c) => c.score >= 0.5 && !counts.has(idOf(c)))
      .slice(0, COUNTED);
    if (!want.length) return;
    setCounts((m) => new Map([...m, ...want.map((c) => [idOf(c), null] as const)]));
    let live = true;
    void runLimited(want, 2, async (c) => {
      const n = await adapter.count?.(c).catch(() => undefined);
      if (live && n !== undefined) setCounts((m) => new Map(m).set(idOf(c), n));
    });
    return () => {
      live = false;
    };
  }, [found]);
  const ranked = useMemo(
    () =>
      found
        .map((c) => {
          const n = counts.get(idOf(c));
          return { ...c, ...(typeof n === 'number' ? { count: n } : {}) };
        })
        .sort((a, b) => candidateRank(b.score, from.count, b.count) - candidateRank(a.score, from.count, a.count)),
    [found, counts],
  );
  const done = all.filter((r) => r.status === 'ok' || r.status === 'error').length;
  const failed = targets.filter((t) => results.get(t.id)?.status === 'error');
  const offline = all.length > 0 && all.every((r) => r.status === 'error' && r.error?.offline) ? (all[0]?.error ?? null) : null;
  const searching = done < results.size;
  const name = (id: string): string => targets.find((t) => t.id === id)?.name ?? id;

  let body: VNode;
  if (targets.length === 0) body = <EmptyState icon="puzzlepiece.extension" title="No Other Sources" message={`Turn on or add another source to move this ${adapter.noun} to it.`} testId="migrate-no-targets" />;
  else if (offline) body = <ErrorState error={offline} onRetry={() => void run(query)} />;
  else if (!query) body = <EmptyState icon="magnifyingglass" title="Search Other Sources" message={`Type the ${adapter.noun}’s title to look for it.`} />;
  else
    body = (
      <>
        {ranked.length > 0 && (
          <Section header={searching ? 'Best matches so far' : 'Best matches first'}>
            {ranked.map((c) => (
              <Row
                key={idOf(c)}
                leading={<Thumb src={adapter.image?.(c) ?? c.cover} title={c.title} />}
                title={<span class="clamp-2">{c.title}</span>}
                subtitle={[name(c.sourceId), c.count !== undefined ? plural(c.count, adapter.unit) : '', c.author ?? ''].filter(Boolean).join(' · ')}
                trailing={c.score >= STRONG_MATCH ? <span class="badge mig2-badge">Match</span> : adapter.inLibrary?.(c) ? <span class="badge badge-library">In library</span> : undefined}
                chevron
                onClick={() => setTarget(c)}
                testId="migrate-candidate"
                class="mig2-row"
              />
            ))}
          </Section>
        )}
        {searching && (
          <div class="mig2-searching" aria-busy="true" data-testid="migrate-searching">
            <Spinner size={18} />
            <span>Searching {plural(results.size - done, 'source')}…</span>
          </div>
        )}
        {!searching && ranked.length === 0 && failed.length === 0 && <EmptyState icon="magnifyingglass" title="No Results" message={`No other source has anything called “${query}”. Try a shorter or different title.`} testId="migrate-no-results" />}
        {failed.length > 0 && (
          <Section header="Couldn’t search">
            {failed.map((t) => {
              const e = results.get(t.id)?.error;
              const check = e?.code === 'CLOUDFLARE' && adapter.verify !== undefined;
              return (
                <Row
                  key={t.id}
                  title={t.name}
                  subtitle={e ? errorText(e) : ''}
                  trailing={
                    <Button
                      variant="tinted"
                      size="small"
                      onClick={() =>
                        void (async () => {
                          if (check && !(await adapter.verify?.(t.id).catch(() => false))) return;
                          await searchOne(generation.current, t.id, query);
                        })()
                      }
                    >
                      {check ? 'Verify' : 'Retry'}
                    </Button>
                  }
                  testId="migrate-source-error"
                />
              );
            })}
          </Section>
        )}
      </>
    );

  return (
    <Screen
      title="Migrate"
      back
      testId="screen-migrate"
      accessory={<SearchField value={input} onInput={setInput} onSubmit={(v) => setQuery(v.trim())} placeholder="Search other sources" testId="migrate-search-field" />}
    >
      <div class="mig2-from" data-testid="migrate-from">
        <Thumb src={from.cover} title={from.title} />
        <span class="mig2-from-text">
          <span class="mig2-label">Migrating from</span>
          <span class="mig2-title clamp-2">{from.title}</span>
          <span class="mig2-meta">{[from.gone ? `${from.sourceName} (removed)` : from.sourceName, from.count ? plural(from.count, adapter.unit) : ''].filter(Boolean).join(' · ')}</span>
        </span>
      </div>
      <div class="grouped">{body}</div>
      <div class="list-bottom-pad" />
      <Sheet open={target !== null} onClose={() => setTarget(null)} title="Migrate" detents={['fit']} testId="migrate-sheet">
        {target && (
          <MigrateSheetBody
            adapter={adapter}
            from={from}
            to={target}
            toName={name(target.sourceId)}
            onDone={() => {
              const to = target;
              setTarget(null);
              props.onDone(to);
            }}
          />
        )}
      </Sheet>
    </Screen>
  );
}

function MigrateSheetBody(props: { adapter: MigrateAdapter; from: MigrateFrom; to: Found; toName: string; onDone: () => void }): VNode {
  const { adapter, from, to } = props;
  const [lines, setLines] = useState<string[] | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [delDl, setDelDl] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = (): void => {
    setError(null);
    setLines(null);
    adapter.preview(from, to).then(setLines, (err: unknown) => setError(toUiError(err)));
  };
  useEffect(load, [to.sourceId, to.key]);
  const c = matchConfidence({ titleScore: to.score, ...(from.author ? { fromAuthor: from.author } : {}), ...(to.author ? { toAuthor: to.author } : {}), ...(from.count ? { fromChapters: from.count } : {}), ...(to.count ? { toChapters: to.count } : {}) });
  const apply = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await adapter.apply(from, to, { deleteDownloads: delDl });
      props.onDone();
    } catch (err) {
      errorToast(`Couldn’t migrate: ${errorText(toUiError(err))}`);
      setBusy(false);
    }
  };
  return (
    <div class="mig2-sheet">
      <div class="mig2-pair">
        <Thumb src={from.cover} title={from.title} />
        <Icon name="arrow.right" size={18} class="mig2-arrow" />
        <Thumb src={adapter.image?.(to) ?? to.cover} title={to.title} />
        <span class="mig2-pair-text">
          <span class="mig2-title clamp-2">{to.title}</span>
          <span class="mig2-meta">{[props.toName, to.count !== undefined ? plural(to.count, adapter.unit) : ''].filter(Boolean).join(' · ')}</span>
        </span>
      </div>
      <div class={`mig2-confidence is-${c.level}`} data-testid="migrate-confidence" data-level={c.level}>
        <p class="mig2-confidence-title">
          <Icon name={c.level === 'high' ? 'checkmark.circle.fill' : 'exclamationmark.triangle'} size={17} />
          {confidenceTitle(c.level, adapter.noun)}
        </p>
        <ul class="mig2-signals">
          {c.signals.map((s) => (
            <li key={s.text} class={s.ok ? 'is-ok' : 'is-off'}>
              <Icon name={s.ok ? 'checkmark' : 'xmark'} size={12} />
              <span>{s.text.replace(/ chapters\)$/, ` ${adapter.unit}s)`)}</span>
            </li>
          ))}
        </ul>
      </div>
      <div class="mig2-preview" data-testid="migrate-preview" aria-live="polite">
        {error ? (
          <ErrorState error={error} onRetry={load} compact />
        ) : lines ? (
          <ul class="mig2-lines">
            {lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        ) : (
          <>
            <SkeletonLine width="80%" height={14} />
            <SkeletonLine width="55%" height={14} />
          </>
        )}
      </div>
      {from.downloads ? (
        <Section footer={`${plural(from.downloads, `saved ${adapter.unit}`)} of the old ${adapter.noun}. They are on this phone only.`}>
          <SwitchRow title="Delete Old Downloads" checked={delDl} onChange={setDelDl} testId="migrate-delete-downloads" />
        </Section>
      ) : null}
      <div class="mig2-actions">
        <Button variant="filled" size="large" onClick={() => void apply()} disabled={busy || (!lines && !error)} class="mig2-go">
          {busy ? <Spinner size={18} /> : 'Migrate'}
        </Button>
      </div>
    </div>
  );
}

// ---------- every series of one source ----------

interface BatchRow {
  from: MigrateFrom;
  status: 'waiting' | 'searching' | 'found' | 'none' | 'error' | 'moving' | 'moved' | 'failed';
  match?: Found;
  error?: string;
}

/** `source`: every series of one source (Settings › Sources); without it, the library's selection (any sources). */
export function MigrateAll(props: { adapter: MigrateAdapter; source?: MigrateTarget; entries: readonly MigrateFrom[]; onFinished: () => void }): VNode {
  const { adapter } = props;
  const [where, setWhere] = useState<MigrateTarget | 'all' | null>(null);
  const [rows, setRows] = useState<BatchRow[]>(() => props.entries.map((from) => ({ from, status: 'waiting' })));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [delDl, setDelDl] = useState(false);
  const [phase, setPhase] = useState<'pick' | 'matching' | 'review' | 'moving' | 'done'>('pick');
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  const keyOf = (f: MigrateCandidate): string => `${f.sourceId}\u0001${f.key}`;
  const patch = (k: string, p: Partial<BatchRow>): void => setRows((list) => list.map((r) => (keyOf(r.from) === k ? { ...r, ...p } : r)));

  async function matchOne(from: MigrateFrom, ids: readonly string[]): Promise<void> {
    const k = keyOf(from);
    patch(k, { status: 'searching' });
    let best: Found | null = null;
    let errors = 0;
    for (const id of ids.filter((x) => x !== from.sourceId)) {
      try {
        const items = await adapter.search(id, from.title);
        const top = bestMatch(from.title, items.map((c) => ({ ...c, name: c.title })));
        if (top && (!best || top.score > best.score)) best = top;
        if (best?.score === 1) break;
      } catch {
        errors++;
      }
    }
    if (!alive.current) return;
    if (best) {
      patch(k, { status: 'found', match: best });
      setPicked((s) => new Set(s).add(k));
    } else patch(k, errors > 0 && errors === ids.filter((x) => x !== from.sourceId).length ? { status: 'error', error: 'Couldn’t search' } : { status: 'none' });
  }

  async function start(w: MigrateTarget | 'all'): Promise<void> {
    setWhere(w);
    setPhase('matching');
    const ids = w === 'all' ? adapter.targets.map((t) => t.id) : [w.id];
    await runLimited(props.entries, 2, (from) => matchOne(from, ids), () => alive.current);
    if (alive.current) setPhase('review');
  }

  async function move(): Promise<void> {
    setPhase('moving');
    const todo = rows.filter((r) => r.status === 'found' && r.match && picked.has(keyOf(r.from)));
    let moved = 0;
    for (const r of todo) {
      if (!alive.current) return;
      const k = keyOf(r.from);
      patch(k, { status: 'moving' });
      try {
        await adapter.apply(r.from, r.match as Found, { deleteDownloads: delDl });
        patch(k, { status: 'moved' });
        moved++;
      } catch (err) {
        patch(k, { status: 'failed', error: errorText(toUiError(err)) });
      }
    }
    setPhase('done');
    showToast(moved === todo.length ? `Migrated ${plural(moved, adapter.noun === 'series' ? 'series' : adapter.noun)}` : `Migrated ${moved} of ${todo.length}`);
    props.onFinished();
  }

  const name = (id: string): string => adapter.targets.find((t) => t.id === id)?.name ?? id;
  const found = rows.filter((r) => r.status === 'found');
  const chosen = found.filter((r) => picked.has(keyOf(r.from))).length;
  const checked = rows.length - rows.filter((r) => r.status === 'waiting' || r.status === 'searching').length;
  const anyDownloads = rows.some((r) => (r.from.downloads ?? 0) > 0);
  const nouns = (n: number): string => (adapter.noun === 'series' ? `${formatCount(n)} series` : plural(n, adapter.noun));

  let body: VNode;
  if (props.entries.length === 0) body = <EmptyState icon="tray" title="Nothing to Migrate" message={props.source ? `No ${adapter.noun === 'series' ? 'series' : `${adapter.noun}s`} in your library come from ${props.source.name}.` : 'Nothing is selected.'} testId="migrate-all-empty" />;
  else if (adapter.targets.length === 0) body = <EmptyState icon="puzzlepiece.extension" title="No Other Sources" message="Turn on or add another source to migrate to it." testId="migrate-no-targets" />;
  else if (phase === 'pick')
    body = (
      <Section header="Look for them in" footer={`Each one is matched by its title. Nothing moves until you have checked the matches.`}>
        <Row title="Every Other Source" subtitle={plural(adapter.targets.length, 'source')} chevron onClick={() => void start('all')} testId="migrate-all-any" />
        {adapter.targets.map((t) => (
          <Row key={t.id} title={t.name} chevron onClick={() => void start(t)} testId="migrate-all-target" />
        ))}
      </Section>
    );
  else
    body = (
      <>
        <p class="mig2-status tabular" aria-live="polite" data-testid="migrate-all-status">
          {phase === 'matching'
            ? `Finding matches · ${checked} of ${rows.length}`
            : phase === 'moving'
              ? `Migrating · ${rows.filter((r) => r.status === 'moved' || r.status === 'failed').length} of ${chosen}`
              : `${found.length} of ${rows.length} found${where && where !== 'all' ? ` on ${where.name}` : ''}`}
        </p>
        <Section header={nouns(rows.length)}>
          {rows.map((r) => {
            const k = keyOf(r.from);
            const sub =
              r.status === 'found' || r.status === 'moving' || r.status === 'moved'
                ? `→ ${r.match?.title ?? ''} · ${name(r.match?.sourceId ?? '')}`
                : r.status === 'none'
                  ? 'No strong match: migrate it from its own page'
                  : r.status === 'error' || r.status === 'failed'
                    ? (r.error ?? 'Failed')
                    : r.status === 'searching'
                      ? 'Searching…'
                      : 'Waiting';
            const mark = r.status === 'moved' ? 'checkmark.circle.fill' : r.status === 'failed' ? 'exclamationmark.triangle' : null;
            return phase === 'review' && r.status === 'found' ? (
              <CheckRow
                key={k}
                variant="checkbox"
                title={
                  <span class="mig2-batch-title">
                    <span class="ellipsis">{r.from.title}</span>
                    <span class="mig2-meta ellipsis">{sub}</span>
                  </span>
                }
                checked={picked.has(k)}
                onClick={() =>
                  setPicked((s) => {
                    const n = new Set(s);
                    if (n.has(k)) n.delete(k);
                    else n.add(k);
                    return n;
                  })
                }
                testId="migrate-all-row"
              />
            ) : (
              <Row
                key={k}
                title={<span class="ellipsis">{r.from.title}</span>}
                subtitle={sub}
                trailing={r.status === 'searching' || r.status === 'moving' ? <Spinner size={16} /> : mark ? <Icon name={mark} size={18} class={`mig2-mark is-${r.status}`} /> : undefined}
                testId="migrate-all-row"
              />
            );
          })}
        </Section>
        {phase === 'review' && anyDownloads && (
          <Section footer="Saved chapters of the old entries are on this phone only.">
            <SwitchRow title="Delete Old Downloads" checked={delDl} onChange={setDelDl} testId="migrate-delete-downloads" />
          </Section>
        )}
        {phase === 'review' && (
          <div class="mig2-actions">
            <Button variant="filled" size="large" disabled={chosen === 0} onClick={() => void move()} class="mig2-go">
              {chosen ? `Migrate ${nouns(chosen)}` : 'Nothing Picked'}
            </Button>
          </div>
        )}
      </>
    );

  return (
    <Screen title={props.source ? `Migrate from ${props.source.name}` : `Migrate ${nouns(props.entries.length)}`} back testId="screen-migrate-all">
      <div class="grouped">{body}</div>
      <div class="list-bottom-pad" />
    </Screen>
  );
}
