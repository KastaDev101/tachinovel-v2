/**
 * When the core asks for a private web update (Ota.checkPrivate: the paired home server first, vault-source.ts, then
 * the owner's PC, lan.ts): soon after a launch, at every return to the app, and every LAN_POLL_MS while the app is on
 * screen (LAN_RETRY_MS after a failure: away from home, PC off). Never while the app is in the background. A check is
 * one small request per source (4 s timeout, silent on failure; a home server that didn't answer is skipped for a
 * while, Ota's backoff). Pairing or unpairing the home server takes effect at the next check by itself.
 *
 * When an update is staged and newer than what runs, the UI hears `ota.ready` once per return to the app
 * ({id, version, build, auto}): `auto` = it arrived within AUTO_WINDOW_MS of the launch or the return to the app and no
 * download queue is busy, so the UI may switch to it right away (src/ui/native/ota-ui.ts checks narration too);
 * otherwise it shows a small "Update now" banner.
 */
import type { Ota } from './ota.ts';
import { LAN_POLL_MS, LAN_RETRY_MS } from './lan.ts';

/** An update that lands this soon after a launch or a return to the app may be switched in at once. */
export const AUTO_WINDOW_MS = 10_000;
/** The first check after a launch (the UI is up by then). */
export const LAUNCH_DELAY_MS = 1_500;

export interface LanPollerDeps {
  ota: Pick<Ota, 'privateConfigured' | 'checkPrivate' | 'pending'>;
  timers: { set(ms: number, cb: () => void): number; clear(id: number): void };
  inForeground(): boolean;
  busy(): boolean;
  now(): number;
  emit(event: 'ota.ready', payload: { id: string; version: string; build: string; auto: boolean }): void;
}

export interface LanPoller {
  /** At launch (UI launches only). */
  start(): void;
  /** The app came back on screen. */
  foreground(): void;
  /** The source was set or switched off: check now (or stop). */
  changed(): void;
  /** Check now; resolves after the check (and the `ota.ready` it may send). */
  tick(): Promise<void>;
}

export function createLanPoller(d: LanPollerDeps): LanPoller {
  let timer: number | null = null;
  let since = d.now();
  let announced: string | null = null;
  let running: Promise<void> | null = null;

  const schedule = (ms: number): void => {
    if (timer !== null) d.timers.clear(timer);
    timer = d.timers.set(ms, () => {
      timer = null;
      void tick();
    });
  };

  const announce = (): void => {
    const p = d.ota.pending();
    if (!p || announced === p.id) return;
    announced = p.id;
    d.emit('ota.ready', { id: p.id, version: p.version, build: p.build, auto: d.now() - since <= AUTO_WINDOW_MS && !d.busy() });
  };

  const tick = (): Promise<void> => {
    running ??= (async () => {
      if (!d.ota.privateConfigured || !d.inForeground()) return;
      const r = await d.ota.checkPrivate({ now: d.now() }).catch(() => ({ status: 'error' as const }));
      announce();
      // Still configured and on screen: the next check (a failure waits longer; a return to the app checks at once).
      if (d.ota.privateConfigured && d.inForeground()) schedule(r.status === 'error' ? LAN_RETRY_MS : LAN_POLL_MS);
    })().finally(() => {
      running = null;
    });
    return running;
  };

  return {
    start() {
      since = d.now();
      schedule(LAUNCH_DELAY_MS);
    },
    foreground() {
      since = d.now();
      announced = null;
      schedule(0);
    },
    changed() {
      announced = null;
      schedule(0);
    },
    tick,
  };
}
