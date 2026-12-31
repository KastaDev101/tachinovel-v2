/**
 * Web updates in the UI (personal flavor):
 * - More › About › "App Update" (the row comes from tools/v1-ota.ts): which web bundle runs (the app's own, or a web
 *   update), whether private updates from the PC are on, and a check for a newer one (core `ota.check`, which downloads
 *   and verifies it). A staged update offers "Update Now" (core `ota.apply`: the app switches to it without a relaunch
 *   where the native side can, src/core/ota/ota.ts), else "Restart Now" (the app closes; it opens on the update).
 *   With private updates on, the row also offers "Turn Off Private Updates" (the PC source; the home server's follows
 *   its pairing, Settings › Home Server). The row says where the last update came from: "Updates: Home Server" or
 *   "Updates: This PC" (core `ota.status` lastSource).
 * - The core's `ota.ready` (src/core/ota/lan-poller.ts): an update from the PC is staged. Right after a launch or a
 *   return to the app (`auto`) and while nothing plays, the app switches to it at once; otherwise a small banner at the
 *   bottom says so with "Update Now" (it never blocks the screen; × closes it).
 */
import { signal } from '@preact/signals';
import { sharedClient } from '../capacitor-client.ts';
import { Narration } from './narration.ts';

interface Staged {
  id: string;
  version: string;
  build?: string;
  builtAt: string;
  source?: 'github' | 'lan' | 'vault';
}

interface OtaStatus {
  configured: boolean;
  running: { source: 'embedded' | 'ota'; id: string | null; version: string; builtAt: string };
  active: Staged | null;
  pending?: Staged | null;
  lastError: string | null;
  lan?: { on: boolean; pc: string | null };
  vault?: { on: boolean; refused: boolean };
  lastSource?: 'github' | 'lan' | 'vault' | null;
  canApplyNow?: boolean;
}

interface CheckResult {
  status: 'up-to-date' | 'staged' | 'not-configured' | 'error';
  message: string;
}

interface ApplyResult {
  switching: boolean;
  message: string;
}

interface ReadyEvent {
  id: string;
  version: string;
  build: string;
  auto: boolean;
}

interface OtaGlobal {
  label: ReturnType<typeof signal<string>>;
  check(): void;
}

declare global {
  /** Read by v1's About screen, patched at build time (tools/v1-ota.ts). */
  var __TN_OTA__: OtaGlobal | undefined;
}

/** v2 core methods aren't in v1's typed bridge. */
type Call = (method: string, args?: unknown) => Promise<unknown>;

/** The staged update when it is newer than what runs (older cores don't send `pending`). */
export function pendingOf(s: OtaStatus | null): Staged | null {
  if (!s) return null;
  if (s.pending !== undefined) return s.pending;
  const a = s.active;
  return a && a.id !== s.running.id && Date.parse(a.builtAt) > Date.parse(s.running.builtAt) ? a : null;
}

/** Where the last web update came from, for the App Update row ('' when not a private source). */
export function sourceFor(s: OtaStatus | null): string {
  const from = s ? (s.lastSource ?? s.active?.source) : undefined;
  if (from === 'vault') return 'Updates: Home Server';
  if (from === 'lan') return 'Updates: This PC';
  return '';
}

export function labelFor(s: OtaStatus | null): string {
  if (!s) return '';
  const running = `${s.running.version}${s.running.source === 'ota' ? ' (web update)' : ''}`;
  const p = pendingOf(s);
  const from = sourceFor(s);
  const lan = from ? ` · ${from}` : s.lan?.on || s.vault?.on ? ' · private updates on' : '';
  return p ? `${running} · ${p.version} ready${lan}` : `${running}${lan}`;
}

/** Whether something plays that a switch (core restart + page reload) would interrupt. */
async function narrationBusy(): Promise<boolean> {
  try {
    const s = await Narration.state();
    return s.status === 'playing' || s.status === 'loading';
  } catch {
    return false;
  }
}

/** A video plays in the page (ERO player, reels). */
function videoPlaying(): boolean {
  return [...document.querySelectorAll('video')].some((v) => !v.paused && !v.ended);
}

const BANNER_ID = 'tn-ota-banner';

function removeBanner(): void {
  document.getElementById(BANNER_ID)?.remove();
}

/** The small "update ready" banner above the tab bar; never modal, × closes it. */
function showBanner(text: string, onUpdate: () => void): void {
  removeBanner();
  const bar = document.createElement('div');
  bar.id = BANNER_ID;
  bar.setAttribute('role', 'status');
  bar.dataset.testid = 'ota-banner';
  Object.assign(bar.style, {
    position: 'fixed',
    left: '12px',
    right: '12px',
    bottom: 'calc(env(safe-area-inset-bottom, 0px) + 84px)',
    zIndex: '9000',
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    padding: '10px 10px 10px 14px',
    borderRadius: '14px',
    background: 'rgba(28, 28, 32, 0.94)',
    color: '#fff',
    font: '600 14px -apple-system, system-ui, sans-serif',
    boxShadow: '0 6px 24px rgba(0, 0, 0, 0.35)',
    WebkitBackdropFilter: 'blur(12px)',
  });
  const label = document.createElement('span');
  label.textContent = text;
  label.style.flex = '1';
  const update = document.createElement('button');
  update.type = 'button';
  update.textContent = 'Update Now';
  update.dataset.testid = 'ota-banner-update';
  Object.assign(update.style, { border: '0', borderRadius: '10px', padding: '8px 12px', background: '#a8b4ff', color: '#111', font: 'inherit' });
  update.addEventListener('click', () => {
    removeBanner();
    onUpdate();
  });
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '×';
  close.setAttribute('aria-label', 'Later');
  close.dataset.testid = 'ota-banner-close';
  Object.assign(close.style, { border: '0', background: 'transparent', color: '#bbb', font: '400 22px -apple-system, system-ui', padding: '0 6px' });
  close.addEventListener('click', removeBanner);
  bar.append(label, update, close);
  document.body.append(bar);
}

export function installOtaUi(): void {
  const client = sharedClient() as unknown as { call: Call; on?: (event: string, fn: (p: unknown) => void) => () => void };
  const label = signal('');
  let status: OtaStatus | null = null;
  const refresh = (): Promise<void> =>
    client
      .call('ota.status')
      .then((s) => {
        status = s as OtaStatus | null;
        label.value = labelFor(status);
      })
      .catch(() => undefined);

  const alert = (title: string, message: string, actions: string[]): Promise<number> =>
    client
      .call('native.alert', { title, message, actions: actions.map((t) => ({ title: t })) })
      .then((r) => (r as { index?: number } | null)?.index ?? -1)
      .catch(() => -1);

  /** Update Now: switch without a relaunch, or (older app builds) offer Restart Now. */
  const applyNow = async (): Promise<void> => {
    const r = (await client.call('ota.apply').catch(() => null)) as ApplyResult | null;
    if (r?.switching) return; // the core restarts and the page reloads from the update
    const pick = await alert('Update Ready', `${r?.message ?? 'The update applies when TachiNovel next starts.'}\n\nRestart now: the app closes, then tap its icon to open the new version.`, [
      'Restart Now',
      'Later',
    ]);
    if (pick === 0) await client.call('ota.restart').catch(() => undefined);
  };

  const offer = (version: string): void => showBanner(`Version ${version} is ready`, () => void applyNow());

  client.on?.('ota.ready', (p) => {
    const e = (typeof p === 'string' ? JSON.parse(p) : p) as ReadyEvent | null;
    if (!e) return;
    void refresh();
    void (async () => {
      if (e.auto && !videoPlaying() && !(await narrationBusy())) return applyNow();
      offer(e.version);
    })();
  });

  let busy = false;
  globalThis.__TN_OTA__ = {
    label,
    check() {
      if (busy) return;
      busy = true;
      label.value = 'Checking…';
      void (async () => {
        const res = (await client.call('ota.check', { force: true }).catch((err: unknown) => ({
          status: 'error',
          message: err instanceof Error ? err.message : String(err),
        }))) as CheckResult;
        await refresh();
        const p = pendingOf(status);
        const lanOn = status?.lan?.on === true;
        const offLabel = 'Turn Off Private Updates';
        if (res.status === 'staged' || p) {
          const pick = await alert('Update Ready', `Version ${p?.version ?? ''} is ready.`, ['Update Now', ...(lanOn ? [offLabel] : []), 'Later']);
          if (pick === 0) await applyNow();
          else if (lanOn && pick === 1) await client.call('ota.lan', { on: false }).catch(() => undefined);
          return;
        }
        const title = res.status === 'error' ? 'Couldn’t Check' : 'App Update';
        const vaultOn = status?.vault?.on === true;
        const pc = `your PC (${status?.lan?.pc ?? ''})`;
        const where = vaultOn
          ? `\n\nPrivate updates come from your home server${lanOn ? `, or ${pc} when the server can’t be reached` : ''}.`
          : lanOn
            ? `\n\nPrivate updates from ${pc} are on.`
            : '';
        const pick = await alert(title, `${res.message}${where}`, lanOn ? ['OK', offLabel] : ['OK']);
        if (lanOn && pick === 1) await client.call('ota.lan', { on: false }).catch(() => undefined);
      })().finally(() => {
        busy = false;
        void refresh();
      });
    },
  };
  // An update staged before this page loaded (a check while the page reloaded, or GitHub's): the banner, not a switch.
  void refresh().then(() => {
    const p = pendingOf(status);
    if (p && status?.canApplyNow) offer(p.version);
  });
}
