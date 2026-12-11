/**
 * Settings › Developer › Live Reload (personal flavor): the app's web UI and core JS come from the PC over home Wi-Fi
 * (`npm run dev:phone`, tools/dev-phone.ts), so a code change shows here in seconds without a CI build. Native side:
 * LiveReloadPlugin.swift / LiveReload.swift (download, checks, the LIVE badge, reloads). This screen only saves the
 * switch, the PC address and the pairing code, and says what is running. Scanning the PC's QR code with the Camera
 * fills both in too (tachinovel://live?…).
 */
import { registerPlugin } from '@capacitor/core';
import { displayToken, formatLiveHost, isValidToken, LIVE_DEFAULT_PORT, normalizeToken, parseLiveHost } from './live-reload-policy.ts';
import { esc, panel, switchInput, toast } from './panel.ts';

export interface LiveReloadState {
  available: boolean;
  on: boolean;
  host: string;
  /** A valid pairing code is saved (the code itself never comes back to the page). */
  codeSet: boolean;
  /** The app runs a PC build right now. */
  active: boolean;
  build: string | null;
  builtAt: string | null;
  problem: string | null;
  reachable: boolean;
  /** configure() after Connect: the build that will run. */
  connected?: string;
}

export interface LiveReloadPlugin {
  state(): Promise<LiveReloadState>;
  /** Saves; on → downloads the PC's build and then reloads the app from it; off → back to the app's own copy. */
  configure(opts: { on: boolean; host?: string; code?: string }): Promise<LiveReloadState>;
}

export const LiveReload = registerPlugin<LiveReloadPlugin>('LiveReload');

/** What typed into the two fields would send, or why it can't be sent yet. */
export function checkLiveForm(hostText: string, codeText: string, codeSaved: boolean): { host: string; code: string } | { error: string } {
  const host = parseLiveHost(hostText);
  if (!host) return { error: hostText.trim() ? 'That isn’t a home-network address (192.168.x.x, 10.x.x.x or 172.16–31.x.x).' : 'Type the PC address that npm run dev:phone shows.' };
  const code = normalizeToken(codeText);
  if (!code && codeSaved) return { host: formatLiveHost(host), code: '' };
  if (!isValidToken(code)) return { error: 'The pairing code is 8 letters and digits, as the PC shows it.' };
  return { host: formatLiveHost(host), code };
}

/** One line under the switch. */
export function liveStatusLine(s: LiveReloadState): string {
  if (s.active) return `Running PC build ${s.build ?? '?'} from ${s.host}${s.reachable ? '' : ' (PC offline: keeps this build)'}.`;
  if (s.problem) return s.problem;
  return s.on ? 'On: the next launch loads from the PC.' : 'Off: the app runs its own copy.';
}

export function openLiveReloadScreen(): void {
  const p = panel('Live Reload', 'screen-live-reload');
  let state: LiveReloadState | null = null;
  let busy = false;
  let error = '';

  const render = (): void => {
    if (!state) {
      p.body.innerHTML = '<div class="card"><div class="row"><span class="main sub">Loading…</span></div></div>';
      return;
    }
    const s = state;
    p.body.innerHTML = `
      <div class="card" data-testid="live-switch">
        <label class="row"><span class="main"><b>Live Reload</b><span class="sub" data-testid="live-status">${esc(liveStatusLine(s))}</span></span>${switchInput('data-act="live-on"', s.on, 'Live Reload', busy)}</label>
      </div>
      <div class="sec">Your PC</div>
      <div class="card"><div class="form">
        <input type="text" data-f="host" value="${esc(s.host)}" placeholder="PC address, e.g. 192.168.1.23:${LIVE_DEFAULT_PORT}" inputmode="decimal" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="PC address" data-testid="live-host">
        <input type="text" data-f="code" value="" placeholder="${s.codeSet ? 'Pairing code (saved; type to change)' : 'Pairing code, e.g. ABCD-EFGH'}" autocapitalize="characters" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="Pairing code" data-testid="live-code">
      </div></div>
      ${error ? `<p class="note" role="alert" data-testid="live-error">${esc(error)}</p>` : ''}
      <button type="button" class="btn" data-act="connect" data-testid="live-connect" ${busy ? 'disabled' : ''}>${busy ? 'Connecting…' : s.active ? 'Reconnect' : 'Connect'}</button>
      <p class="note">On the PC run <b>npm run dev:phone</b>. Scan the QR code it prints with the iPhone Camera, or type its address and pairing code here. Allow Local Network when iOS asks.</p>
      <p class="note">While it runs, a red LIVE badge sits in the bottom corner. A change to the app’s screens reloads the page; a change to its core restarts the core first. Swift changes still need a CI build. Each launch waits up to 2 s for the PC, then runs the app’s own copy: switch this off when the PC is away.</p>`;
  };

  const field = (name: string): string => p.body.querySelector<HTMLInputElement>(`[data-f="${name}"]`)?.value ?? '';

  const load = async (): Promise<void> => {
    state = await LiveReload.state().catch(() => null);
    if (!state) p.body.innerHTML = '<div class="card"><div class="row"><span class="main">Live Reload isn’t available in this build.</span></div></div>';
    else render();
  };

  const send = (on: boolean): void => {
    if (!state || busy) return;
    const form = checkLiveForm(field('host'), field('code'), state.codeSet);
    if (on && 'error' in form) {
      error = form.error;
      return render();
    }
    error = '';
    busy = true;
    render();
    const opts = 'error' in form ? { on } : { on, host: form.host, ...(form.code ? { code: form.code } : {}) };
    void LiveReload.configure(opts)
      .then((next) => {
        state = next;
        if (next.connected) toast(`Connected: loading build ${next.connected} from the PC`);
        else if (!on) toast('Live Reload off');
      })
      .catch((err: unknown) => {
        error = err instanceof Error ? err.message : String(err);
        return LiveReload.state().then((next) => {
          state = next;
        });
      })
      .finally(() => {
        busy = false;
        render();
      });
  };

  p.body.addEventListener('click', (ev) => {
    const el = (ev.target as Element).closest<HTMLElement>('[data-act="connect"]');
    if (el) send(true);
  });
  p.body.addEventListener('change', (ev) => {
    const el = ev.target as HTMLInputElement;
    if (el.dataset.act === 'live-on') send(el.checked);
  });
  p.body.addEventListener('input', (ev) => {
    const el = ev.target as HTMLInputElement;
    // Show the code the way the PC prints it (ABCD-EFGH) as it is typed.
    if (el.dataset.f === 'code') {
      const code = normalizeToken(el.value).slice(0, 8);
      const shown = code.length > 4 ? displayToken(code.padEnd(8, ' ')).trimEnd() : code;
      if (el.value !== shown) el.value = shown;
    }
  });

  render();
  void load();
}
