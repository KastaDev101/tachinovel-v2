/**
 * "App signing expires soon" (personal sideload): a free AltStore signing lasts 7 days, and when it runs out iOS won't
 * open the app. Two sources of the date:
 *  - this install's own profile (`__native.appSigning`, AppSigning.swift: embedded.mobileprovision's ExpirationDate);
 *  - the home server's AltServer renewer, `GET /v1/altserver/status` → {ok, state, lastRefresh, expiresAt, daysLeft,
 *    checkedAt}, asked through the paired vault client (src/core/vault/shim.ts altserverStatus): the same per-device
 *    token, sent only to the paired server, never logged.
 * The server is ignored when it says `setup_needed`, doesn't answer, or this iPhone isn't paired. Otherwise the later of
 * the two dates wins (the server renewed: the new install's profile counts from then), and `state: ok` means it renews
 * on its own (Settings › About says so; the 2-day banner stays away, the last-12-hours one still shows).
 *
 * Calls (the UI's src/ui/native/signing-ui.ts):
 *   app.signing       → SigningInfo (and the one reminder notification a day before, scheduled or cancelled to match)
 *   app.openAltStore  → opens AltStore (altstore://), {opened}
 */
import type { NativeHost } from './native-api.ts';

export const HOUR_MS = 3_600_000;
/** The banner shows from 2 days left; under 12 hours (or past the date) it turns urgent. */
export const SOON_MS = 48 * HOUR_MS;
export const URGENT_MS = 12 * HOUR_MS;
/** The reminder notification fires a day before the date. */
export const REMINDER_LEAD_MS = 24 * HOUR_MS;
/** A server answer is reused this long (launch and every return to the app ask). */
export const SERVER_REUSE_MS = 10 * 60_000;

export interface SigningInfo {
  /** Epoch ms when the app stops opening; null = unknown (no profile and no server): nothing is shown. */
  expiresAt: number | null;
  /** Where that date came from. */
  source: 'app' | 'server' | null;
  /** The home server renews the signing on its own (state ok). */
  renews: boolean;
  /** This app build opens altstore:// (the banner's Open AltStore button). */
  canOpenAltStore: boolean;
}

export type SigningLevel = 'none' | 'soon' | 'urgent' | 'expired';

const time = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null;
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) && t > 0 ? t : null;
};

/** AppSigning.swift's JSON; null for '' (no profile), junk or a missing date. */
export function parseNativeSigning(json: string | null | undefined): { expiresAt: number } | null {
  if (!json) return null;
  try {
    const expiresAt = time((JSON.parse(json) as { expiresAt?: unknown } | null)?.expiresAt);
    return expiresAt === null ? null : { expiresAt };
  } catch {
    return null;
  }
}

/** The server's status, or null when it must be ignored (setup_needed, not an object). */
export function parseServerStatus(body: unknown): { expiresAt: number | null; renews: boolean } | null {
  if (!body || typeof body !== 'object') return null;
  const o = body as { ok?: unknown; state?: unknown; expiresAt?: unknown };
  if (typeof o.state !== 'string' || o.state === 'setup_needed') return null;
  return { expiresAt: time(o.expiresAt), renews: o.ok === true && o.state === 'ok' };
}

export function combineSigning(native: { expiresAt: number } | null, server: { expiresAt: number | null; renews: boolean } | null): Omit<SigningInfo, 'canOpenAltStore'> {
  const s = server?.expiresAt ?? null;
  const n = native?.expiresAt ?? null;
  const fromServer = s !== null && (n === null || s > n);
  return { expiresAt: fromServer ? s : n, source: fromServer ? 'server' : n !== null ? 'app' : null, renews: server?.renews === true };
}

export function signingLevel(info: Pick<SigningInfo, 'expiresAt' | 'renews'> | null, now: number): SigningLevel {
  if (!info || info.expiresAt === null) return 'none';
  const left = info.expiresAt - now;
  if (left <= 0) return 'expired';
  if (left < URGENT_MS) return 'urgent';
  // Renewing on its own: no 2-day nagging (the server refreshes well before); under 12 hours it evidently didn't.
  return left <= SOON_MS && !info.renews ? 'soon' : 'none';
}

/** The reminder notification for `info` (JSON for signingReminder), '' = none (renews on its own, unknown, too late). */
export function reminderFor(info: Pick<SigningInfo, 'expiresAt' | 'renews'>, now: number): string {
  if (info.expiresAt === null || info.renews) return '';
  const at = info.expiresAt - REMINDER_LEAD_MS;
  if (at <= now) return '';
  return JSON.stringify({ at, title: 'TachiNovel needs a refresh', body: 'Refresh it in AltStore within a day, or it won’t open.' });
}

export interface SigningDeps {
  host: Pick<NativeHost, 'appSigning' | 'signingReminder' | 'ui'>;
  /** The home server's AltServer status body; null = not paired or no answer (personal flavor; null in the store one). */
  server: (() => Promise<unknown>) | null;
  now(): number;
}

export function createSigningCalls(d: SigningDeps): Record<string, (args: never) => Promise<unknown>> {
  let kept: { at: number; body: unknown } | null = null;
  let lastReminder: string | null = null;
  const serverStatus = async (): Promise<unknown> => {
    if (!d.server) return null;
    if (kept && d.now() - kept.at < SERVER_REUSE_MS) return kept.body;
    const body = await d.server().catch(() => null);
    // Only answers are reused: a server that was down is asked again next time.
    kept = body ? { at: d.now(), body } : null;
    return body;
  };
  const canOpen = (): boolean => typeof d.host.appSigning === 'function';
  return {
    'app.signing': async (): Promise<SigningInfo> => {
      const native = typeof d.host.appSigning === 'function' ? parseNativeSigning(d.host.appSigning()) : null;
      const info: SigningInfo = { ...combineSigning(native, parseServerStatus(await serverStatus())), canOpenAltStore: canOpen() };
      const reminder = reminderFor(info, d.now());
      if (reminder !== lastReminder && typeof d.host.signingReminder === 'function') {
        lastReminder = reminder;
        d.host.signingReminder(reminder);
      }
      return info;
    },
    'app.openAltStore': (): Promise<{ opened: boolean }> => {
      if (!canOpen()) return Promise.resolve({ opened: false });
      d.host.ui.openUrl('altstore://');
      return Promise.resolve({ opened: true });
    },
  };
}
