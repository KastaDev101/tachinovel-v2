/**
 * Install the sources packed into the app file (public/media-sources/, manga-sources/, anime-sources/) once per app
 * file, shared by the gallery, manga and anime services.
 *
 * The marker (e.g. media/bundled.json) keeps:
 * - `fingerprint`: the hash of every packed file, written ONLY when every file installed, so one failure (a full
 *   disk, a source that throws at load) is tried again on the next launch;
 * - `installed`: file name -> hash of the content that installed, so a retry installs only what failed and a source
 *   the user removed by hand stays removed until its file changes in a new app file.
 * - `ids` (v2): file name -> the id of the source it installed, so a source whose file left the app file (the owner
 *   parked it) is uninstalled on the next launch, and only that one: a source the user added himself is never in this
 *   map. The source's stored code is compared with what installed first; a copy the user replaced by hand stays.
 * A marker from before `installed` existed counts as complete when its fingerprint matches (the old behaviour).
 * Markers from before v2 carry no ids: a file that left the app file maps to a source by its name (msite7.js ->
 * msite7-manga, gallery-site9.js -> site9-media, asite1.js -> asite1), see `bundledIdMatches`.
 */

export interface BundledMarker {
  /** 2 = `ids` is kept (sources installed from the app file are known by id). */
  v?: number;
  fingerprint?: string;
  at?: number;
  files?: string[];
  installed?: Record<string, string>;
  ids?: Record<string, string>;
  /** Files from the app file's retired list already handled (uninstalled once; a later copy the user adds stays). */
  retired?: string[];
}

export interface BundledUninstallInfo {
  /** The id the file installed as (unknown for a marker from before v2: match by name, `bundledIdMatches`). */
  sourceId?: string;
  /** True for a marker from before v2. */
  legacy: boolean;
  /**
   * Whether the source's stored content is still exactly what the app file installed (false = the user replaced it by
   * hand: keep it); undefined when that is not known (a marker from before v2). A JS source passes its code, an Aidoku
   * package its bytes as base64 (compared without whitespace: the package, not its line breaks).
   */
  matches: (storedContent: string) => boolean | undefined;
}

/** Old markers (no ids): the source a bundled file installed, by name (file base = the id or its prefix before '-'). */
export function bundledIdMatches(file: string, sourceId: string): boolean {
  const base = file.replace(/\.(aix\.b64|js)$/, '').replace(/^gallery-/, '');
  return base.length > 0 && (sourceId === base || sourceId.startsWith(`${base}-`));
}

export interface BundledInstallDeps {
  /** [file name, content] of every packed file that could be read. */
  items: readonly (readonly [string, string])[];
  /** The stored marker text, or null. */
  stored: string | null;
  hash?: (text: string) => string;
  /**
   * Every file name the app file's index lists (default: the names in `items`). A file the last marker installed that
   * is no longer listed is uninstalled; one listed but unreadable is left alone.
   */
  listed?: readonly string[];
  /** Install one file; true or the installed source's id when it installed (a throw or false = failed, tried again next launch). */
  install: (file: string, content: string) => Promise<boolean | string>;
  /**
   * Uninstall the source a file installed, now that the file left the app file. True when done (also when it was
   * already gone, or kept because the user replaced it); a throw or false = tried again next launch. Without it,
   * such files are only forgotten (the old behaviour).
   */
  uninstall?: (file: string, info: BundledUninstallInfo) => Promise<boolean>;
  /**
   * The app file's retired list (retired.json next to index.json: files the owner parked out of it). Uninstalled once
   * even when the marker never knew them (a marker written by build 415 or older lists only the files of that app file,
   * so a source parked earlier is unknown to it); matched to a source by name (`bundledIdMatches`). Each is handled
   * once: the marker remembers it, so a copy the user adds by hand later is never removed.
   */
  retired?: readonly string[];
  onError: (file: string, err: unknown) => void;
  now: number;
}

export interface BundledInstallResult {
  installed: number;
  failed: number;
  /** Files whose source was uninstalled because they left the app file. */
  removed: number;
  /** The marker to write, or null when nothing changed (it already matched). */
  marker: BundledMarker | null;
}

/** Without native SHA-256 (tests, older hosts): length + a 32-bit rolling hash (enough to notice a changed file). */
function fallbackHash(text: string): string {
  let h = 7;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return `${text.length}:${h >>> 0}`;
}

export async function installBundled(d: BundledInstallDeps): Promise<BundledInstallResult> {
  const hash = d.hash ?? fallbackHash;
  // An Aidoku package (*.aix.b64) is hashed without whitespace, so the bytes the app stored (read back as base64)
  // compare equal to the packed text however it was wrapped (audit 2026-12-10 L2).
  const fileHash = (f: string, c: string): string => hash(`${f}\n${f.endsWith('.aix.b64') ? c.replace(/\s+/g, '') : c}`);
  const listedNames = new Set(d.listed ?? d.items.map(([f]) => f));
  const retired = [...new Set(d.retired ?? [])].filter((f) => typeof f === 'string' && f.length > 0 && !listedNames.has(f)).sort();
  // The retired list is part of the fingerprint, so a marker written before it existed runs one more pass.
  const fingerprint = hash(d.items.map(([f, c]) => `${f}\n${c}`).join('\n\u0000') + (retired.length ? `\n\u0001${retired.join('\n')}` : ''));
  let stored: BundledMarker = {};
  try {
    const parsed: unknown = d.stored ? JSON.parse(d.stored) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) stored = parsed;
  } catch {
    // a damaged marker: install again
  }
  if (stored.fingerprint === fingerprint) return { installed: 0, failed: 0, removed: 0, marker: null };
  const done: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const isMap = (v: unknown): v is Record<string, string> => !!v && typeof v === 'object' && !Array.isArray(v);
  const prior = isMap(stored.installed) ? stored.installed : {};
  const priorIds = stored.v === 2 && isMap(stored.ids) ? stored.ids : {};
  let installed = 0;
  let failed = 0;
  let removed = 0;
  for (const [f, content] of d.items) {
    const h = fileHash(f, content);
    if (prior[f] === h) {
      done[f] = h;
      const id = priorIds[f];
      if (typeof id === 'string') ids[f] = id;
      continue;
    }
    let ok: boolean | string = false;
    try {
      ok = await d.install(f, content);
    } catch (err) {
      d.onError(f, err);
    }
    if (ok) {
      installed++;
      done[f] = h;
      if (typeof ok === 'string') ids[f] = ok;
      else if (typeof priorIds[f] === 'string') ids[f] = priorIds[f];
    } else failed++;
  }
  // Files the last marker knew that the app file no longer lists, and retired files not handled yet: uninstall their
  // sources.
  const listed = listedNames;
  const priorFiles = new Set([...Object.keys(prior), ...Object.keys(priorIds), ...(Array.isArray(stored.files) ? stored.files.filter((f): f is string => typeof f === 'string') : [])]);
  const retiredDone = new Set(Array.isArray(stored.retired) ? stored.retired.filter((f): f is string => typeof f === 'string') : []);
  const retiredNow = new Set<string>();
  for (const f of retired) {
    if (retiredDone.has(f)) retiredNow.add(f);
    else priorFiles.add(f);
  }
  const legacy = stored.v !== 2;
  for (const f of priorFiles) {
    if (listed.has(f) || !d.uninstall) continue;
    const h = prior[f];
    const id = priorIds[f];
    // Unknown to the marker (a retired file): matched by name, like an old marker.
    const byName = legacy || (typeof id !== 'string' && !(f in prior));
    let ok = false;
    try {
      ok = await d.uninstall(f, {
        ...(typeof id === 'string' ? { sourceId: id } : {}),
        legacy: byName,
        matches: (c) => (typeof h === 'string' && h && !legacy ? fileHash(f, c) === h : undefined),
      });
    } catch (err) {
      d.onError(f, err);
    }
    if (ok) {
      removed++;
      if (retired.includes(f)) retiredNow.add(f);
    } else {
      // Tried again next launch.
      failed++;
      if (typeof h === 'string' || !retired.includes(f)) done[f] = h ?? '';
      if (typeof id === 'string') ids[f] = id;
    }
  }
  const marker: BundledMarker = {
    v: 2,
    ...(failed === 0 ? { fingerprint } : {}),
    at: d.now,
    files: d.items.map(([f]) => f),
    installed: done,
    ids,
    ...(retiredNow.size ? { retired: [...retiredNow].sort() } : {}),
  };
  return { installed, failed, removed, marker };
}

/** The app file's retired.json (file names the owner parked out of it); [] when missing or damaged. */
export function readRetired(read: (rel: string) => string | null): string[] {
  try {
    const v: unknown = JSON.parse(read('retired.json') ?? '[]');
    return Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string' && /^[A-Za-z0-9._-]{1,80}\.(js|aix\.b64)$/.test(n)).slice(0, 200) : [];
  } catch {
    return [];
  }
}
