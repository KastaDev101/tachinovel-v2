/**
 * Build-time patches (both flavors) for design direction A "Refined Native" (docs/design/directions/DECISION.md §4):
 * v1's Screen scaffold gets the iOS large title. Root screens (`large`) show a left-aligned 34 pt bold title (and an
 * optional one-line subtitle) under the bar row; the small centred title in the row fades in once the large one has
 * scrolled away. The styling is src/ui/shell/tokens-a.css. Must match exactly once (tools/v1.ts):
 *  - a screen without an accessory: the title block is the first thing in the scroll content (it scrolls away with
 *    the content, no script per frame);
 *  - a screen with an accessory (search field, category pills): the title block is the accessory's first child and
 *    folds up 1:1 with the scroll (`--lt-fold`, written only while it changes, i.e. over the title's own height);
 *  - `largeTitle={false}`: the screen draws its own (Manhwa Browse folds it with its search field).
 */
import type { Patch } from './v1.ts';

const FILE = 'ui/components/screen.tsx';
const esc = (s: string): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

export function designPatches(): Patch[] {
  return [
    {
      file: FILE,
      find: esc(`  /** Content to overlay at the bottom (floating buttons, toolbars). */
  overlay?: ComponentChildren;
}`),
      replace: `  /** Content to overlay at the bottom (floating buttons, toolbars). */
  overlay?: ComponentChildren;
  /** Root screens: one line under the large title (e.g. "Manhwa · 47 series"). Data only, never a placeholder. */
  subtitle?: ComponentChildren;
  /** Root screens draw the large title (default); false when the screen draws its own. */
  largeTitle?: boolean;
}`,
      why: 'design A: large title props',
    },
    {
      file: FILE,
      find: esc(`    const threshold = props.transparentUntil ?? 1;
    let collapsed = false;`),
      replace: `    const lt = props.large && props.largeTitle !== false;
    const ltBlock = lt && props.accessory !== undefined ? b.querySelector<HTMLElement>('.lt-block') : null;
    // The inline title comes in once the large one has (mostly) scrolled away.
    const threshold = props.transparentUntil ?? (lt ? 30 : 1);
    let ltFold = -1;
    let collapsed = false;`,
      why: 'design A: large title collapse threshold',
    },
    {
      file: FILE,
      find: esc(`      const st = el.scrollTop;
      const c = st > threshold;`),
      replace: `      const st = el.scrollTop;
      if (ltBlock) {
        const f = Math.max(0, Math.min(ltBlock.offsetHeight, Math.round(st)));
        if (f !== ltFold) {
          ltFold = f;
          b.style.setProperty('--lt-fold', \`\${f}px\`);
          b.style.setProperty('--lt-fold-p', ltBlock.offsetHeight > 0 ? (f / ltBlock.offsetHeight).toFixed(3) : '0');
        }
      }
      const c = st > threshold;`,
      why: 'design A: large title fold in accessory screens',
    },
    {
      file: FILE,
      find: esc(`  return (
    <section
      class={\`screen\${props.large ? ' is-root' : ''}`),
      replace: `  const largeTitle =
    props.large && props.largeTitle !== false ? (
      <div class="lt-block">
        <h1 class="lt-title" aria-hidden="true">
          {props.title}
        </h1>
        {props.subtitle ? <p class="lt-subtitle ellipsis" data-testid="screen-subtitle">{props.subtitle}</p> : null}
      </div>
    ) : null;

  return (
    <section
      class={\`screen\${props.large ? ' is-root' : ''}\${props.large && props.largeTitle !== false ? ' has-lt' : ''}`,
      why: 'design A: large title block',
    },
    {
      file: FILE,
      find: esc(`          <div class="navbar-accessory" ref={accessoryRef}>
            {props.accessory}`),
      replace: `          <div class="navbar-accessory" ref={accessoryRef}>
            {largeTitle}
            {props.accessory}`,
      why: 'design A: large title above the accessory',
    },
    {
      file: FILE,
      find: esc(`          <div class="scroll-content" ref={content}>
            {props.header}`),
      replace: `          <div class="scroll-content" ref={content}>
            {props.accessory === undefined ? largeTitle : null}
            {props.header}`,
      why: 'design A: large title at the top of the content',
    },
    // Audit A9: one tile style. The Web Novels library starts in Comfortable (title under the cover, like Manhwa and
    // Anime, DECISION.md §4 cover tiles) instead of Compact (title over the cover). A stored choice is kept.
    {
      file: 'ui/state/defaults.ts',
      find: /(library: \{\n\s*)display: 'compact',/,
      replace: "$1display: 'comfortable',",
      why: 'design A: comfortable library tiles by default',
    },
    ...novelResumePatches(),
    ...novelMenuPatches(),
    ...titleCasePatches(),
  ];
}

/**
 * Series page (DECISION.md §5.3, like Manhwa's series.tsx): Start Reading / Resume is the inline tint capsule at the
 * top of the action row (testid `resume`; tokens-a.css puts `.mg-resume-action` on its own row above the tonal tiles),
 * and the floating button (testid `resume-fab`) only shows once that row has scrolled away. Same target either way:
 * openChapter(resumeIndex), the chapter last read (or chapter 1).
 */
const NOVEL = 'ui/screens/novel.tsx';
function novelResumePatches(): Patch[] {
  const rep = (s: string): string => s.replaceAll('$', '$$$$');
  return [
    {
      file: NOVEL,
      find: esc(`  const actionsRow = useRef<HTMLDivElement>(null);
  const now = useNow();`),
      replace: `  const actionsRow = useRef<HTMLDivElement>(null);
  /** Scrolled past the action row (Add to Library + Start / Resume): Resume floats. */
  const [pastTop, setPastTop] = useState(false);
  const now = useNow();`,
      why: 'design A: novel page tracks the action row scrolling away',
    },
    {
      file: NOVEL,
      find: esc(`    !selecting && page && resumeChapter ? (
      <button type="button" class="fab tap tap-fill" onClick={() => openChapter(resumeIndex)} data-testid="resume">`),
      replace: `    !selecting && page && resumeChapter && pastTop ? (
      <button type="button" class="fab tap tap-fill" onClick={() => openChapter(resumeIndex)} data-testid="resume-fab">`,
      why: 'design A: the floating Resume only after the inline one scrolled away',
    },
    {
      file: NOVEL,
      find: esc(`      <div class="novel-actions" ref={actionsRow}>`),
      replace: rep(`      <div class="novel-actions mg-actions" ref={actionsRow}>
        {page && resumeChapter ? (
          <button type="button" class="novel-action mg-resume-action tap tap-fill" onClick={() => openChapter(resumeIndex)} disabled={selecting} data-testid="resume">
            <Icon name="play.fill" size={18} />
            <span class="fab-text">
              <span class="fab-label">{started ? 'Resume' : 'Start Reading'}</span>
              <span class="fab-sub ellipsis">{resumeChapter.name}</span>
            </span>
          </button>
        ) : null}`),
      why: 'design A: inline Start / Resume capsule in the novel header',
    },
    {
      file: NOVEL,
      find: esc(`      testId="screen-novel"
`),
      replace: rep(`      testId="screen-novel"
      onScroll={(el) => {
        const row = actionsRow.current;
        const past = el.scrollTop > (row ? row.offsetTop + row.offsetHeight : 320);
        if (past !== pastTop) setPastTop(past);
      }}
`),
      why: 'design A: novel page scroll drives the floating Resume',
    },
  ];
}

/**
 * Series page rule (Kasta): nothing sits between the genre pills and the chapter list. v1's "Global Search · Find
 * “<title>” in all sources" row moves into the nav bar's ⋯ (testid `novel-more`), worded and ordered like Manhwa's
 * and Anime's ⋯ (src/ui/manga/series.tsx, src/ui/anime/series.tsx): Edit Categories…, Migrate to Another Source…,
 * Search All Sources (same target as the row: globalSearch for the title). Runs after tools/v1-audio.ts, whose
 * Download… / Remove Downloaded Audio stay last. The Download with Audio card stays above the genres.
 */
function novelMenuPatches(): Patch[] {
  const rep = (s: string): string => s.replaceAll('$', '$$$$');
  return [
    {
      file: NOVEL,
      find: esc(`      ...(inLib ? [{ title: 'Set Categories' }, { title: 'Migrate' }] : []),`),
      replace: rep(`      ...(inLib ? [{ title: 'Edit Categories…' }, { title: 'Migrate to Another Source…' }] : []),
      ...(details.name ? [{ title: 'Search All Sources' }] : []),`),
      why: 'series page: Migrate and Search All Sources in the ⋯ menu, Manhwa wording',
    },
    {
      file: NOVEL,
      find: esc(`    const i = await actionSheet({ title: details.name, actions });`),
      replace: rep(`    const i = await actionSheet({
      title: details.name,
      ...(inLib && details.name ? { message: 'Migrate moves your read marks, bookmarks, position and categories to the other source. Search All Sources only finds the novel there.' } : {}),
      actions,
    });`),
      why: 'series page: the ⋯ menu says what Migrate carries (like Manhwa)',
    },
    {
      file: NOVEL,
      find: esc(`    else if (choice === 'Set Categories') void changeCategories([key]);
    else if (choice === 'Migrate') push({ name: 'migrateSearch', pluginId: props.pluginId, path: props.path });`),
      replace: rep(`    else if (choice === 'Edit Categories…') void changeCategories([key]);
    else if (choice === 'Migrate to Another Source…') push({ name: 'migrateSearch', pluginId: props.pluginId, path: props.path });
    else if (choice === 'Search All Sources') push({ name: 'globalSearch', query: details.name });`),
      why: 'series page: the ⋯ menu’s Edit Categories, Migrate and Search All Sources',
    },
    {
      file: NOVEL,
      find: esc(`      {details.name && (
        <button
          type="button"
          class="novel-row tap tap-row"
          onClick={() => push({ name: 'globalSearch', query: details.name })}
          data-testid="novel-global-search"
        >
          <Icon name="magnifyingglass" size={17} class="novel-row-icon" />
          <span class="novel-row-title">Global Search</span>
          <span class="novel-row-sub ellipsis">Find “{details.name}” in all sources</span>
          <Icon name="chevron.right" size={13} class="row-chevron" />
        </button>
      )}
`),
      replace: '',
      why: 'series page: nothing between the genre pills and the chapter list (Global Search is in the ⋯ menu)',
    },
  ];
}

/**
 * Audit A11: Web Novels settings used sentence case while the rest of the app (and iOS Settings) uses Title Case,
 * sometimes on the same screen ("Delete after reading" above "Delete Audio After Listening"). Visible labels only:
 * row titles, stepper and segmented labels, storage categories. Picker options, footers and VoiceOver-only labels
 * stay sentences.
 */
const TITLE_CASE: [file: string, attr: string, from: string, to: string][] = [
  ['ui/screens/library.tsx', 'title="', 'Downloaded badges', 'Downloaded Badges'],
  ['ui/screens/library.tsx', 'title="', 'Unread badges', 'Unread Badges'],
  ['ui/screens/reader/reader-settings.tsx', 'label="', 'Line spacing', 'Line Spacing'],
  ['ui/screens/reader/reader-settings.tsx', 'label="', 'Page turning', 'Page Turning'],
  ['ui/screens/reader/reader-settings.tsx', 'label="', 'Paragraph spacing', 'Paragraph Spacing'],
  ['ui/screens/reader/reader-settings.tsx', 'label="', 'Text size', 'Text Size'],
  ['ui/screens/reader/reader-settings.tsx', 'title="', 'Continuous scrolling', 'Continuous Scrolling'],
  ['ui/screens/reader/reader-settings.tsx', 'title="', 'Indent paragraphs', 'Indent Paragraphs'],
  ['ui/screens/reader/reader-settings.tsx', 'title="', 'Info pill', 'Info Pill'],
  ['ui/screens/reader/reader-settings.tsx', 'title="', 'Justify text', 'Justify Text'],
  ['ui/screens/reader/reader-settings.tsx', 'title="', 'Keep screen awake', 'Keep Screen Awake'],
  ['ui/screens/reader/reader-settings.tsx', 'title="', 'Tap zones', 'Tap Zones'],
  ['ui/screens/settings-auto.tsx', 'label="', 'Chapters ahead', 'Chapters Ahead'],
  ['ui/screens/settings-auto.tsx', 'title="', 'Auto-download next chapters', 'Auto-Download Next Chapters'],
  ['ui/screens/settings-auto.tsx', 'title="', 'Daily backup', 'Daily Backup'],
  ['ui/screens/settings-cleanup.tsx', 'title="', 'Regular expression', 'Regular Expression'],
  ['ui/screens/settings.tsx', 'label="', 'Grid columns', 'Grid Columns'],
  ['ui/screens/settings.tsx', 'title="', 'Add new novels to', 'Add New Novels To'],
  ['ui/screens/settings.tsx', 'title="', 'Cover cache', 'Cover Cache'],
  ['ui/screens/settings.tsx', 'title="', 'Delete after reading', 'Delete After Reading'],
  ['ui/screens/settings.tsx', 'title="', 'Downloaded badges', 'Downloaded Badges'],
  ['ui/screens/settings.tsx', 'title="', 'Downloaded chapters', 'Downloaded Chapters'],
  ['ui/screens/settings.tsx', 'title="', 'Downloads of novels not in your library', 'Downloads of Novels Not in Your Library'],
  ['ui/screens/settings.tsx', 'title="', 'Incognito mode', 'Incognito Mode'],
  ['ui/screens/settings.tsx', 'title="', 'LNReader plugins', 'LNReader Plugins'],
  ['ui/screens/settings.tsx', 'title="', 'Mark chapter read at', 'Mark Chapter Read At'],
  ['ui/screens/settings.tsx', 'title="', 'Read ahead', 'Read Ahead'],
  ['ui/screens/settings.tsx', 'title="', 'Read-ahead cache', 'Read-Ahead Cache'],
  ['ui/screens/settings.tsx', 'title="', 'Text cleanup', 'Text Cleanup'],
  ['ui/screens/settings.tsx', 'title="', 'Unread badges', 'Unread Badges'],
  ['ui/screens/settings.tsx', "label: '", 'Read-ahead cache', 'Read-Ahead Cache'],
  ['ui/screens/settings.tsx', "label: '", 'Chapter lists', 'Chapter Lists'],
  ['ui/screens/settings.tsx', "label: '", 'Library & settings', 'Library & Settings'],
];

/** Title Case for v1's settings labels (each must match exactly once, like every v1 patch). */
export function titleCasePatches(): Patch[] {
  return TITLE_CASE.map(([file, attr, from, to]) => {
    const q = attr.endsWith('"') ? '"' : "'";
    return { file, find: esc(`${attr}${from}${q}`), replace: `${attr}${to}${q}`, why: `Title Case: ${from}` };
  });
}

/** The same default on the core side (the settings store's create()); stored settings and their migrations stay. */
export function designCorePatches(): Patch[] {
  return [
    {
      file: 'script/services/settings.ts',
      find: /(library: \{\n\s*)display: 'compact',/,
      replace: "$1display: 'comfortable',",
      why: 'design A: comfortable library tiles by default',
    },
  ];
}
