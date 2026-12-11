/**
 * Build-time patch (both flavors): v1's novel page keeps its chapter list's order and filters per novel
 * (src/ui/shell/novel-chapter-view.ts sets `globalThis.__TN_CHAPTER_VIEW__` at shell start; without it, a v1 build,
 * the page behaves as before). Must match exactly once (tools/v1.ts).
 */
import type { Patch } from './v1.ts';

const lit = (s: string): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const rep = (s: string): string => s.replaceAll('$', '$$$$');

const STATE = `  const [desc, setDesc] = useState(false);
  const [filter, setFilter] = useState<ChapterFilter>(NO_CHAPTER_FILTER);`;

const MIGRATE_ONE = `      if (!keepOld) removeLibraryEntries([\`\${from.pluginId}:\${from.path}\`]);`;
const MIGRATE_BATCH = `        if (!keepOld) removeLibraryEntries([it.entry.key]);`;

export function chapterViewPatches(): Patch[] {
  return [
    {
      file: 'ui/screens/novel.tsx',
      find: lit(STATE),
      replace: rep(`  // The chapter list's order and filters, as this novel was left (v2: src/ui/shell/novel-chapter-view.ts).
  const [view0] = useState(() => globalThis.__TN_CHAPTER_VIEW__?.get(key) ?? null);
  const [desc, setDesc] = useState(view0?.desc ?? false);
  const [filter, setFilter] = useState<ChapterFilter>(view0 ? { unread: view0.unread, bookmarked: view0.bookmarked, downloaded: view0.downloaded } : NO_CHAPTER_FILTER);
  useEffect(() => globalThis.__TN_CHAPTER_VIEW__?.set(key, { desc, ...filter }), [key, desc, filter]);`),
      why: 'Novel page: chapter order and filters kept per novel',
    },
    {
      file: 'ui/screens/migrate.tsx',
      find: lit(MIGRATE_ONE),
      replace: rep(`${MIGRATE_ONE}
      globalThis.__TN_CHAPTER_VIEW__?.copy?.(\`\${from.pluginId}:\${from.path}\`, e.key);`),
      why: 'Migrate: the chapter list view follows the novel to its new source',
    },
    {
      file: 'ui/screens/migrate.tsx',
      find: lit(MIGRATE_BATCH),
      replace: rep(`${MIGRATE_BATCH}
        globalThis.__TN_CHAPTER_VIEW__?.copy?.(it.entry.key, e.key);`),
      why: 'Migrate All: the chapter list view follows each novel to its new source',
    },
  ];
}
