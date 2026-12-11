/**
 * The update checks' skip rules (Settings › Manhwa / Anime › Update Checks), on their own so the Anime demo's engine
 * takes only this (tools/ui-chunk.ts). Pure: unit-tested.
 */
/** What one library series looks like to the skip settings. */
export interface UpdateSkipFacts {
  /** Something was read / watched or opened. */
  started: boolean;
  /** Chapters / episodes left unread / unwatched. */
  unread: number;
  /** Category names ('' = Default when it has none); Anime passes none (its lists have their own switch). */
  categories?: readonly string[];
}

/** Settings › Manhwa / Anime › Update Checks' skip rules (section-updates.ts SectionUpdateSettings). */
export interface UpdateSkipRules {
  skipUnstarted?: boolean;
  skipUnread?: boolean;
  skipCategories?: readonly string[];
}

/** Whether the update check leaves this series out (pull to refresh and the background run alike). */
export function skipForUpdate(f: UpdateSkipFacts, rules: UpdateSkipRules): boolean {
  if (rules.skipUnstarted === true && !f.started) return true;
  if (rules.skipUnread === true && f.unread > 0) return true;
  const skip = rules.skipCategories ?? [];
  if (skip.length && f.categories) {
    const cats = f.categories.length ? f.categories : [''];
    // A series in several categories is left out only when every one of them is skipped.
    if (cats.every((c) => skip.includes(c))) return true;
  }
  return false;
}
