/**
 * Self-healing sources: the "Fixed for You" notes (pure, unit-tested in tests/heal.test.ts). One short line per thing
 * the app did on its own, newest first, at most MAX_NOTES:
 *   moved      a library series moved to another source (progress kept) · Undo
 *   undone     that move was undone
 *   unmatched  a series is gone and no other source has a confident match · tap to choose one (Migrate)
 *   hidden     a source is down: hidden from Browse until it is back (one note per source, replaced by "back")
 *   back       it works again
 *   check      a site check the hidden web view couldn't pass · tap to open it (asked once per hidden streak)
 */
import type { HealSection } from './health.ts';

export type NoteKind = 'moved' | 'undone' | 'unmatched' | 'hidden' | 'back' | 'check';

export interface HealNote {
  id: string;
  at: number;
  kind: NoteKind;
  section: HealSection;
  sourceId: string;
  sourceName: string;
  /** The series (moved / unmatched). */
  key?: string;
  title?: string;
  to?: { sourceId: string; sourceName: string; key: string; title: string };
  /** What Undo needs (the section's own snapshot of the series before the move). */
  undo?: unknown;
  /** The tap was used (a check passed, a series was picked): the note stays, without its button. */
  done?: boolean;
}

export const MAX_NOTES = 60;

const q = (t: string | undefined): string => `“${t ?? ''}”`;

/** The line the owner reads. */
export function noteText(n: HealNote): string {
  switch (n.kind) {
    case 'moved':
      return `Moved ${q(n.title)} from ${n.sourceName} to ${n.to?.sourceName ?? 'another source'} (progress kept)`;
    case 'undone':
      return `Moved ${q(n.title)} back to ${n.sourceName}`;
    case 'unmatched':
      return `Couldn’t find ${q(n.title)} on another source. Tap to choose one.`;
    case 'hidden':
      return `${n.sourceName} is down, hidden from Browse until it’s back`;
    case 'back':
      return `${n.sourceName} works again and is back in Browse`;
    case 'check':
      return `${n.sourceName} wants a quick site check. Tap to open it.`;
  }
}

/** The note's button, if it has one now. */
export function noteAction(n: HealNote): 'undo' | 'choose' | 'check' | null {
  if (n.done) return null;
  if (n.kind === 'moved' && n.undo !== undefined) return 'undo';
  if (n.kind === 'unmatched') return 'choose';
  if (n.kind === 'check') return 'check';
  return null;
}

const sameSource = (a: HealNote, b: Pick<HealNote, 'section' | 'sourceId'>): boolean => a.section === b.section && a.sourceId === b.sourceId;
const sameSeries = (a: HealNote, b: Pick<HealNote, 'section' | 'sourceId' | 'key'>): boolean => sameSource(a, b) && a.key === b.key;

/**
 * The list with `n` added. A source has one down/back line (the newest replaces the older, and its open site-check
 * note goes when it is back); a series has one unmatched line.
 */
export function addNote(list: readonly HealNote[], n: HealNote): HealNote[] {
  let rest = [...list];
  if (n.kind === 'hidden' || n.kind === 'back') rest = rest.filter((x) => !((x.kind === 'hidden' || x.kind === 'back') && sameSource(x, n)));
  if (n.kind === 'back') rest = rest.map((x) => (x.kind === 'check' && sameSource(x, n) && !x.done ? { ...x, done: true } : x));
  if (n.kind === 'check') rest = rest.filter((x) => !(x.kind === 'check' && sameSource(x, n)));
  if (n.kind === 'unmatched' || n.kind === 'moved') rest = rest.filter((x) => !(x.kind === 'unmatched' && sameSeries(x, n)));
  return [n, ...rest].sort((a, b) => b.at - a.at).slice(0, MAX_NOTES);
}

/** After Undo: the moved note becomes "moved back" (no second Undo). */
export function markUndone(list: readonly HealNote[], id: string, now: number): HealNote[] {
  return list.map((x) => {
    if (x.id !== id || x.kind !== 'moved') return x;
    const { undo: _u, to: _t, ...rest } = x;
    return { ...rest, kind: 'undone', at: now };
  });
}

export function markDone(list: readonly HealNote[], id: string): HealNote[] {
  return list.map((x) => (x.id === id ? { ...x, done: true } : x));
}

/** Notes newer than `seenAt` (the Settings row's count). */
export function unseenCount(list: readonly HealNote[], seenAt: number): number {
  return list.filter((n) => n.at > seenAt).length;
}

let seq = 0;
export function noteId(now: number): string {
  return `${now.toString(36)}-${(seq++).toString(36)}`;
}
