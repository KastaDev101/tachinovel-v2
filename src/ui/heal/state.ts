/**
 * Self-healing sources, the main bundle's side (small on purpose; the engine and its screen are www/ui-heal.js, built by
 * tools/ui-chunk.ts HEAL_CHUNK, loaded a few seconds after launch):
 *   - which sources are hidden from Browse / Home rows right now (`healHidden`, read at launch from the saved state so a
 *     broken source never flashes in), and the Settings row's count of new "Fixed for You" notes;
 *   - the call observers: every source call's outcome (core calls through capacitor-client.ts observeResults; Manhwa's
 *     through its mangaCall, demo or core) is buffered until the engine runs, then handed to it;
 *   - section scripts register their call function here (Manhwa's mangaCall), so the engine can probe, search and move.
 */
import { signal } from '@preact/signals';
import { observeResults } from '../capacitor-client.ts';
import { lazyScript } from '../shell/lazy-script.tsx';
import type { HealUi } from './entry.ts';

/** The engine's saved state (localStorage; in backups: core/backup/ui-keys.ts). */
export const HEAL_KEY = 'tachinovel.v2.heal';

export type HealArea = 'novels' | 'manga' | 'ero';
export type HiddenSources = Readonly<Record<HealArea, readonly string[]>>;

const NONE: HiddenSources = { novels: [], manga: [], ero: [] };

function saved(): { hidden: HiddenSources; unseen: number; any: boolean } {
  try {
    const raw = localStorage.getItem(HEAL_KEY);
    const v = raw ? (JSON.parse(raw) as { hidden?: Partial<Record<HealArea, unknown>>; notes?: { at?: unknown }[]; seenAt?: unknown }) : {};
    const ids = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);
    const seenAt = typeof v.seenAt === 'number' ? v.seenAt : 0;
    const hidden = { novels: ids(v.hidden?.novels), manga: ids(v.hidden?.manga), ero: ids(v.hidden?.ero) };
    const notes = Array.isArray(v.notes) ? v.notes : [];
    return {
      hidden,
      unseen: notes.filter((n) => typeof n?.at === 'number' && n.at > seenAt).length,
      any: notes.length > 0 || hidden.novels.length + hidden.manga.length + hidden.ero.length > 0,
    };
  } catch {
    return { hidden: NONE, unseen: 0, any: false };
  }
}

const boot = typeof localStorage === 'undefined' ? { hidden: NONE, unseen: 0, any: false } : saved();
/** Sources that keep failing, per section: out of Browse / Home rows and update checks until they work again. */
export const healHidden = signal<HiddenSources>(boot.hidden);
/** "Fixed for You" notes the owner hasn't opened yet (Settings row). */
export const healUnseen = signal(boot.unseen);
/** There is something to show in Fixed for You (a note, or a source being rechecked): its Settings row is shown. */
export const healAny = signal(boot.any);

// ---------- outcomes ----------

/** The calls that say something about a source (or one of its series). */
const WATCHED = /^(?:browse\.(?:list|search)|novel\.get|media\.(?:latest|search|feed|homeFeed|groupPosts)|manga\.(?:list|filters|details|chapters))$/;

export interface SeenCall {
  method: string;
  args: unknown;
  /** null: it worked. */
  error: unknown;
  online: boolean;
  at: number;
}

const buffer: SeenCall[] = [];
let sink: ((c: SeenCall) => void) | null = null;

export function healObserve(method: string, args: unknown, error: unknown): void {
  if (!WATCHED.test(method)) return;
  const c: SeenCall = { method, args, error, online: typeof navigator === 'undefined' || navigator.onLine !== false, at: Date.now() };
  if (sink) sink(c);
  else if (buffer.length < 300) buffer.push(c);
}

/** The engine takes the calls seen before it ran, then every later one. */
export function attachHealSink(fn: (c: SeenCall) => void): void {
  sink = fn;
  for (const c of buffer.splice(0)) fn(c);
}

/** What a section's script hands the engine (Manhwa: its mangaCall, which answers from the demo or the core). */
export interface HealHooks {
  call(method: string, args?: unknown): Promise<unknown>;
  /** Installed sources, and those Browse and search use (turned on, 18+ only when shown); null while loading. */
  sources(): Promise<{ all: readonly { id: string; name: string }[] | null; on: readonly { id: string; name: string }[] | null }>;
  /** The library changed behind the screens' backs (a move, an undo): reload. */
  changed?(): void;
}

export const healHooks = new Map<HealArea, HealHooks>();

export function registerHealSection(area: HealArea, hooks: HealHooks): void {
  healHooks.set(area, hooks);
}

export const healScript = lazyScript<HealUi>('ui-heal.js', '__tnHealUi', 'Fixed for You didn’t load');

/** At launch: watch outcomes now, start the engine once the first screen has settled. */
export function installHeal(): void {
  // Manhwa's calls are seen in its mangaCall (demo and core alike); its core calls carry the core's own arguments.
  observeResults((method, args, error) => {
    if (!method.startsWith('manga.')) healObserve(method, args, error);
  });
  setTimeout(() => {
    void healScript
      .load()
      .then((ui) => ui.start())
      .catch(() => undefined);
  }, 4000);
}
