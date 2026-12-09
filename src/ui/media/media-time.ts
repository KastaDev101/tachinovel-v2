/** Browse › Galleries' pure helpers (no DOM, no Capacitor): unit-tested on the PC. */

/** "1:02:03" / "4:05". */
export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

/** Where to start a video: the saved point, unless it is within the last 15 s or 98 % (finished → from the start). */
export function resumeAt(position: number | undefined, duration: number | undefined): number {
  if (!position || position < 5) return 0;
  if (duration && (position > duration - 15 || position / duration > 0.98)) return 0;
  return position;
}

/** A preview starts a quarter in (past intros), but never in the last 10 s. */
export function peekStart(duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return Math.max(0, Math.min(duration * 0.25, duration - 10));
}

/** Short relative date for a post's meta line. */
export function shortDate(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const days = Math.floor((now - t) / 86_400_000);
  if (days < 1) return 'Today';
  if (days < 2) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
