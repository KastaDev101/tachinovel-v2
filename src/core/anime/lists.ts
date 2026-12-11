/**
 * The anime library's lists (the Library's tabs), user-made since lists version 1: the five fixed lists of older
 * versions became ordinary starting lists with the same ids, so a show's saved `list` maps 1:1 with no rewrite.
 *
 * anime/library.json keeps `schemaVersion: 1` (older app files still read it: an extra field is ignored) and adds
 * `listsVersion` + `lists`. upgradeAnimeLibrary runs on every load (also after a backup restore or merge) and is
 * idempotent: version 0 (no lists) gets the starting lists; a show whose list is missing (a merge or an old backup
 * brought it back) gets its list back, so no show is ever hidden or dropped.
 */
import { ANIME_LISTS, type AnimeLibraryEntry, type AnimeListEdit, type AnimeListInfo, type AnimeStarterList } from './contract.ts';

/** The lists version this file writes (absent = 0: the five fixed lists). */
export const ANIME_LISTS_VERSION = 1;
export const MAX_ANIME_LISTS = 50;
const MAX_NAME = 40;

/** The starting lists, as the five fixed lists behaved: every one but Dropped is checked for new episodes; auto-download covers Watching. */
export const ANIME_STARTER_LISTS: readonly AnimeListInfo[] = [
  { id: 'watching', name: 'Watching', updates: true, autoDownload: true },
  { id: 'planning', name: 'Plan to Watch', updates: true, autoDownload: false },
  { id: 'completed', name: 'Completed', updates: true, autoDownload: false },
  { id: 'paused', name: 'Paused', updates: true, autoDownload: false },
  { id: 'dropped', name: 'Dropped', updates: false, autoDownload: false },
];

export const starterLists = (): AnimeListInfo[] => ANIME_STARTER_LISTS.map((l) => ({ ...l }));

const isStarter = (id: string): id is AnimeStarterList => (ANIME_LISTS as readonly string[]).includes(id);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const cleanName = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) : '');
const ID_RE = /^[A-Za-z0-9_:.-]{1,40}$/;

export interface AnimeLibraryFile {
  schemaVersion: 1;
  listsVersion?: number;
  lists?: AnimeListInfo[];
  entries: Record<string, AnimeLibraryEntry>;
}

/** The list a show goes to when none is given: Plan to Watch if it exists, else the first list. */
export function defaultListId(lists: readonly AnimeListInfo[]): string {
  return lists.find((l) => l.id === 'planning')?.id ?? (lists[0] as AnimeListInfo).id;
}

/** A unique name: "Name", "Name 2", "Name 3"… */
function uniqueName(name: string, taken: Set<string>): string {
  let n = name;
  for (let i = 2; taken.has(n.toLowerCase()); i++) n = `${name.slice(0, MAX_NAME - String(i).length - 1)} ${i}`;
  taken.add(n.toLowerCase());
  return n;
}

/** A fresh list id (never a starting list's id, never one in use). */
export function newListId(used: ReadonlySet<string>, now = Date.now()): string {
  for (let i = 0; ; i++) {
    const id = `l${now.toString(36)}${i ? `-${i}` : ''}`;
    if (!used.has(id) && !isStarter(id)) return id;
  }
}

/**
 * Brings a library file up to the current lists version, in place. Returns true when something changed. Safe on any
 * input (a damaged or hand-edited file): lists are de-duplicated by id and name, flags made booleans, never empty.
 */
export function upgradeAnimeLibrary(file: AnimeLibraryFile): boolean {
  const before = JSON.stringify({ v: file.listsVersion, l: file.lists, e: Object.values(file.entries ?? {}).map((e) => e?.list) });
  if (!isObj(file.entries)) file.entries = {};
  const raw = (file.listsVersion ?? 0) >= 1 && Array.isArray(file.lists) ? (file.lists as unknown[]) : null;
  const lists: AnimeListInfo[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  if (raw) {
    for (const l of raw) {
      if (!isObj(l) || typeof l.id !== 'string' || !ID_RE.test(l.id) || ids.has(l.id) || lists.length >= MAX_ANIME_LISTS) continue;
      const starter = ANIME_STARTER_LISTS.find((s) => s.id === l.id);
      const name = cleanName(l.name) || starter?.name || 'List';
      ids.add(l.id);
      lists.push({
        id: l.id,
        name: uniqueName(name, names),
        updates: typeof l.updates === 'boolean' ? l.updates : (starter?.updates ?? true),
        autoDownload: typeof l.autoDownload === 'boolean' ? l.autoDownload : (starter?.autoDownload ?? false),
      });
    }
  }
  // Version 0 (the five fixed lists): the starting lists, same ids, so every show keeps its list.
  if (!raw || lists.length === 0)
    for (const s of starterLists()) {
      if (ids.has(s.id)) continue;
      ids.add(s.id);
      lists.push({ ...s, name: uniqueName(s.name, names) });
    }
  for (const e of Object.values(file.entries)) {
    if (!isObj(e)) continue;
    const id = typeof e.list === 'string' ? e.list : '';
    if (ids.has(id)) continue;
    if (id && ID_RE.test(id)) {
      // A show on a list this file doesn't have (a merged backup, a list deleted on another phone): the list comes back.
      const starter = ANIME_STARTER_LISTS.find((s) => s.id === id);
      ids.add(id);
      lists.push(starter ? { ...starter, name: uniqueName(starter.name, names) } : { id, name: uniqueName('Restored', names), updates: true, autoDownload: false });
    } else e.list = defaultListId(lists);
  }
  file.lists = lists;
  file.listsVersion = ANIME_LISTS_VERSION;
  return JSON.stringify({ v: file.listsVersion, l: file.lists, e: Object.values(file.entries).map((e) => e?.list) }) !== before;
}

export class AnimeListError extends Error {
  readonly code = 'INVALID_ARGS';
}

/**
 * anime.library.setLists: validates the new lists (at least one, at most 50, names 1-40 characters and unique),
 * keeps known ids, gives new ones an id (the Lists screen's own id when it is free), then moves the shows of deleted
 * lists to `moveTo[id]` (a list that still exists) or the first list. Mutates `file`.
 */
export function applyListEdits(file: AnimeLibraryFile, edits: unknown, moveTo: unknown, now = Date.now()): void {
  if (!Array.isArray(edits) || edits.length === 0) throw new AnimeListError('Keep at least one list');
  if (edits.length > MAX_ANIME_LISTS) throw new AnimeListError(`At most ${MAX_ANIME_LISTS} lists`);
  const old = new Map((file.lists ?? []).map((l) => [l.id, l]));
  const used = new Set<string>([...old.keys(), ...Object.values(file.entries).map((e) => e.list)]);
  const names = new Set<string>();
  const ids = new Set<string>();
  const next: AnimeListInfo[] = [];
  for (const raw of edits as unknown[]) {
    const e = (isObj(raw) ? raw : {}) as Partial<AnimeListEdit>;
    const name = cleanName(e.name);
    if (!name) throw new AnimeListError('A list needs a name');
    if (names.has(name.toLowerCase())) throw new AnimeListError('Two lists can’t have the same name');
    names.add(name.toLowerCase());
    const was = typeof e.id === 'string' ? old.get(e.id) : undefined;
    let id: string;
    if (was && !ids.has(was.id)) id = was.id;
    else if (typeof e.id === 'string' && ID_RE.test(e.id) && !used.has(e.id) && !ids.has(e.id) && !isStarter(e.id)) id = e.id;
    else id = newListId(new Set([...used, ...ids]), now);
    ids.add(id);
    next.push({ id, name, updates: typeof e.updates === 'boolean' ? e.updates : (was?.updates ?? true), autoDownload: typeof e.autoDownload === 'boolean' ? e.autoDownload : (was?.autoDownload ?? false) });
  }
  const moves = isObj(moveTo) ? moveTo : {};
  const first = (next[0] as AnimeListInfo).id;
  for (const entry of Object.values(file.entries)) {
    if (ids.has(entry.list)) continue;
    const to = moves[entry.list];
    entry.list = typeof to === 'string' && ids.has(to) ? to : first;
  }
  file.lists = next;
  file.listsVersion = ANIME_LISTS_VERSION;
}

/** A list's flag (an unknown list: checked for updates, not auto-downloaded, as the fixed lists other than Dropped/Watching were). */
export function listFlag(lists: readonly AnimeListInfo[] | undefined, id: string, flag: 'updates' | 'autoDownload'): boolean {
  const l = lists?.find((x) => x.id === id);
  if (l) return l[flag];
  return flag === 'updates' ? id !== 'dropped' : id === 'watching';
}

export const hasList = (lists: readonly AnimeListInfo[] | undefined, id: string): boolean => !!lists?.some((l) => l.id === id);
