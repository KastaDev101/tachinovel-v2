/**
 * App signing ("TachiNovel needs a refresh in AltStore"): the expiry rules (src/core/signing.ts), the banner's and
 * About's words and "hidden for today" (src/ui/native/signing-text.ts), and the BUILT core end to end in the Node mock
 * with a made-up home server (one .ts.net address answered in-process: no network, never the real homelab).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  combineSigning,
  createSigningCalls,
  HOUR_MS,
  parseNativeSigning,
  parseServerStatus,
  reminderFor,
  SERVER_REUSE_MS,
  signingLevel,
  type SigningInfo,
} from '../src/core/signing.ts';
import type { NativeHttpRequest } from '../src/core/native-api.ts';
import { aboutLabel, bannerText, dismissMark, isDismissed } from '../src/ui/native/signing-text.ts';
import { buildAll } from '../tools/build.ts';
import { type CoreHarness, type Route, startCoreInVm } from './helpers/native-mock.ts';

const root = path.resolve(import.meta.dirname, '..');
const NOW = Date.UTC(2027, 0, 4, 12, 0, 0);
const DAY = 24 * HOUR_MS;
const native = (expiresAt: number): string => JSON.stringify({ expiresAt, createdAt: expiresAt - 7 * DAY });

describe('expiry: the app’s profile and the home server', () => {
  it('reads the native date; no profile, junk or a missing date is null', () => {
    expect(parseNativeSigning(native(NOW + DAY))).toEqual({ expiresAt: NOW + DAY });
    expect(parseNativeSigning('')).toBeNull();
    expect(parseNativeSigning(null)).toBeNull();
    expect(parseNativeSigning('{"createdAt":1}')).toBeNull();
    expect(parseNativeSigning('not json')).toBeNull();
    expect(combineSigning(null, null)).toEqual({ expiresAt: null, source: null, renews: false });
  });

  it('uses the native date when the server is down or not paired (null)', () => {
    expect(combineSigning({ expiresAt: NOW + DAY }, null)).toEqual({ expiresAt: NOW + DAY, source: 'app', renews: false });
  });

  it('trusts the server when it reports a later date (it renewed), the app’s own when the server’s is older', () => {
    const renewed = parseServerStatus({ ok: true, state: 'ok', lastRefresh: '2027-01-04T10:00:00Z', expiresAt: new Date(NOW + 7 * DAY).toISOString(), daysLeft: 7, checkedAt: null });
    expect(combineSigning({ expiresAt: NOW + DAY }, renewed)).toEqual({ expiresAt: NOW + 7 * DAY, source: 'server', renews: true });
    const stale = parseServerStatus({ ok: true, state: 'ok', expiresAt: new Date(NOW - DAY).toISOString() });
    expect(combineSigning({ expiresAt: NOW + DAY }, stale)).toEqual({ expiresAt: NOW + DAY, source: 'app', renews: true });
    // No profile on this build (simulator): the server's date alone.
    expect(combineSigning(null, renewed).source).toBe('server');
  });

  it('ignores the server when it says setup_needed, or sends something that isn’t a status', () => {
    expect(parseServerStatus({ ok: false, state: 'setup_needed', lastRefresh: null, expiresAt: new Date(NOW + 9 * DAY).toISOString(), daysLeft: 9, checkedAt: null })).toBeNull();
    expect(parseServerStatus(null)).toBeNull();
    expect(parseServerStatus('ok')).toBeNull();
    expect(parseServerStatus({ ok: true })).toBeNull();
    // Another state (a failed refresh) still tells the date, but doesn't renew on its own.
    expect(parseServerStatus({ ok: false, state: 'error', expiresAt: null })).toEqual({ expiresAt: null, renews: false });
  });

  it('levels: nothing until 2 days, soon up to 12 hours, urgent under 12 hours, expired past the date', () => {
    const at = (left: number, renews = false): string => signingLevel({ expiresAt: NOW + left, renews }, NOW);
    expect(signingLevel(null, NOW)).toBe('none');
    expect(signingLevel({ expiresAt: null, renews: false }, NOW)).toBe('none');
    expect(at(3 * DAY)).toBe('none');
    expect(at(2 * DAY + 1)).toBe('none');
    expect(at(2 * DAY)).toBe('soon');
    expect(at(13 * HOUR_MS)).toBe('soon');
    expect(at(12 * HOUR_MS)).toBe('soon');
    expect(at(12 * HOUR_MS - 1)).toBe('urgent');
    expect(at(1)).toBe('urgent');
    expect(at(0)).toBe('expired');
    expect(at(-DAY)).toBe('expired');
    // Renewing on its own: no 2-day banner; under 12 hours it evidently didn't, so the urgent one shows.
    expect(at(30 * HOUR_MS, true)).toBe('none');
    expect(at(5 * HOUR_MS, true)).toBe('urgent');
  });

  it('the reminder fires a day before, never when it renews on its own or it is already that late', () => {
    expect(JSON.parse(reminderFor({ expiresAt: NOW + 3 * DAY, renews: false }, NOW)) as { at: number }).toMatchObject({ at: NOW + 2 * DAY, title: 'TachiNovel needs a refresh' });
    expect(reminderFor({ expiresAt: NOW + 3 * DAY, renews: true }, NOW)).toBe('');
    expect(reminderFor({ expiresAt: NOW + 20 * HOUR_MS, renews: false }, NOW)).toBe('');
    expect(reminderFor({ expiresAt: null, renews: false }, NOW)).toBe('');
  });
});

describe('the banner’s and About’s words', () => {
  it('says how long is left in plain words', () => {
    expect(bannerText('soon', NOW + 40 * HOUR_MS, NOW)).toBe('TachiNovel needs a refresh in AltStore within 2 days');
    expect(bannerText('soon', NOW + 20 * HOUR_MS, NOW)).toBe('TachiNovel needs a refresh in AltStore within a day');
    expect(bannerText('urgent', NOW + 5 * HOUR_MS - 60_000, NOW)).toBe('TachiNovel stops opening in 5 hours. Refresh it in AltStore now.');
    expect(bannerText('urgent', NOW + 20 * 60_000, NOW)).toBe('TachiNovel stops opening in 1 hour. Refresh it in AltStore now.');
    expect(bannerText('expired', NOW - 1, NOW)).toBe('TachiNovel’s signing has run out. Refresh it in AltStore now.');
  });

  it('About: the date, and "renews automatically" when the server does it', () => {
    const at = new Date(2027, 0, 6, 2, 14).getTime(); // local time, like the phone shows it
    expect(aboutLabel({ expiresAt: at, renews: true }, NOW)).toBe('Expires Jan 6, 2:14 AM · renews automatically');
    expect(aboutLabel({ expiresAt: at, renews: false }, NOW)).toBe('Expires Jan 6, 2:14 AM');
    expect(aboutLabel({ expiresAt: at, renews: false }, at + 1)).toBe('Expired Jan 6, 2:14 AM');
    expect(aboutLabel({ expiresAt: null, renews: false }, NOW)).toBe('');
    expect(aboutLabel(null, NOW)).toBe('');
  });

  it('× hides it for the rest of the day; a new day or a stronger level shows it again', () => {
    const morning = new Date(2027, 0, 5, 8, 0).getTime();
    const mark = dismissMark('soon', morning);
    expect(isDismissed(mark, 'soon', morning + 10 * HOUR_MS)).toBe(true);
    expect(isDismissed(mark, 'soon', new Date(2027, 0, 6, 0, 5).getTime())).toBe(false);
    expect(isDismissed(mark, 'urgent', morning + HOUR_MS)).toBe(false);
    expect(isDismissed(dismissMark('urgent', morning), 'soon', morning + HOUR_MS)).toBe(true);
    expect(isDismissed(null, 'soon', morning)).toBe(false);
    expect(isDismissed('junk', 'soon', morning)).toBe(false);
    expect(isDismissed(`${mark.split('|')[0]}|bogus`, 'soon', morning)).toBe(false);
  });
});

describe('core calls (fakes)', () => {
  const host = (profile: string | null) => {
    const reminders: string[] = [];
    const opened: string[] = [];
    const h = {
      ...(profile !== null ? { appSigning: () => profile, signingReminder: (j: string) => void reminders.push(j) } : {}),
      ui: { openUrl: (u: string) => void opened.push(u) } as never,
    };
    return { h, reminders, opened };
  };

  it('server down: the native date; answers are reused for a while, failures are asked again', async () => {
    let now = NOW;
    let calls = 0;
    let answer: unknown = null;
    const { h, reminders } = host(native(NOW + 30 * HOUR_MS));
    const c = createSigningCalls({ host: h, server: () => (calls++, answer === 'throw' ? Promise.reject(new Error('down')) : Promise.resolve(answer)), now: () => now });
    const sign = c['app.signing'] as () => Promise<SigningInfo>;
    expect(await sign()).toEqual({ expiresAt: NOW + 30 * HOUR_MS, source: 'app', renews: false, canOpenAltStore: true });
    answer = 'throw';
    expect((await sign()).source).toBe('app');
    expect(calls).toBe(2); // a failure isn't kept
    answer = { ok: true, state: 'ok', expiresAt: new Date(NOW + 7 * DAY).toISOString() };
    expect(await sign()).toMatchObject({ expiresAt: NOW + 7 * DAY, source: 'server', renews: true });
    now += SERVER_REUSE_MS - 1;
    await sign();
    expect(calls).toBe(3);
    now += 2;
    await sign();
    expect(calls).toBe(4);
    // The reminder: scheduled for the native date, then cancelled ('') once the server renews; not resent unchanged.
    expect(reminders).toEqual([reminderFor({ expiresAt: NOW + 30 * HOUR_MS, renews: false }, NOW), '']);
  });

  it('Open AltStore only on builds that open altstore:// (they also have appSigning)', async () => {
    const yes = host('');
    const c = createSigningCalls({ host: yes.h, server: null, now: () => NOW });
    expect(await (c['app.signing'] as () => Promise<SigningInfo>)()).toEqual({ expiresAt: null, source: null, renews: false, canOpenAltStore: true });
    expect(await (c['app.openAltStore'] as () => Promise<unknown>)()).toEqual({ opened: true });
    expect(yes.opened).toEqual(['altstore://']);
    const old = host(null);
    const o = createSigningCalls({ host: old.h, server: null, now: () => NOW });
    expect(await (o['app.signing'] as () => Promise<SigningInfo>)()).toEqual({ expiresAt: null, source: null, renews: false, canOpenAltStore: false });
    expect(await (o['app.openAltStore'] as () => Promise<unknown>)()).toEqual({ opened: false });
    expect(old.opened).toEqual([]);
  });
});

describe('the built core (Node mock, made-up home server)', () => {
  const SERVER = 'https://box.tail1234.ts.net:8445';
  const TOKEN = 'tok-signing-0123456789';
  let www = '';
  let status: Route = { status: 200, body: '{}' };
  const seen: { url: string; auth: string }[] = [];
  const router = (req: NativeHttpRequest): Route => {
    const auth = req.headers?.Authorization ?? '';
    seen.push({ url: req.url, auth });
    if (req.url === `${SERVER}/v1/altserver/status`) return auth === `Bearer ${TOKEN}` ? status : { status: 401, body: '{}' };
    return { status: 404, body: '{"error":"not found"}' };
  };
  const json = (body: unknown): Route => ({ status: 200, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  let core: CoreHarness | null = null;

  const start = (paired: boolean, profile: string): CoreHarness => {
    seen.length = 0;
    const c = startCoreInVm({ wwwDir: www, routes: {}, router, appSigning: () => profile, deferEvaluate: true });
    if (paired) {
      mkdirSync(path.join(c.localAppDir, 'vault'), { recursive: true });
      writeFileSync(path.join(c.localAppDir, 'vault', 'state.json'), JSON.stringify({ version: 1, url: SERVER, token: TOKEN, scopes: ['main'], pairedAt: 1, name: 'test' }));
    }
    c.evaluate();
    core = c;
    return c;
  };

  beforeAll(async () => {
    www = path.join(root, '.cache', 'test-www-signing');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
  }, 180_000);

  afterAll(() => core?.dispose());

  it('paired: asks the paired server with the device token, trusts its newer date, schedules no reminder', async () => {
    const now = Date.now();
    status = json({ ok: true, state: 'ok', lastRefresh: new Date(now).toISOString(), expiresAt: new Date(now + 7 * DAY).toISOString(), daysLeft: 7, checkedAt: new Date(now).toISOString() });
    const c = start(true, native(now + 30 * HOUR_MS));
    const info = await c.call<SigningInfo>('app.signing');
    expect(info).toMatchObject({ source: 'server', renews: true, canOpenAltStore: true });
    expect(Math.abs((info.expiresAt ?? 0) - (now + 7 * DAY))).toBeLessThan(1000);
    const asked = seen.filter((s) => s.url.endsWith('/v1/altserver/status'));
    expect(asked).toEqual([{ url: `${SERVER}/v1/altserver/status`, auth: `Bearer ${TOKEN}` }]);
    // The token only ever goes to the paired server, and never into a log line.
    for (const s of seen) if (s.auth) expect(s.url.startsWith(`${SERVER}/`)).toBe(true);
    expect(c.logs.some((l) => l.line.includes(TOKEN))).toBe(false);
    expect(c.signingReminders).toEqual(['']);
    expect(await c.call('app.openAltStore')).toEqual({ opened: true });
    expect(c.openedUrls).toEqual(['altstore://']);
    c.dispose();
    core = null;
  });

  it('paired but the server says setup_needed: the app’s own date, and the reminder a day before it', async () => {
    const now = Date.now();
    status = json({ ok: false, state: 'setup_needed', lastRefresh: null, expiresAt: null, daysLeft: null, checkedAt: null });
    const c = start(true, native(now + 3 * DAY));
    expect(await c.call<SigningInfo>('app.signing')).toEqual({ expiresAt: now + 3 * DAY, source: 'app', renews: false, canOpenAltStore: true });
    expect(c.signingReminders).toHaveLength(1);
    expect((JSON.parse(c.signingReminders[0] ?? '{}') as { at: number }).at).toBe(now + 2 * DAY);
    c.dispose();
    core = null;
  });

  it('paired but the server fails: the app’s own date', async () => {
    const now = Date.now();
    status = { status: 500, body: '{"error":{"code":"SERVER","message":"boom"}}' };
    const c = start(true, native(now + 30 * HOUR_MS));
    expect(await c.call<SigningInfo>('app.signing')).toMatchObject({ source: 'app', renews: false });
    c.dispose();
    core = null;
  });

  it('not paired: no request at all; no profile: nothing known', async () => {
    const c = start(false, '');
    expect(await c.call<SigningInfo>('app.signing')).toEqual({ expiresAt: null, source: null, renews: false, canOpenAltStore: true });
    expect(seen.filter((s) => s.url.includes('altserver'))).toEqual([]);
    c.dispose();
    core = null;
  });
});
