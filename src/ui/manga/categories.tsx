/**
 * Manhwa › Library categories: add, rename, reorder (drag ≡ or Move Up/Down) and delete, like Web Novels'
 * Categories page. Saves the whole list with `manga.library.setCategories` (series in a deleted category go back to
 * Default; a renamed one keeps its series). Also the series page's category picker (Add to Library / Edit Categories:
 * a check per category and New Category… inline), which lives here so it loads with this screen's script.
 */
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { toUiError } from '@v1/ui/bridge/client.ts';
import { BarButton, Button, Row, Section } from '@v1/ui/components/controls.tsx';
import { EmptyState } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { ReorderList } from '@v1/ui/components/reorder-list.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { actionSheet, confirmAlert } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import { DemoNote } from './common.tsx';
import { loadMangaLibrary, mangaCall, mangaLibrary } from './data.ts';
import { mangaPrefs, setMangaPrefs } from './prefs.ts';
import type { MangaCategory, MangaLibrary } from './types.ts';
import { categoryCapMessage } from './category-cap.ts';

/** Saves the whole category list (optimistic; put back with an error toast if it fails). */
async function saveCategories(next: MangaCategory[]): Promise<boolean> {
  // Past the core's cap the newest one would just vanish: say so instead.
  const capped = categoryCapMessage(next.length);
  if (capped) {
    showToast(capped);
    return false;
  }
  const before = mangaLibrary.peek();
  if (before) mangaLibrary.value = { ...before, categories: next };
  try {
    mangaLibrary.value = await mangaCall<MangaLibrary>('manga.library.setCategories', { categories: next });
    return true;
  } catch (err) {
    if (before) mangaLibrary.value = before;
    errorToast(toUiError(err).message);
    return false;
  }
}

/** A clash with Default or another category (case-insensitive), apart from `except`. */
const nameTaken = (list: readonly MangaCategory[], n: string, except?: string): boolean => n.toLowerCase() === 'default' || list.some((c) => c.name.toLowerCase() === n.toLowerCase() && c.id !== except);

/**
 * The series page's category picker (inside its Add to Library / Edit Categories sheet): a check per category in the
 * library's order, then New Category… (typed inline; saved at once, so its library tab appears, and checked).
 * Nothing checked = Default.
 */
export function MangaCategoryPick(props: { selected: readonly string[]; onChange: (ids: string[]) => void }): VNode {
  const cats = mangaLibrary.value?.categories ?? [];
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const sel = useRef(props.selected);
  sel.current = props.selected;
  useEffect(() => {
    if (adding) input.current?.focus();
  }, [adding]);

  async function addNew(): Promise<void> {
    const n = name.trim().slice(0, 40);
    setName('');
    setAdding(false);
    if (!n) return;
    const list = mangaLibrary.peek()?.categories ?? [];
    const dup = list.find((c) => c.name.toLowerCase() === n.toLowerCase());
    if (dup || nameTaken(list, n)) {
      if (dup && !sel.current.includes(dup.id)) props.onChange([...sel.current, dup.id]);
      else if (!dup) showToast('A category with that name already exists');
      return;
    }
    if (!(await saveCategories([...list, { id: `new:${Date.now().toString(36)}`, name: n }]))) return;
    // The saved list's id for it (the app's core keys categories by name; the demo keeps its own ids).
    const made = mangaLibrary.peek()?.categories.find((c) => c.name.toLowerCase() === n.toLowerCase());
    if (made) props.onChange([...sel.current, made.id]);
  }

  return (
    <div class="filters cat-picker" data-testid="manga-category-pick">
      <Section footer={props.selected.length === 0 ? 'Nothing checked: it goes to Default.' : undefined}>
        {cats.map((c) => {
          const on = props.selected.includes(c.id);
          return (
            <button
              type="button"
              class="row tap tap-row"
              key={c.id}
              role="menuitemcheckbox"
              aria-checked={on}
              onClick={() => props.onChange(on ? props.selected.filter((x) => x !== c.id) : [...props.selected, c.id])}
              data-testid="manga-category-option"
              data-id={c.id}
            >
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
            <input ref={input} class="filter-text" type="text" placeholder="Category name" value={name} maxLength={40} enterKeyHint="done" onInput={(e) => setName(e.currentTarget.value)} onBlur={() => void addNew()} data-testid="manga-category-new-name" />
          </form>
        ) : (
          <button type="button" class="row tap tap-row cat-new" onClick={() => setAdding(true)} data-testid="manga-category-new">
            <Icon name="plus" size={18} class="cat-new-icon" />
            <span class="row-main">
              <span class="row-title">New Category…</span>
            </span>
          </button>
        )}
      </Section>
    </div>
  );
}

export function MangaCategoriesScreen(): VNode {
  const list = mangaLibrary.value?.categories ?? [];
  const [editing, setEditing] = useState<MangaCategory | 'new' | null>(null);
  const [name, setName] = useState('');
  // Opened from Settings before Manhwa was shown: the library isn't loaded yet.
  useEffect(() => {
    if (!mangaLibrary.peek()) void loadMangaLibrary();
  }, []);

  const save = (next: MangaCategory[]): Promise<boolean> => saveCategories(next);

  function startEdit(c: MangaCategory | 'new'): void {
    setEditing(c);
    setName(c === 'new' ? '' : c.name);
  }

  function commit(): void {
    const n = name.trim().slice(0, 40);
    if (!n) return;
    if (nameTaken(list, n, editing === 'new' ? undefined : editing?.id)) {
      showToast('A category with that name already exists');
      return;
    }
    if (editing === 'new') void save([...list, { id: `new:${Date.now().toString(36)}`, name: n }]);
    else if (editing) {
      const was = editing.id;
      void save(list.map((c) => (c.id === was ? { ...c, name: n } : c))).then((ok) => {
        // The last-used categories (Add to Library) follow the rename: the core keys a category by its name.
        const now = mangaLibrary.peek()?.categories.find((c) => c.name === n)?.id;
        const last = mangaPrefs.peek().lastCategories;
        if (ok && now && last?.includes(was)) setMangaPrefs({ lastCategories: last.map((x) => (x === was ? now : x)) });
      });
    }
    setEditing(null);
  }

  async function menu(c: MangaCategory, i: number): Promise<void> {
    const actions = [{ title: 'Rename' }, ...(i > 0 ? [{ title: 'Move Up' }] : []), ...(i < list.length - 1 ? [{ title: 'Move Down' }] : []), { title: 'Delete', destructive: true }];
    const t = actions[await actionSheet({ title: c.name, actions })]?.title;
    if (t === 'Rename') startEdit(c);
    else if (t === 'Move Up' || t === 'Move Down') {
      const next = [...list];
      const j = t === 'Move Up' ? i - 1 : i + 1;
      [next[i], next[j]] = [next[j] as MangaCategory, next[i] as MangaCategory];
      void save(next);
    } else if (t === 'Delete') {
      if (await confirmAlert(`Delete “${c.name}”?`, 'Series in this category stay in your library, under Default.', 'Delete')) void save(list.filter((x) => x.id !== c.id));
    }
  }

  return (
    <Screen class="is-grouped" title="Categories" back right={<BarButton icon="plus" label="Add category" onClick={() => startEdit('new')} testId="manga-add-category" />} testId="screen-manga-categories">
      <DemoNote />
      <div class="grouped">
        {list.length === 0 ? (
          <EmptyState icon="folder" title="No Categories" message="Group your library into tabs like “Reading” or “Plan to Read”." action={{ label: 'Add Category', onClick: () => startEdit('new') }} testId="manga-categories-empty" />
        ) : (
          <Section footer="Drag ≡ to reorder; the library's tabs follow. Tap a category to rename or delete it.">
            <ReorderList
              items={list}
              keyOf={(c) => c.id}
              gripLabel={(c) => `Reorder ${c.name}`}
              onReorder={(next) => void save(next)}
              testId="manga-category-list"
              render={(c, i) => <Row title={c.name} leading={<Icon name="folder" size={20} class="row-leading-icon" />} onClick={() => void menu(c, i)} />}
            />
          </Section>
        )}
      </div>
      <Sheet open={editing !== null} onClose={() => setEditing(null)} title={editing === 'new' ? 'New Category' : 'Rename Category'} detents={['fit']}>
        <form
          class="sheet-pad jump-form"
          onSubmit={(e) => {
            e.preventDefault();
            commit();
          }}
        >
          <input class="text-input" type="text" placeholder="Name" maxLength={40} value={name} onInput={(e) => setName(e.currentTarget.value)} enterKeyHint="done" data-testid="manga-category-name" />
          <Button variant="filled" size="large" onClick={commit} disabled={!name.trim()} label="Save category">
            Save
          </Button>
        </form>
      </Sheet>
    </Screen>
  );
}
