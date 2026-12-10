/**
 * Manhwa › Browse: Sources | Extensions. Sources lists every manga source (pinned first) with its icon, name,
 * language, an 18+ mark and a pin; a search field searches all of them (global search). Extensions lists the
 * installed sources by kind, with their versions, adds a source (an Aidoku .aix by address or from Files) and removes one.
 */
import { signal } from '@preact/signals';
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { toUiError } from '@v1/ui/bridge/client.ts';
import { Button, Row, SearchField, Section, Segmented } from '@v1/ui/components/controls.tsx';
import { EmptyState, ErrorState, SkeletonRows } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { relativeTime } from '@v1/ui/lib/format.ts';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import { pushV2 } from '../shell/routes.tsx';
import { DemoNote, languageLabel, NsfwMark, SourceBadge, useMangaReselect } from './common.tsx';
import { loadMangaSources, mangaCall, mangaSources } from './data.ts';
import type { MangaSource } from './types.ts';

const PINS_KEY = 'tachinovel.v2.manga.pins';
const USED_KEY = 'tachinovel.v2.manga.used';

function readMap<T>(key: string): Record<string, T> {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, T>) ?? {};
  } catch {
    return {};
  }
}

const pins = signal<Record<string, boolean>>(readMap<boolean>(PINS_KEY));
const used = signal<Record<string, number>>(readMap<number>(USED_KEY));

function write(key: string, v: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // kept for this run
  }
}

/** A source was opened (Browse shows "Used today" and lists it higher). */
export function noteSourceUsed(id: string): void {
  used.value = { ...used.peek(), [id]: Date.now() };
  write(USED_KEY, used.peek());
}

export function orderSources(list: readonly MangaSource[], pinned: Record<string, boolean>, last: Record<string, number>): MangaSource[] {
  return [...list].sort((a, b) => Number(!!pinned[b.id]) - Number(!!pinned[a.id]) || (last[b.id] ?? 0) - (last[a.id] ?? 0) || a.name.localeCompare(b.name));
}

export function MangaBrowseScreen(): VNode {
  const [tab, setTab] = useState<'sources' | 'extensions'>('sources');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<ReturnType<typeof toUiError> | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  useMangaReselect('browse', scroller);
  const list = mangaSources.value;
  const load = async (): Promise<void> => {
    try {
      await loadMangaSources();
      setError(null);
    } catch (err) {
      setError(toUiError(err));
    }
  };
  useEffect(() => {
    if (!mangaSources.peek()) void load();
  }, []);

  const now = Date.now();
  const multiLang = new Set((list ?? []).map((s) => s.lang)).size > 1;
  const togglePin = (s: MangaSource): void => {
    const next = { ...pins.peek() };
    if (next[s.id]) delete next[s.id];
    else next[s.id] = true;
    pins.value = next;
    write(PINS_KEY, next);
  };

  const row = (s: MangaSource): VNode => {
    const last = used.value[s.id];
    const pinned = !!pins.value[s.id];
    return (
      <div class="src-row" key={s.id} data-source={s.id}>
        <button type="button" class="src-main tap tap-row" onClick={() => pushV2({ name: 'mangaSource', sourceId: s.id })} data-testid={`manga-source-${s.id}`}>
          <span class="src-icon-wrap">
            <SourceBadge name={s.name} icon={s.icon} />
          </span>
          <span class="src-text">
            <span class="src-name ellipsis">
              {s.name}
              {s.nsfw && <NsfwMark />}
            </span>
            <span class="src-sub ellipsis">
              {multiLang && <span class="src-lang">{languageLabel(s.lang)}</span>}
              {multiLang && last !== undefined && ' · '}
              {last !== undefined && <span class="src-used">Used {relativeTime(last, now).toLowerCase()}</span>}
            </span>
          </span>
        </button>
        <button type="button" class={`src-action tap tap-dim${pinned ? ' is-on' : ''}`} aria-label={pinned ? `Unpin ${s.name}` : `Pin ${s.name}`} aria-pressed={pinned} onClick={() => togglePin(s)} data-testid={`manga-pin-${s.id}`}>
          <Icon name={pinned ? 'pin.fill' : 'pin'} size={21} />
        </button>
      </div>
    );
  };

  let body: VNode;
  if (!list && error) body = <ErrorState error={error} onRetry={() => void load()} />;
  else if (!list) body = <SkeletonRows count={4} thumb />;
  else if (tab === 'sources') {
    const ordered = orderSources(list, pins.value, used.value);
    const pinnedList = ordered.filter((s) => pins.value[s.id]);
    const rest = ordered.filter((s) => !pins.value[s.id]);
    body =
      list.length === 0 ? (
        <EmptyState icon="safari" title="No Sources Yet" message="Add an Aidoku source (.aix) in Extensions, or turn on Demo Sources in Settings › Manhwa to try the reader." action={{ label: 'Extensions', onClick: () => setTab('extensions') }} testId="manga-no-sources" />
      ) : (
        <div class="mg-sources" data-testid="manga-source-list">
          {pinnedList.length > 0 && (
            <>
              <h3 class="list-header">Pinned</h3>
              <div class="src-list">{pinnedList.map(row)}</div>
            </>
          )}
          <h3 class="list-header">{pinnedList.length ? 'All Sources' : 'Sources'}</h3>
          <div class="src-list">{rest.map(row)}</div>
        </div>
      );
  } else body = <Extensions list={list} />;

  return (
    <Screen
      title="Browse"
      large
      scrollRef={scroller}
      onRefresh={load}
      testId="screen-manga-browse"
      accessory={
        <div class="mg-browse-acc">
          <Segmented
            options={[
              { value: 'sources', label: 'Sources' },
              { value: 'extensions', label: 'Extensions' },
            ]}
            value={tab}
            onChange={setTab}
            label="Browse"
          />
          {tab === 'sources' && <SearchField value={query} onInput={setQuery} onSubmit={(q) => q.trim() && pushV2({ name: 'mangaSearch', query: q.trim() })} placeholder="Search all sources" testId="manga-global-search-field" />}
        </div>
      }
    >
      <DemoNote />
      {body}
    </Screen>
  );
}

/** Add a source: an Aidoku package (.aix) by its address, or a file (an .aix or a JS adapter) from Files. */
function AddSourceSheet(props: { open: boolean; onClose: () => void }): VNode {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function add(fromFiles: boolean): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const added = await mangaCall<{ name: string } | null>('manga.add', fromFiles ? {} : { url: url.trim() });
      if (added) {
        await loadMangaSources();
        showToast(`Added ${added.name}`);
        setUrl('');
        props.onClose();
      }
    } catch (err) {
      setError(toUiError(err).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet open={props.open} onClose={props.onClose} title="Add Source" detents={['fit']} testId="manga-add-sheet">
      <div class="sheet-pad add-source">
        <input class="text-input" type="url" inputMode="url" autoComplete="off" placeholder="https://…/source.aix" value={url} onInput={(e) => setUrl(e.currentTarget.value)} data-testid="manga-add-url" />
        {error && (
          <p class="form-error" data-testid="manga-add-error">
            {error}
          </p>
        )}
        <p class="form-note">An Aidoku source package (.aix), by its address or from Files. JS adapters come from Files too.</p>
        <Button variant="filled" size="large" onClick={() => void add(false)} disabled={!/^https:\/\/\S+$/i.test(url.trim()) || busy}>
          {busy ? 'Adding…' : 'Add'}
        </Button>
        <Button variant="tinted" size="large" onClick={() => void add(true)} disabled={busy}>
          Choose File…
        </Button>
      </div>
    </Sheet>
  );
}

function Extensions({ list }: { list: readonly MangaSource[] }): VNode {
  const [addOpen, setAddOpen] = useState(false);
  const repos = new Map<string, MangaSource[]>();
  for (const s of list) {
    const r = s.repo ?? 'Installed';
    repos.set(r, [...(repos.get(r) ?? []), s]);
  }
  async function manage(s: MangaSource): Promise<void> {
    if (s.kind === 'demo') return;
    const i = await actionSheet({ title: s.name, message: `${languageLabel(s.lang)}${s.version ? ` · v${s.version}` : ''}`, actions: [{ title: 'Remove Source', destructive: true }] });
    if (i !== 0) return;
    try {
      await mangaCall('manga.remove', { sourceId: s.id });
      await loadMangaSources();
      showToast(`Removed ${s.name}`);
    } catch (err) {
      errorToast(toUiError(err).message || 'Couldn’t remove the source');
    }
  }
  return (
    <div class="grouped" data-testid="manga-extensions">
      {[...repos].map(([repo, items]) => (
        <Section header={repo} key={repo}>
          {items.map((s) => (
            <Row
              key={s.id}
              title={
                <>
                  {s.name}
                  {s.nsfw && <NsfwMark />}
                </>
              }
              subtitle={`${languageLabel(s.lang)}${s.version ? ` · v${s.version}` : ''}`}
              leading={<SourceBadge name={s.name} icon={s.icon} size={32} />}
              {...(s.kind === 'demo' ? {} : { onClick: () => void manage(s) })}
              testId={`manga-ext-${s.id}`}
            />
          ))}
        </Section>
      ))}
      <Section footer="Sources come as Aidoku packages (.aix) or the app’s own adapters. Tap a source to remove it.">
        <Row title="Add Source…" tint onClick={() => setAddOpen(true)} testId="manga-add-source" />
      </Section>
      <AddSourceSheet open={addOpen} onClose={() => setAddOpen(false)} />
    </div>
  );
}
