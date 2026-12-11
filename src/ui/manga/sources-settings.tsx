/**
 * Settings › Manhwa › Sources: the only place manga sources are managed (owner, 2026-12-10: Browse shows series, not
 * sources). Each installed source with its icon, language, version and an 18+ mark; a switch turns it on or off
 * (off = installed but left out of Browse, search and genres); tap to browse its own catalogue; Edit shows a
 * remove button on every row (with a confirm); Add Source takes an Aidoku package (.aix) by address or a file from Files.
 * A segmented control above the list shows All, General (not 18+) or ERO (18+ only) sources (owner, 2026-12-10), and
 * Candidates while any candidate source (trial) is installed: in review order, each with Keep and Drop (Drop turns it
 * off, so Browse and search skip it; the verdicts go to the core and its log).
 */
import type { VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { toUiError } from '@v1/ui/bridge/client.ts';
import { BarButton, Button, Row, Section, Segmented, Switch } from '@v1/ui/components/controls.tsx';
import { SkeletonRows } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import { pushV2 } from '../shell/routes.tsx';
import { languageLabel, NsfwMark, SourceBadge } from './common.tsx';
import { loadMangaSources, loadTrialVerdicts, mangaCall, mangaDisabled, mangaSources, mangaTrialVerdicts, setMangaSourceEnabled, setTrialVerdict, type TrialVerdict } from './data.ts';
import { sourcesInGroup, trialBadge, type SourceGroup } from './source-groups.ts';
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
      {!props.editing && (props.trial ? <TrialButtons s={s} /> : <Switch checked={on} onChange={(on2) => setMangaSourceEnabled(s.id, on2)} label={`Use ${s.name}`} />)}
    </div>
  );
}

export { sourcesInGroup, trialBadge, type SourceGroup } from './source-groups.ts';

const GROUP_EMPTY: Record<SourceGroup, string> = { all: 'No sources yet', general: 'No general sources', ero: 'No ERO sources', candidates: 'No candidates' };

export function MangaSourcesSection(): VNode {
  const all = mangaSources.value;
  const [editing, setEditing] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [group, setGroup] = useState<SourceGroup>('all');
  const hasTrials = (all ?? []).some((s) => s.trial === true);
  const shown: SourceGroup = group === 'candidates' && !hasTrials ? 'all' : group;
  const list = all ? sourcesInGroup(all, shown, mangaTrialVerdicts.value) : null;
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
        footer="Browse, search and genres mix every source that is on (18+ sources only with Show 18+ Titles on). A source that’s off stays installed. Tap a source to browse its own catalogue with filters; Edit removes one."
      >
        {all && all.length > 0 && (
          <div class="mg-src-groups" data-testid="manga-source-groups">
            <Segmented
              label="Which sources"
              options={[
                { value: 'all', label: 'All' },
                { value: 'general', label: 'General' },
                { value: 'ero', label: 'ERO' },
                ...(hasTrials ? [{ value: 'candidates' as const, label: 'Candidates' }] : []),
              ]}
              value={shown}
              onChange={setGroup}
            />
          </div>
        )}
        {shown === 'candidates' && <Row title={`${decided} of ${trials} reviewed`} subtitle="Keep or Drop each one. Dropped sources are turned off: Browse and search skip them." class="mg-trial-count" testId="manga-trial-count" />}
        <div data-testid="manga-extensions" data-group={shown}>
          {!list ? <SkeletonRows count={2} thumb /> : list.length === 0 ? <Row title={GROUP_EMPTY[shown]} {...(shown === 'all' ? { subtitle: 'Add an Aidoku package (.aix) or a JS adapter.' } : {})} /> : list.map((s) => <SourceRow key={s.id} s={s} editing={editing} trial={shown === 'candidates'} />)}
        </div>
        <Row title="Add Source…" tint onClick={() => setAddOpen(true)} testId="manga-add-source" />
      </Section>
      <AddSourceSheet open={addOpen} onClose={() => setAddOpen(false)} />
    </>
  );
}
