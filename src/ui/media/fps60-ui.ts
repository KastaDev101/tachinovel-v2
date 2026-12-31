/**
 * ERO › Downloads, Save Videos at 60 fps (the work is the core's: src/core/media/fps60.ts):
 *  - "Upgrade 12 videos to 60 fps": queues every downloaded video under 50 fps that isn't in line yet;
 *  - the status line while jobs run or wait ("Making 60 fps copies: 3 left · waits for the charger");
 *  - "Upgrade to 60 fps" in a tile's long-press sheet (downloads-ui.ts tileSheet).
 * The line updates from the core's 'media.fps60' event. Builds without the copy maker say they need the next build.
 */
import { callCore } from '../capacitor-client.ts';
import { onCoreEvent } from '../core-events.ts';
import { esc } from '../native/panel.ts';
import type { Fps60Status, Fps60Wait } from '../../core/media/fps60.ts';

/** Videos under this go in with "Upgrade to 60 fps" (fps60.ts UPGRADE_BELOW). */
const BELOW = 50;

interface Slow {
  id: string;
  files: readonly { name: string; kind: 'photo' | 'video'; fps?: number }[];
}

/** The downloaded videos under 50 fps (measured) that aren't in the 60 fps line yet. */
export function upgradable(list: readonly Slow[], status: Pick<Fps60Status, 'queued'> | null): { id: string; name: string }[] {
  const queued = new Set(status?.queued ?? []);
  const out: { id: string; name: string }[] = [];
  for (const d of list) for (const f of d.files) if (f.kind === 'video' && typeof f.fps === 'number' && f.fps > 0 && f.fps < BELOW && !queued.has(`${d.id}/${f.name}`)) out.push({ id: d.id, name: f.name });
  return out;
}

const WAITS: Record<Fps60Wait, string> = {
  charger: 'waits for the charger',
  heat: 'waits for the phone to cool down',
  paused: 'goes on while the app is open',
  busy: 'waits for the phone',
  wifi: 'waits for Wi-Fi',
  download: 'waits for its download to finish',
  crashed: 'stopped until the next app build (it closed the app 3 times)',
};

/**
 * "Making 60 fps copies: 3 left · waits for the charger", or null when nothing is in line. The automatic recheck
 * (core media/fps60-auto.ts) shows only while it downloads a replacement ("Upgrading a saved video to 60 fps, 40 %");
 * its look at the site is quiet.
 */
export function fps60Line(s: Fps60Status | null): string | null {
  if (!s) return null;
  const left = s.waiting + (s.running ? 1 : 0);
  if (!left) return s.rechecking?.step === 'download' ? `Upgrading a saved video to 60 fps, ${Math.round(s.rechecking.done * 100)} %` : null;
  const head = `Making 60 fps copies: ${left} left`;
  const r = s.running;
  if (r) {
    const pct = `${Math.round(r.done * 100)} %`;
    const what = r.step === 'check' ? 'checking the site for a 60 fps copy' : r.step === 'download' ? `downloading the site’s 60 fps copy, ${pct}` : `making the copy, ${pct}`;
    return `${head} · ${what}`;
  }
  return s.wait ? `${head} · ${WAITS[s.wait]}` : head;
}

/** Settings › ERO › Upgrade Saved Videos to 60 fps Automatically: what it does, until it has upgraded one. */
export const AUTO60_NOTE = 'Rechecks slower saved videos on Wi-Fi while the app is open and swaps in the site’s 60 fps copy';

/** The switch row's quiet summary: "Upgraded 3 saved videos to 60 fps", or what it does before the first one. */
export function autoUpgradeLine(s: Pick<Fps60Status, 'auto'> | null): string {
  const n = s?.auto?.upgraded ?? 0;
  return n > 0 ? `Upgraded ${n} saved video${n === 1 ? '' : 's'} to 60 fps` : AUTO60_NOTE;
}

/** "Upgrade 12 videos to 60 fps". */
export const upgradeLabel = (n: number): string => `Upgrade ${n} video${n === 1 ? '' : 's'} to 60 fps`;

/** The block above the grid: the Upgrade button, the status line, or why this phone can't (empty when nothing to say). */
export function fps60BlockHtml(list: readonly Slow[], s: Fps60Status | null): string {
  const todo = upgradable(list, s);
  const line = fps60Line(s);
  const can = !!s && s.available && s.supported;
  if (!can) return todo.length && s?.why ? `<p class="tn-m-f60note" data-f60-why>${esc(s.why)}</p>` : '';
  const btn = todo.length ? `<button type="button" class="btn tap" data-f60-all data-testid="dl-upgrade60">${esc(upgradeLabel(todo.length))}</button>` : '';
  const status = line ? `<p class="tn-m-f60note" data-f60-line>${esc(line)}</p>` : '';
  return btn || status ? `<div class="tn-m-f60">${btn}${status}</div>` : '';
}

let last: Fps60Status | null = null;
const watchers = new Set<(s: Fps60Status | null) => void>();
let listening = false;

/** The last 60 fps status (asked once, then kept current by the core's events). */
export async function fps60Status(): Promise<Fps60Status | null> {
  if (!listening) {
    listening = true;
    onCoreEvent('media.fps60', (p) => {
      last = p as unknown as Fps60Status;
      for (const w of watchers) w(last);
    });
  }
  last = await callCore<Fps60Status | null>('media.fps60Status').catch(() => last);
  return last;
}

/** Calls `fn` on every status change until the returned function is called. */
export function watchFps60(fn: (s: Fps60Status | null) => void): () => void {
  watchers.add(fn);
  return () => watchers.delete(fn);
}

/** Queues videos for 60 fps copies; answers how many joined the line. */
export async function queueFps60(items: { id: string; name: string }[]): Promise<number> {
  const r = await callCore<{ queued: number; status: Fps60Status }>('media.fps60Queue', { items });
  last = r.status;
  for (const w of watchers) w(last);
  return r.queued;
}
