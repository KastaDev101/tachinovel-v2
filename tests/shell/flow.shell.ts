/**
 * Full stack on the PC: built v1 UI (unchanged) + v2 Capacitor transport + Capacitor's native-bridge.js
 * + the built core in a JSC-like vm. Browse a declarative source → novel → read → "Listen".
 * Screenshots: .cache/shell-shots/*.png
 */
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import type { Route } from '../helpers/native-mock.ts';
import { openAppSettings, type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-shots');
const fx = (n: string): string => readFileSync(path.join(root, 'tests', 'fixtures', 'demo-site', n), 'utf8');
const SITE = 'https://novels.example.test/';
const routes: Record<string, Route> = {
  [`${SITE}popular?page=1`]: { body: fx('popular.html') },
  [`${SITE}popular?page=2`]: { body: '<html><body></body></html>' },
  [`${SITE}latest?page=1`]: { body: fx('popular.html') },
  [`${SITE}novel/alpha`]: { body: fx('novel-alpha.html') },
  [`${SITE}novel/alpha/1`]: { body: fx('chapter-alpha-1.html') },
  [`${SITE}novel/alpha/2`]: { body: '<html><body><div id="content"><p>Chapter 2 - The Hall</p><p>The hall was long and very quiet tonight.</p></div></body></html>' },
};

let shell: PcShell;

const top = () => shell.page.locator('.nav-root > .layer').last();
const waitStack = (n: number) =>
  shell.page.waitForFunction((d) => document.querySelectorAll('.nav-root > .layer').length === d && !document.querySelector('.nav-root.is-animating'), n);

describe('v1 UI in the v2 shell (PC)', () => {
  beforeAll(async () => {
    mkdirSync(shots, { recursive: true });
    const www = path.join(root, '.cache', 'shell-www');
    await buildAll({ flavor: 'store', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      core: { routes, answers: [0, 0, 0, 0] },
      beforeLoad: async (core) => {
        await core.call('sources.install', { code: fx('spec.json') });
      },
      // v1's one-time reader tips overlay (3a25883+) would cover the reader in this test.
      initStorage: { 'tachinovel.tips.reader': '1' },
    });
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('boots through Core.call, shows v1 onboarding on first run, paints the library', async () => {
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    // First run with an empty library: v1 (3a25883+) shows onboarding. Skip it like a user would.
    await shell.page.getByTestId('onboarding').waitFor({ timeout: 5000 });
    await shell.page.screenshot({ path: path.join(shots, '0-onboarding.png') });
    await shell.page.getByTestId('onboarding-skip').click();
    await shell.page.getByTestId('onboarding').waitFor({ state: 'detached', timeout: 5000 });
    await shell.page.screenshot({ path: path.join(shots, '1-library.png') });
    // The launch screen is hidden once the library painted its boot content (not by the 3 s fallback),
    // and the boot timing line reaches the core log (ci/ios-sim-smoke.sh reads it on the simulator).
    await expect.poll(() => shell.pluginCalls.some((c) => c.pluginId === 'SplashScreen' && c.methodName === 'hide'), { timeout: 5000 }).toBe(true);
    type Boot = { bootCall: number | null; content: number | null; splash: number | null; fallback: boolean }; // src/ui/native/boot-timing.ts
    const boot = await shell.page.evaluate(() => (window as unknown as { __tnBoot?: Boot }).__tnBoot);
    expect(boot?.fallback).toBe(false);
    expect(boot?.content).toBeGreaterThan(boot?.bootCall ?? Infinity);
    expect(boot?.splash).toBeGreaterThanOrEqual(boot?.content ?? Infinity);
    await expect
      .poll(() => shell.core.logs.find((l) => l.line.includes('boot: library visible'))?.line ?? '', { timeout: 5000 })
      .toMatch(/boot: library visible \+\d+ms after WebView start, html \+\d+ms, dom ready \+\d+ms, app\.boot call \+\d+ms, launch screen hidden \+\d+ms; nav=\d+ epoch=\d+$/);
  });

  it('browses the declarative source and opens a novel', async () => {
    await shell.page.getByTestId('tab-browse').click();
    await shell.page.getByTestId('source-demo-library').first().click();
    await waitStack(2);
    const card = shell.page.locator('[data-testid="browse-grid"] .grid-hit').first();
    await expect.poll(() => card.getAttribute('aria-label'), { timeout: 15_000 }).toBe('Alpha Story');
    await shell.page.screenshot({ path: path.join(shots, '2-browse.png') });
    await card.click();
    await waitStack(3);
    await expect.poll(() => top().getByTestId('novel-title').textContent(), { timeout: 15_000 }).toBe('Alpha Story');
    await expect.poll(() => top().getByTestId('chapter-row').count()).toBe(3);
    await shell.page.screenshot({ path: path.join(shots, '3-novel.png') });
  });

  it('reads chapter 1 (sanitized, hidden anti-theft line removed) and offers Listen', async () => {
    await top().getByTestId('resume').click();
    await waitStack(4);
    const body = shell.page.locator('[data-testid="reader-chapter"][data-status="ready"] [data-testid="reader-body"]').first();
    await body.waitFor({ timeout: 15_000 });
    const text = (await body.textContent()) ?? '';
    expect(text).toContain('Nobody answered');
    expect(text).not.toContain('stolen');
    await top().getByTestId('reader-listen').waitFor({ state: 'visible', timeout: 5000 });
    await shell.page.screenshot({ path: path.join(shots, '4-reader.png') });
    await top().getByTestId('reader-listen').click();
    await expect.poll(() => shell.pluginCalls.find((c) => c.pluginId === 'Narration' && c.methodName === 'play')?.options).toMatchObject({
      pluginId: 'demo-library',
      novelPath: 'novel/alpha',
      chapterPath: 'novel/alpha/1',
      start: { paragraph: 0 },
    });
    const play = shell.pluginCalls.find((c) => c.pluginId === 'Narration' && c.methodName === 'play');
    const paragraphs = play?.options.paragraphs as { index: number; text: string }[];
    expect(paragraphs.length).toBeGreaterThanOrEqual(4);
    expect(paragraphs.some((p) => p.text.includes('Nobody answered'))).toBe(true);
    // The sentence script for Kokoro/Apple, built from the reader's DOM by the v1 narration front-end.
    const script = play?.options.script as { textHash: string; items: { id: number; paragraph: number; text: string; pauseMs: number }[] };
    expect(script.items.length).toBeGreaterThanOrEqual(4);
    expect(script.items.some((i) => i.text.includes('Nobody answered'))).toBe(true);
    expect(script.items.every((i) => i.paragraph >= 0 && i.paragraph < paragraphs.length && i.pauseMs > 0)).toBe(true);
  });

  it('highlights the sentence Kokoro (or the Apple voice) is speaking', async () => {
    const play = shell.pluginCalls.find((c) => c.pluginId === 'Narration' && c.methodName === 'play');
    const script = play?.options.script as { items: { id: number; block: number; start: number; end: number; hash: number; paragraph: number; text: string }[] };
    const target = script.items.find((i) => i.text.includes('Nobody answered'));
    expect(target).toBeDefined();
    shell.emitPluginEvent('Narration', 'state', { status: 'playing', engine: 'speech', chapterPath: 'novel/alpha/1', chapterName: 'Chapter 1', voice: { kokoroVoice: 'af_heart', kokoroName: 'Heart', source: 'kokoro' } });
    shell.emitPluginEvent('Narration', 'progress', { chapterPath: 'novel/alpha/1', engine: 'speech', source: 'kokoro', segment: target?.id, block: target?.block, start: target?.start, end: target?.end, hash: target?.hash, paragraph: target?.paragraph, sentence: 0 });
    await expect
      .poll(
        () =>
          shell.page.evaluate(() => {
            const h = (CSS as unknown as { highlights?: Map<string, Iterable<Range>> }).highlights?.get('tn-spoken');
            return h ? [...h].map((r) => r.toString()).join('|') : (document.querySelector('.tn-speaking')?.textContent ?? '');
          }),
        { timeout: 5000 },
      )
      .toMatch(/Nobody answered/);
    // For the listener: her backup voice, no engine names or reasons (those need Developer options' voice details).
    await expect.poll(() => shell.page.locator('.tn-player small').textContent(), { timeout: 5000 }).toBe('Backup voice');
    shell.emitPluginEvent('Narration', 'state', { status: 'playing', engine: 'speech', voice: { kokoroVoice: 'af_heart', kokoroName: 'Heart', source: 'apple', appleName: 'Ava', fallback: 'queueDry' } });
    await expect.poll(() => shell.page.locator('.tn-player small').textContent(), { timeout: 5000 }).toBe('Backup voice');
    await shell.page.screenshot({ path: path.join(shots, '5b-speech-highlight.png') });
    shell.emitPluginEvent('Narration', 'state', { status: 'idle' });
  });

  it('a chapter’s audio file (downloaded, prepared) highlights the sentence it was rendered from, like live speech', async () => {
    const play = shell.pluginCalls.find((c) => c.pluginId === 'Narration' && c.methodName === 'play');
    const script = play?.options.script as { items: { id: number; block: number; start: number; end: number; hash: number; paragraph: number; text: string }[] };
    const target = script.items.find((i) => i.text.includes('Nobody answered'));
    expect(target).toBeDefined();
    // Native's audio mode: state engine "audio" (prepared), progress as speech with the script's ranges (NarrationController.audioTick).
    shell.emitPluginEvent('Narration', 'state', { status: 'playing', engine: 'audio', prepared: true, chapterPath: 'novel/alpha/1', chapterName: 'Chapter 1', voice: { kokoroVoice: 'nephis|pack|x', kokoroName: 'Nephis', source: 'kokoro' } });
    shell.emitPluginEvent('Narration', 'progress', { chapterPath: 'novel/alpha/1', engine: 'speech', source: 'kokoro', prepared: true, segment: target?.id, block: target?.block, start: target?.start, end: target?.end, hash: target?.hash, paragraph: target?.paragraph, t: 1 });
    await expect
      .poll(
        () =>
          shell.page.evaluate(() => {
            const h = (CSS as unknown as { highlights?: Map<string, Iterable<Range>> }).highlights?.get('tn-spoken');
            return h ? [...h].map((r) => r.toString()).join('|') : (document.querySelector('.tn-speaking')?.textContent ?? '');
          }),
        { timeout: 5000 },
      )
      .toMatch(/Nobody answered/);
    await expect.poll(() => shell.page.locator('.tn-player small').textContent(), { timeout: 5000 }).toBe('Nephis · prepared');
    await shell.page.screenshot({ path: path.join(shots, '5-sentence-highlight.png') });
    shell.emitPluginEvent('Narration', 'state', { status: 'idle' });
  });

  it('saved reading progress through the core', async () => {
    await shell.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect
      .poll(async () => {
        const r = await shell.core.call<{ chapterPath: string }[]>('history.list', { limit: 5 });
        return r[0]?.chapterPath;
      }, { timeout: 10_000 })
      .toBe('novel/alpha/1');
  });

  it('More › Voices shows Nephis, Voice Settings, Pronunciations and In the Car; the tools wait in More › Developer', async () => {
    shell.pluginReplies.set('Narration.voiceSettings', () => ({
      voices: [
        { id: 'af_heart', name: 'Heart', language: 'en-US', gender: 'female', blurb: 'Warm.' },
        { id: 'bm_george', name: 'George', language: 'en-GB', gender: 'male', blurb: 'Classic.' },
      ],
      defaultVoice: 'af_heart',
      kokoroEnabled: true,
      kokoro: { bundled: true, status: 'ready', ready: true, crashDisabled: false, crashes: 0, revision: 'abc', bytes: 97_400_000 },
      apple: { name: 'Samantha', quality: 'default', onlyDefault: true },
    }));
    // Leave the reader (back to the tab root), then More.
    for (let i = 0; i < 5 && (await shell.page.locator('.nav-root > .layer').count()) > 1; i++) {
      const back = top().locator('[data-testid="reader-back"], [data-testid="nav-back"]').first();
      await back.click({ force: true, timeout: 3000 });
      await shell.page.waitForTimeout(600);
    }
    await shell.page.getByTestId('tab-more').click();
    // v1's PC-narrator row ("Listen in the Car", its screen stubbed out at build time) is hidden; "Listen" opens the player.
    await shell.page.getByTestId('more-listen').waitFor({ timeout: 5000 });
    expect(await shell.page.getByTestId('more-narration').isVisible()).toBe(false);
    await shell.page.getByTestId('more-listen').click();
    const player = shell.page.getByTestId('car-player');
    await player.waitFor({ state: 'visible', timeout: 5000 });
    await expect.poll(() => player.textContent(), { timeout: 5000 }).toMatch(/Listen/);
    expect((await player.textContent()) ?? '').not.toMatch(/TachiNovel Audio|Narrated on the PC|audio folder/i);
    await player.locator('[data-act="close"]').click();
    await player.waitFor({ state: 'hidden', timeout: 5000 });
    const row = shell.page.getByTestId('more-voices');
    await row.waitFor({ timeout: 5000 });
    await row.click();
    const screen = shell.page.getByTestId('screen-voices');
    await screen.waitFor({ timeout: 5000 });
    // Nephis is the app's one voice (2026-10-09); cleanup 1 (2026-10-15): her card, Voice Settings, Pronunciations, In the
    // Car. The test tools and delivery internals are in More › Developer.
    await expect.poll(() => screen.textContent(), { timeout: 5000 }).toMatch(/Voice[\s\S]*Nephis[\s\S]*Voice Settings[\s\S]*Pronunciations[\s\S]*In the Car/);
    const text = (await screen.textContent()) ?? '';
    expect(text).not.toMatch(/Reads chapters|Kokoro voice|Narrator settings|Voice models|Voice Test|Voice Speed Test|Use PC Audio|Natural Delivery/);
    await shell.page.waitForTimeout(450); // slide-in
    await shell.page.screenshot({ path: path.join(shots, '7-voices.png') });
    // Voice Settings: Scene Moods and [System] messages, and who picks the scene's mood.
    await screen.locator('[data-act="narrator-settings"]').click();
    const settings = shell.page.locator('[data-testid="narrator-settings"]:not([inert])');
    await expect.poll(() => settings.textContent(), { timeout: 5000 }).toMatch(/Scene Moods[\s\S]*Scene moods use built-in rules[\s\S]*System Message Chime[\s\S]*System Message Voice/);
    expect((await settings.textContent()) ?? '').not.toMatch(/Natural Delivery|AI Scene Reading|Studio Sound/);
    await settings.locator('[data-act="close"]').click();
    await screen.locator('[data-act="close"]').click();
    // The store build starts without Developer options.
    expect(await shell.page.getByTestId('more-developer-options').count()).toBe(0);
  });

  it('About: 7 taps on the version turn Developer options on (Settings › Developer); its switch turns them off', async () => {
    await openAppSettings(shell.page);
    await shell.page.getByTestId('more-about').click();
    const about = shell.page.getByTestId('screen-about');
    await about.waitFor({ timeout: 5000 });
    const version = about.locator('.about-version');
    for (let i = 0; i < 7; i++) await version.click();
    await expect.poll(() => shell.developer?.on, { timeout: 5000 }).toBe(true);
    const toggle = about.getByTestId('about-developer');
    await toggle.waitFor({ timeout: 5000 });
    await top().getByTestId('nav-back').click();
    const row = shell.page.getByTestId('more-developer-options');
    await row.waitFor({ timeout: 5000 });
    await row.click();
    const dev = shell.page.locator('[data-testid="screen-developer"]:not([inert])');
    await expect
      .poll(() => dev.textContent(), { timeout: 5000 })
      .toMatch(/Voice Speed Test[\s\S]*Voice Test[\s\S]*15-Minute Test[\s\S]*Natural Delivery[\s\S]*AI Scene Reading[\s\S]*Studio Sound[\s\S]*Reset to Defaults[\s\S]*Scene-Reading Test[\s\S]*Mood Test[\s\S]*Voice Report[\s\S]*Now Playing[\s\S]*Voice Models[\s\S]*Mix a Voice[\s\S]*Phonemes and JSON Paste/);
    // The removed parts leave nothing behind: no Legacy section (PC audio, its folder, the Kokoro Voice Lab).
    expect((await dev.textContent()) ?? '').not.toMatch(/Legacy|Use PC Audio|Audio Folder|Kokoro Voice Lab/);
    await shell.page.waitForTimeout(450); // slide-in
    await shell.page.screenshot({ path: path.join(shots, '7b-developer.png') });
    await dev.locator('[data-act="close"]').click();
    // Off again from About's switch: the row goes.
    await shell.page.getByTestId('more-about').click();
    await about.getByTestId('about-developer').locator('input').click();
    await expect.poll(() => shell.developer?.on, { timeout: 5000 }).toBe(false);
    await expect.poll(() => about.getByTestId('about-developer').count(), { timeout: 5000 }).toBe(0);
    await top().getByTestId('nav-back').click();
    await expect.poll(() => shell.page.getByTestId('more-developer-options').count(), { timeout: 5000 }).toBe(0);
  });

  it('About › Open Source Licenses shows the voice components (from THIRD_PARTY_NOTICES.md) and keeps LNReader', async () => {
    await shell.page.getByTestId('more-about').click();
    await top().getByTestId('licenses').click();
    const licenses = shell.page.getByTestId('screen-licenses');
    await licenses.waitFor({ timeout: 5000 });
    await expect.poll(() => licenses.textContent(), { timeout: 5000 }).toMatch(/LNReader/);
    // Built from THIRD_PARTY_NOTICES.md at build time (tools/third-party.ts): the voice notices are listed.
    const text = (await licenses.textContent()) ?? '';
    for (const name of ['Kokoro-82M', 'Kokoro Core ML conversion', 'FluidAudio', 'misaki']) expect(text).toContain(name);
  });

  it('Library: New Chapters filter (no Updates tab); Downloads is a tab', async () => {
    while ((await shell.page.locator('.nav-root > .layer').count()) > 1) {
      const n = await shell.page.locator('.nav-root > .layer').count();
      await top().getByTestId('nav-back').click();
      await waitStack(n - 1);
    }
    await shell.page.getByTestId('section-switcher').click().catch(() => undefined);
    await shell.page.getByTestId('section-novels').click().catch(() => undefined);
    // Put Alpha Story in the library.
    await shell.page.getByTestId('tab-browse').click();
    await shell.page.getByTestId('source-demo-library').first().click();
    await waitStack(2);
    await shell.page.locator('[data-testid="browse-grid"] .grid-hit').first().click();
    await waitStack(3);
    const toggle = top().getByTestId('library-toggle');
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
    await expect.poll(() => toggle.getAttribute('aria-pressed')).toBe('true');
    await top().getByTestId('nav-back').click();
    await waitStack(2);
    await top().getByTestId('nav-back').click();
    await waitStack(1);
    await shell.page.getByTestId('tab-library').click();
    const lib = shell.page.locator('.section-pane.is-active .tab-pane.is-active[data-tab="library"]');
    await expect.poll(() => lib.locator('.grid-hit').count(), { timeout: 5000 }).toBe(1);
    // Nothing was found by an update check: New Chapters shows no matches, and counts as a filter.
    await lib.getByTestId('library-options').click();
    const row = shell.page.getByTestId('filter-new');
    await row.click();
    await expect.poll(() => row.getAttribute('aria-checked')).toBe('true');
    await shell.page.keyboard.press('Escape');
    await lib.getByTestId('library-no-matches').waitFor({ timeout: 5000 });
    await lib.getByTestId('library-options').click();
    await row.click();
    await shell.page.keyboard.press('Escape');
    await expect.poll(() => lib.locator('.grid-hit').count(), { timeout: 5000 }).toBe(1);
    // Downloads: v1's More › Downloads as a root screen.
    await shell.page.getByTestId('tab-downloads').click();
    const dl = shell.page.locator('.section-pane.is-active .tab-pane.is-active[data-tab="downloads"]').getByTestId('screen-novel-downloads');
    await dl.waitFor({ timeout: 5000 });
    expect(await dl.getByTestId('nav-back').count()).toBe(0);
    await shell.page.getByTestId('tab-library').click();
  });

  it('ran without page errors', () => {
    expect(shell.pageErrors).toEqual([]);
    // Remote covers are blocked on purpose (403), so only cover errors are tolerated.
    expect(shell.consoleErrors.filter((e) => !/403|Failed to load resource|blocked/i.test(e))).toEqual([]);
  });
});
