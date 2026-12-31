/**
 * Settings › Home Server in the built UI (PC shell, personal flavor). The "server" is a made-up in-process answer
 * table for one .ts.net address (no network, no real site): pairing with a pasted link, the status rows, every
 * switch reaching the core's vault settings, the ERO section following Show 18+ Titles, a refused web-update key
 * (401 on /v1/app/ota/manifest.json) shown as one quiet line, and Unpair.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NativeHttpRequest } from '../../src/core/native-api.ts';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';
import type { Route } from '../helpers/native-mock.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const SERVER = 'https://vault-shell.example.ts.net';
const TOKEN = 'tok-shell-0123456789';
let shell: PcShell;
const seen: { method: string; path: string; auth: string }[] = [];

const json = (status: number, body: unknown): Route => ({ status, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

/** The fake home server (the real server's answer shapes, synchronous; tools/vault-mock.ts is the full one). */
function server(req: NativeHttpRequest): Route | undefined {
  if (!req.url.startsWith(`${SERVER}/`)) return undefined;
  const p = req.url.slice(SERVER.length).split('?')[0] ?? '';
  const method = req.method ?? 'GET';
  const auth = req.headers?.Authorization ?? req.headers?.authorization ?? '';
  seen.push({ method, path: p, auth });
  // Web updates from the server (src/core/ota/vault-source.ts): this made-up server refuses them (a revoked key).
  if (p === '/v1/app/ota/manifest.json') return json(401, { error: { code: 'UNAUTHORIZED', message: 'unknown token' } });
  if (method === 'POST' && p === '/v1/pair') return (JSON.parse(req.body ?? '{}') as { code?: string }).code === '424242' ? json(200, { token: TOKEN, scopes: ['main'] }) : json(401, { error: { code: 'UNAUTHORIZED', message: 'pairing code wrong or expired' } });
  if (auth !== `Bearer ${TOKEN}`) return json(401, { error: 'unauthorized' });
  if (p === '/v1/health') return json(200, { ok: true, version: 'shell-1', freeBytes: 500 * 1024 ** 3, capBytes: 2 * 1024 ** 4 });
  if (p === '/v1/progress' && method === 'GET') return json(200, []);
  if (p === '/v1/have') return json(200, { missing: [] });
  if (p === '/v1/phone/queue') return json(200, []);
  if (method === 'PUT' || method === 'POST') return json(200, { ok: true });
  return json(404, { error: 'not found' });
}

const top = () => shell.page.locator('.nav-root > .layer').last();

async function openVault(): Promise<ReturnType<typeof top>> {
  if (await shell.page.locator('.sb-sections.is-off').count()) await shell.page.getByTestId('section-switcher').click();
  await shell.page.getByTestId('section-settings').click();
  await shell.page.getByTestId('settings-vault').click();
  const screen = top().getByTestId('screen-settings-vault');
  await screen.waitFor({ timeout: 10_000 });
  return screen;
}

async function back(): Promise<void> {
  await top().getByTestId('nav-back').first().click();
  await shell.page.waitForTimeout(450);
}

interface Status {
  paired: boolean;
  settings: { upload: boolean; cellular: boolean; keepNext: number; ero: boolean; adult: boolean };
}

describe('Settings › Home Server (PC shell, made-up server)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-vault');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({ wwwDir: www, core: { routes: {}, router: server, answers: [0, 0] } });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('pairs with a pasted link and shows the server, its status and space', async () => {
    const screen = await openVault();
    await screen.getByTestId('vault-link').waitFor({ timeout: 5000 });
    expect(await screen.getByTestId('vault-upload').count()).toBe(0);
    // A link to a public address is refused before anything is sent.
    await screen.getByTestId('vault-link').fill('tachinovel://vault?url=https%3A%2F%2Fexample.com&code=424242');
    await screen.getByTestId('vault-pair').click();
    await screen.getByTestId('vault-error').waitFor({ timeout: 5000 });
    expect(seen.length).toBe(0);
    await screen.getByTestId('vault-link').fill(`tachinovel://vault?url=${encodeURIComponent(SERVER)}&code=424242`);
    await screen.getByTestId('vault-pair').click();
    await screen.getByTestId('vault-server').waitFor({ timeout: 10_000 });
    expect(await screen.getByTestId('vault-server').textContent()).toContain('vault-shell.example.ts.net');
    await expect.poll(async () => screen.getByTestId('vault-reach').textContent(), { timeout: 10_000 }).toContain('Reachable');
    await expect.poll(async () => screen.getByTestId('vault-space').textContent(), { timeout: 10_000 }).toContain('free');
    expect(seen.some((r) => r.path === '/v1/pair')).toBe(true);
    expect(seen.some((r) => r.path === '/v1/health' && r.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it('Sync Now runs a round, and every switch reaches the core', async () => {
    const screen = top().getByTestId('screen-settings-vault');
    const before = seen.length;
    await screen.getByTestId('vault-sync').click();
    await expect.poll(() => seen.slice(before).some((r) => r.path === '/v1/library'), { timeout: 10_000 }).toBe(true);
    await expect.poll(async () => screen.getByTestId('vault-last-sync').textContent(), { timeout: 10_000 }).not.toContain('Never');

    await screen.getByTestId('vault-cellular').locator('input').click();
    await expect.poll(async () => (await shell.core.call<Status>('vault.status')).settings.cellular, { timeout: 5000 }).toBe(true);
    await screen.getByTestId('vault-upload').locator('input').click();
    await expect.poll(async () => (await shell.core.call<Status>('vault.status')).settings.upload, { timeout: 5000 }).toBe(false);
    await screen.getByTestId('vault-keep').locator('select').selectOption('5');
    await expect.poll(async () => (await shell.core.call<Status>('vault.status')).settings.keepNext, { timeout: 5000 }).toBe(5);
    await screen.getByTestId('vault-ero').locator('input').click();
    await expect.poll(async () => (await shell.core.call<Status>('vault.status')).settings.ero, { timeout: 5000 }).toBe(true);

    // Reopened: the screen shows what the core keeps.
    await back();
    const again = await openVault();
    await again.getByTestId('vault-cellular').waitFor({ timeout: 5000 });
    expect(await again.getByTestId('vault-cellular').locator('input').isChecked()).toBe(true);
    expect(await again.getByTestId('vault-upload').locator('input').isChecked()).toBe(false);
  });

  it('ERO is offered only while Show 18+ Titles is on, and the core hears the switch', async () => {
    await back();
    await shell.page.evaluate(() => {
      const k = 'tachinovel.v2.manga.prefs';
      const v = JSON.parse(localStorage.getItem(k) ?? '{}') as Record<string, unknown>;
      localStorage.setItem(k, JSON.stringify({ ...v, adult: false }));
    });
    const screen = await openVault();
    await screen.getByTestId('vault-upload').waitFor({ timeout: 5000 });
    expect(await screen.getByTestId('vault-ero').count()).toBe(0);
    await expect.poll(async () => (await shell.core.call<Status>('vault.status')).settings.adult, { timeout: 5000 }).toBe(false);
  });

  it('a refused web-update key shows one quiet line under Server', async () => {
    // Pairing started the update check by itself (the token went with it, to this server only).
    await expect.poll(async () => (await shell.core.call<{ vault?: { refused?: boolean } }>('ota.status')).vault?.refused, { timeout: 15_000 }).toBe(true);
    expect(seen.some((r) => r.path === '/v1/app/ota/manifest.json' && r.auth === `Bearer ${TOKEN}`)).toBe(true);
    await back();
    const screen = await openVault();
    const line = screen.getByTestId('vault-ota-ended');
    await line.waitFor({ timeout: 5000 });
    expect(await line.textContent()).toBe('Pairing ended. Pair again to get updates from the server.');
    expect(await screen.textContent()).not.toContain(TOKEN);
  });

  it('Unpair forgets the server (after the confirm)', async () => {
    const screen = top().getByTestId('screen-settings-vault');
    await screen.getByTestId('vault-unpair').click();
    await screen.getByTestId('vault-link').waitFor({ timeout: 10_000 });
    expect((await shell.core.call<Status>('vault.status')).paired).toBe(false);
    // Never sent anywhere but the server itself.
    expect(seen.every((r) => r.auth === '' || r.auth === `Bearer ${TOKEN}`)).toBe(true);
  });
});
