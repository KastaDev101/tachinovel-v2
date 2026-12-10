/**
 * Manhwa › Library categories: add, rename, reorder (drag ≡ or Move Up/Down) and delete, like Web Novels'
 * Categories page. Saves the whole list with `manga.library.setCategories` (series in a deleted category go back to
 * Default; a renamed one keeps its series).
 */
import type { VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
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
import type { MangaCategory, MangaLibrary } from './types.ts';

export function MangaCategoriesScreen(): VNode {
  const list = mangaLibrary.value?.categories ?? [];
  const [editing, setEditing] = useState<MangaCategory | 'new' | null>(null);
  const [name, setName] = useState('');
  // Opened from Settings before Manhwa was shown: the library isn't loaded yet.
  useEffect(() => {
    if (!mangaLibrary.peek()) void loadMangaLibrary();
  }, []);

  async function save(next: MangaCategory[]): Promise<void> {
    const before = mangaLibrary.peek();
    if (before) mangaLibrary.value = { ...before, categories: next };
    try {
      mangaLibrary.value = await mangaCall<MangaLibrary>('manga.library.setCategories', { categories: next });
    } catch (err) {
      if (before) mangaLibrary.value = before;
      errorToast(toUiError(err).message);
    }
  }

  function startEdit(c: MangaCategory | 'new'): void {
    setEditing(c);
    setName(c === 'new' ? '' : c.name);
  }

  function commit(): void {
    const n = name.trim().slice(0, 40);
    if (!n) return;
    if (n.toLowerCase() === 'default' || list.some((c) => c.name.toLowerCase() === n.toLowerCase() && (editing === 'new' || c.id !== editing?.id))) {
      showToast('A category with that name already exists');
      return;
    }
    if (editing === 'new') void save([...list, { id: `new:${Date.now().toString(36)}`, name: n }]);
    else if (editing) void save(list.map((c) => (c.id === editing.id ? { ...c, name: n } : c)));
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
