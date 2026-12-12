/**
 * Settings › Manhwa › Sources: the only place manga sources are managed (owner, 2026-12-10: Browse shows series, not
 * sources). Each installed source with its icon, language, version and an 18+ mark; a switch turns it on or off
 * (off = installed but left out of Browse, search and genres); tap to browse its own catalogue; Edit shows a
 * remove button on every row (with a confirm); Add Source takes an Aidoku package (.aix) by address or a file from Files.
 * A chip row above the list shows All, General (not 18+, no group), Romance, Manga or ERO (18+ only) sources (owner,
 * 2026-12-10; 'mixed' sources only under All; a group shows while a source is in it), and Candidates while any
 * candidate source (trial) is installed: in review order, each with Keep and Drop (Drop turns it
 * off, so Browse and search skip it; the verdicts go to the core and its log).
 * Migrate Series lists every source the library has series from (removed and Tachimanga "Source missing" ones too):
 * Migrate All moves them to other sources by title (src/ui/migrate, reviewed before anything moves).
 */
import type { VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { toUiError } from '@v1/ui/bridge/client.ts';
import { BarButton, Button, Row, Section, Switch } from '@v1/ui/components/controls.tsx';
import { SkeletonRows } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import { pushV2 } from '../shell/routes.tsx';
import { languageLabel, NsfwMark, SourceBadge } from './common.tsx';
import { loadMangaLibrary, loadMangaSources, loadTrialVerdicts, mangaCall, mangaDisabled, mangaLibrary, mangaSources, mangaTrialVerdicts, setMangaSourceEnabled, setTrialVerdict, type TrialVerdict } from './data.ts';
import { GroupChips } from './group-chips.tsx';
import { mangaTabOverrides } from './browse-tabs.ts';
import { isPreferred, mangaPreferred, setPreferred } from './preferred.ts';
import { migrateGroups, settingsGroups, sourcesInGroup, trialBadge, type SourceGroup } from './source-groups.ts';
import type { MangaSource } from './types.ts';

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
        <p class="form-note">An Aidoku source package (.aix), by its address or from Files. JS adapters come from Files too. Adding one that’s installed updates it.</p>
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

async function removeSource(s: MangaSource): Promise<void> {
  if (s.kind === 'demo') {
    errorToast('Demo sources can’t be removed; turn Demo Sources off instead');
    return;
  }
  const i = await actionSheet({ title: `Remove ${s.name}?`, message: 'Series from it stay in your library and history, but won’t open until it’s added again.', actions: [{ title: 'Remove Source', destructive: true }] });
  if (i !== 0) return;
  try {
    await mangaCall('manga.remove', { sourceId: s.id });
    setMangaSourceEnabled(s.id, true);
    await loadMangaSources();
    showToast(`Removed ${s.name}`);
  } catch (err) {
    errorToast(toUiError(err).message || 'Couldn’t remove the source');
  }
}

async function verdict(s: MangaSource, v: TrialVerdict | null): Promise<void> {
  try {
    await setTrialVerdict(s.id, v);
    showToast(v === 'keep' ? `Kept ${s.name}` : v === 'drop' ? `Dropped ${s.name}` : `${s.name}: undecided`);
  } catch (err) {
    errorToast(toUiError(err).message || 'Couldn’t save that');
  }
}

/** Keep / Drop on a candidate row; tapping the picked one again makes it undecided. */
function TrialButtons(props: { s: MangaSource }): VNode {
  const v = mangaTrialVerdicts.value[props.s.id];
  return (
    <span class="mg-trial-btns">
      <button type="button" class={`mg-trial-btn tap tap-dim${v === 'keep' ? ' is-keep' : ''}`} aria-pressed={v === 'keep'} onClick={() => void verdict(props.s, v === 'keep' ? null : 'keep')} data-testid={`manga-trial-keep-${props.s.id}`}>
        Keep
      </button>
      <button type="button" class={`mg-trial-btn tap tap-dim${v === 'drop' ? ' is-drop' : ''}`} aria-pressed={v === 'drop'} onClick={() => void verdict(props.s, v === 'drop' ? null : 'drop')} data-testid={`manga-trial-drop-${props.s.id}`}>
        Drop
      </button>
    </span>
  );
}

/** ★ Preferred: when a series is on several sources, this one is shown and ranked first (preferred.ts). */
function PreferredStar(props: { s: MangaSource }): VNode {
  const on = isPreferred(props.s.id, mangaPreferred.value);
  return (
    <button type="button" class={`mg-pref-star tap tap-dim${on ? ' is-on' : ''}`} aria-pressed={on} aria-label={on ? `${props.s.name} is preferred` : `Prefer ${props.s.name}`} onClick={() => setPreferred(props.s.id, !on)} data-testid={`manga-star-${props.s.id}`}>
      <Icon name="star.fill" size={19} />
    </button>
  );
}

function SourceRow(props: { s: MangaSource; editing: boolean; trial?: boolean }): VNode {
  const { s } = props;
  const on = !mangaDisabled.value.has(s.id);
  const v = mangaTrialVerdicts.value[s.id];
  return (
    <div class={`row mg-src-row${on ? '' : ' is-off'}`} data-testid={`manga-ext-${s.id}`}>
      {props.editing && s.kind !== 'demo' && (
        <button type="button" class="mg-src-del tap tap-dim" onClick={() => void removeSource(s)} aria-label={`Remove ${s.name}`} data-testid={`manga-ext-remove-${s.id}`}>
          <Icon name="minus.circle.fill" size={22} />
        </button>
      )}
      <button type="button" class="mg-src-main tap tap-dim" onClick={() => pushV2({ name: 'mangaSource', sourceId: s.id })} data-testid={`manga-ext-open-${s.id}`}>
        <SourceBadge name={s.name} icon={s.icon} size={32} />
        <span class="row-main">
          <span class="row-title">
            {s.name}
            {s.nsfw && <NsfwMark />}
          </span>
          <span class="row-subtitle">{[trialBadge(s, v, props.trial === true), languageLabel(s.lang), s.version ? `v${s.version}` : '', on ? '' : 'Off'].filter(Boolean).join(' · ')}</span>
        </span>
        {/* The row opens the source's catalogue (the switch beside it turns the source on/off). */}
        {props.editing || props.trial ? null : <Icon name="safari" size={18} class="mg-src-browse" />}
      </button>
      {!props.editing && !props.trial && <PreferredStar s={s} />}
      {!props.editing &&
        (props.trial ? (
          <TrialButtons s={s} />
        ) : (
          // A candidate already kept or dropped: the switch is that verdict (one truth: badge, count and switch agree).
          <Switch checked={on} onChange={(on2) => (s.trial && v ? void setTrialVerdict(s.id, on2 ? 'keep' : 'drop').catch(() => setMangaSourceEnabled(s.id, on2)) : setMangaSourceEnabled(s.id, on2))} label={`Use ${s.name}`} />
        ))}
    </div>
  );
}

export { sourcesInGroup, trialBadge, type SourceGroup } from './source-groups.ts';

const GROUP_EMPTY: Record<SourceGroup, string> = { all: 'No sources yet', general: 'No general sources', romance: 'No romance sources', manga: 'No manga sources', ero: 'No ERO sources', candidates: 'No candidates' };

export function MangaSourcesSection(): VNode {
  const all = mangaSources.value;
  const [editing, setEditing] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [group, setGroup] = useState<SourceGroup>('all');
  const hasTrials = (all ?? []).some((s) => s.trial === true);
  // The segments follow Settings › Manhwa › Browse Tabs: a source added to a tab shows under it too.
  const tabs = mangaTabOverrides.value;
  const groups = settingsGroups(all ?? [], tabs);
  const shown: SourceGroup = groups.includes(group) ? group : 'all';
  const list = all ? sourcesInGroup(all, shown, mangaTrialVerdicts.value, tabs) : null;
  useEffect(() => {
    if (hasTrials) void loadTrialVerdicts();
  }, [hasTrials]);
  const decided = Object.keys(mangaTrialVerdicts.value).filter((id) => (all ?? []).some((s) => s.id === id && s.trial)).length;
  const trials = (all ?? []).filter((s) => s.trial).length;
  const removable = (all ?? []).some((s) => s.kind !== 'demo');
  return (
    <>
      <Section
        header="Sources"
        headerAction={removable ? <BarButton text={editing ? 'Done' : 'Edit'} bold={editing} onClick={() => setEditing((v) => !v)} testId="manga-sources-edit" /> : undefined}
        footer="Browse, search and genres mix the sources that are on, one group at a time: General, Romance, Manga or ERO (18+ sources only with Show 18+ Titles on). A source that’s off stays installed. ★ marks a Preferred source: when a series is on several sources, its listing is the one shown, and it ranks first in search and recommendations. Tap a source to browse its own catalogue with filters; Edit removes one."
      >
        {all && all.length > 0 && (
          <div class="mg-src-groups" data-testid="manga-source-groups">
            <GroupChips groups={groups} value={shown} onChange={setGroup} label="Which sources" testId="manga-source-group-chips" />
          </div>
        )}
        {shown === 'candidates' && <Row title={`${decided} of ${trials} reviewed`} subtitle="Keep or Drop each one. Dropped sources are turned off: Browse and search skip them." class="mg-trial-count" testId="manga-trial-count" />}
        <div data-testid="manga-extensions" data-group={shown}>
          {!list ? <SkeletonRows count={2} thumb /> : list.length === 0 ? <Row title={GROUP_EMPTY[shown]} {...(shown === 'all' ? { subtitle: 'Add an Aidoku package (.aix) or a JS adapter.' } : {})} /> : list.map((s) => <SourceRow key={s.id} s={s} editing={editing} trial={shown === 'candidates'} />)}
        </div>
        <Row title="Add Source…" tint onClick={() => setAddOpen(true)} testId="manga-add-source" />
      </Section>
      <MigrateSection />
      <AddSourceSheet open={addOpen} onClose={() => setAddOpen(false)} />
    </>
  );
}

function MigrateSection(): VNode | null {
  const lib = mangaLibrary.value;
  useEffect(() => {
    if (!mangaLibrary.peek()) void loadMangaLibrary().catch(() => undefined);
  }, []);
  if (!lib || lib.entries.length === 0) return null;
  const groups = migrateGroups(lib.entries, new Map((mangaSources.value ?? []).map((x) => [x.id, x.name])));
  return (
    <Section header="Migrate Series" footer="Move every series from one source to others, matched by title. You check the matches first; read chapters, bookmarks, categories and history follow.">
      {groups.map((g) => (
        <Row key={g.id} title={g.name} subtitle={`${g.count} series${g.gone ? ' · source not installed' : ''}`} chevron onClick={() => pushV2({ name: 'mangaMigrateAll', sourceId: g.id })} testId={`manga-migrate-from-${g.id}`} />
      ))}
    </Section>
  );
}
