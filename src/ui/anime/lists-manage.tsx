/**
 * Anime › Lists: make, rename, reorder (drag ≡ or Move Up/Down) and delete the Library's lists, like Manhwa's
 * Categories page, plus each list's Check for New Episodes and Auto-Download switches. Saves the whole list with
 * `anime.library.setLists`; deleting a list with shows asks where they go (never out of the library). Also the
 * series page's list picker (Add to Library / Change List: one check, New List… inline), which lives here so it loads
 * with this screen's script (ui-anime-more.js).
 */
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { BarButton, Button, Row, Section, SwitchRow } from '@v1/ui/components/controls.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { ReorderList } from '@v1/ui/components/reorder-list.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { actionSheet, confirmAlert } from '@v1/ui/state/actions.ts';
import { showToast } from '@v1/ui/state/toast.ts';
import type { AnimeListInfo } from '../../core/anime/contract.ts';
import { MAX_ANIME_LISTS } from '../../core/anime/lists.ts';
import { DemoNote } from './common.tsx';
import { animeLibrary, animeLists, currentAnimeLists, loadAnimeLibrary, saveAnimeLists } from './data.ts';

/** A clash with another list's name (case-insensitive), apart from `except`. */
const nameTaken = (list: readonly AnimeListInfo[], n: string, except?: string): boolean => list.some((c) => c.name.toLowerCase() === n.toLowerCase() && c.id !== except);
/** A new list's id (the core keeps it when it is free). */
const newId = (): string => `l${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
const flagsLine = (l: AnimeListInfo): string => [l.updates ? 'New episodes' : 'No update checks', ...(l.updates && l.autoDownload ? ['Auto-download'] : [])].join(' · ');

/**
 * The series page's list picker (inside its Add to Library / Change List sheet): one check per list in the library's
 * order, then New List… (typed inline; saved at once, so its library tab appears, and checked).
 */
export function AnimeListPick(props: { selected: string; onChange: (id: string) => void }): VNode {
  const lists = animeLists.value ?? currentAnimeLists();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (adding) input.current?.focus();
  }, [adding]);

  async function addNew(): Promise<void> {
    const n = name.trim().slice(0, 40);
    setName('');
    setAdding(false);
    if (!n) return;
    const now = animeLists.peek() ?? [...currentAnimeLists()];
    const dup = now.find((c) => c.name.toLowerCase() === n.toLowerCase());
    if (dup) return props.onChange(dup.id);
    if (now.length >= MAX_ANIME_LISTS) {
      showToast(`At most ${MAX_ANIME_LISTS} lists`);
      return;
    }
    const id = newId();
    if (!(await saveAnimeLists([...now, { id, name: n, updates: true, autoDownload: false }]))) return;
    const made = animeLists.peek()?.find((c) => c.id === id) ?? animeLists.peek()?.find((c) => c.name.toLowerCase() === n.toLowerCase());
    if (made) props.onChange(made.id);
  }

  return (
    <div class="filters cat-picker" data-testid="anime-list-pick">
      <Section>
        {lists.map((c) => {
          const on = props.selected === c.id;
          return (
            <button type="button" class="row tap tap-row" key={c.id} role="menuitemradio" aria-checked={on} onClick={() => props.onChange(c.id)} data-testid="anime-list-option" data-id={c.id}>
              <span class={`xcheck ${on ? 'is-include' : 'is-none'}`}>{on && <Icon name="checkmark" size={15} />}</span>
              <span class="row-main">
                <span class="row-title">{c.name}</span>
              </span>
            </button>
          );
        })}
        {adding ? (
          <form
            class="row cat-new-form"
            onSubmit={(e) => {
              e.preventDefault();
              void addNew();
            }}
          >
            <Icon name="plus" size={18} class="cat-new-icon" />
            <input ref={input} class="filter-text" type="text" placeholder="List name" value={name} maxLength={40} enterKeyHint="done" onInput={(e) => setName(e.currentTarget.value)} onBlur={() => void addNew()} data-testid="anime-list-new-name" />
          </form>
        ) : (
          <button type="button" class="row tap tap-row cat-new" onClick={() => setAdding(true)} data-testid="anime-list-new">
            <Icon name="plus" size={18} class="cat-new-icon" />
            <span class="row-main">
              <span class="row-title">New List…</span>
            </span>
          </button>
        )}
      </Section>
    </div>
  );
}

export function AnimeListsScreen(): VNode {
  const list = animeLists.value ?? currentAnimeLists();
  const [editing, setEditing] = useState<AnimeListInfo | 'new' | null>(null);
  /** The sheet's title, kept while it slides away. */
  const [isNew, setIsNew] = useState(true);
  const [name, setName] = useState('');
  const [updates, setUpdates] = useState(true);
  const [auto, setAuto] = useState(false);
  // Opened before the Library was shown this run: the lists and counts aren't loaded yet.
  useEffect(() => {
    if (!animeLists.peek() || !animeLibrary.peek()) void loadAnimeLibrary().catch(() => undefined);
  }, []);
  const counts = new Map<string, number>();
  for (const e of animeLibrary.value ?? []) counts.set(e.list, (counts.get(e.list) ?? 0) + 1);

  function startEdit(c: AnimeListInfo | 'new'): void {
    setEditing(c);
    setIsNew(c === 'new');
    setName(c === 'new' ? '' : c.name);
    setUpdates(c === 'new' ? true : c.updates);
    setAuto(c === 'new' ? false : c.autoDownload);
  }

  function commit(): void {
    const n = name.trim().slice(0, 40);
    if (!n) return;
    if (nameTaken(list, n, editing === 'new' ? undefined : editing?.id)) {
      showToast('A list with that name already exists');
      return;
    }
    const flags = { updates, autoDownload: updates && auto };
    if (editing === 'new') {
      if (list.length >= MAX_ANIME_LISTS) {
        showToast(`At most ${MAX_ANIME_LISTS} lists`);
        return;
      }
      void saveAnimeLists([...list, { id: newId(), name: n, ...flags }]);
    } else if (editing) {
      const was = editing.id;
      void saveAnimeLists(list.map((c) => (c.id === was ? { ...c, name: n, ...flags } : c)));
    }
    setEditing(null);
  }

  /** Delete: a list with shows asks which list takes them (they never leave the library). */
  async function remove(c: AnimeListInfo): Promise<void> {
    const others = list.filter((x) => x.id !== c.id);
    const n = counts.get(c.id) ?? 0;
    if (!n) {
      if (await confirmAlert(`Delete “${c.name}”?`, 'It has no shows.', 'Delete')) void saveAnimeLists(others);
      return;
    }
    const j = await actionSheet({ title: `Delete “${c.name}”?`, message: `Move its ${n === 1 ? 'show' : `${n} shows`} to:`, actions: others.map((x) => ({ title: x.name })) });
    const to = others[j];
    if (!to) return;
    if (await saveAnimeLists(others, { [c.id]: to.id })) showToast(`Moved ${n === 1 ? '1 show' : `${n} shows`} to ${to.name}`);
  }

  async function menu(c: AnimeListInfo, i: number): Promise<void> {
    const actions = [{ title: 'Edit' }, ...(i > 0 ? [{ title: 'Move Up' }] : []), ...(i < list.length - 1 ? [{ title: 'Move Down' }] : []), ...(list.length > 1 ? [{ title: 'Delete', destructive: true }] : [])];
    const t = actions[await actionSheet({ title: c.name, message: flagsLine(c), actions })]?.title;
    if (t === 'Edit') startEdit(c);
    else if (t === 'Move Up' || t === 'Move Down') {
      const next = [...list];
      const j = t === 'Move Up' ? i - 1 : i + 1;
      [next[i], next[j]] = [next[j] as AnimeListInfo, next[i] as AnimeListInfo];
      void saveAnimeLists(next);
    } else if (t === 'Delete') await remove(c);
  }

  return (
    <Screen class="is-grouped" title="Lists" back right={<BarButton icon="plus" label="Add list" onClick={() => startEdit('new')} testId="anime-add-list" />} testId="screen-anime-lists">
      <DemoNote />
      <div class="grouped">
        <Section footer="Drag ≡ to reorder; the library's tabs follow. Tap a list to edit or delete it. Shows on a deleted list move to the list you pick.">
          <ReorderList
            items={list}
            keyOf={(c) => c.id}
            gripLabel={(c) => `Reorder ${c.name}`}
            onReorder={(next) => void saveAnimeLists(next)}
            testId="anime-list-list"
            render={(c, i) => <Row title={c.name} subtitle={flagsLine(c)} value={String(counts.get(c.id) ?? 0)} leading={<Icon name="folder" size={20} class="row-leading-icon" />} onClick={() => void menu(c, i)} testId={`anime-list-row-${c.id}`} />}
          />
        </Section>
      </div>
      <Sheet open={editing !== null} onClose={() => setEditing(null)} title={isNew ? 'New List' : 'Edit List'} detents={['fit']} testId="anime-list-sheet">
        <form
          class="sheet-pad jump-form"
          onSubmit={(e) => {
            e.preventDefault();
            commit();
          }}
        >
          <input class="text-input" type="text" placeholder="Name" maxLength={40} value={name} onInput={(e) => setName(e.currentTarget.value)} enterKeyHint="done" data-testid="anime-list-name" />
          <Section footer="Update checks (pull to refresh and in the background) look for new episodes of its shows. Auto-Download applies Settings › Anime › Auto-Download New Episodes to them; a show’s own choice still wins.">
            <SwitchRow title="Check for New Episodes" checked={updates} onChange={setUpdates} testId="anime-list-updates" />
            {updates && <SwitchRow title="Auto-Download New Episodes" checked={auto} onChange={setAuto} testId="anime-list-autodownload" />}
          </Section>
          <Button variant="filled" size="large" onClick={commit} disabled={!name.trim()} label="Save list">
            Save
          </Button>
        </form>
      </Sheet>
    </Screen>
  );
}
