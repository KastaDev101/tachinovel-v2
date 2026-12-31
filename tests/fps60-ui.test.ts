/**
 * Save Videos at 60 fps on the page (src/ui/media/fps60-ui.ts + the Settings › ERO row): synthetic downloads only.
 * - the Downloads button counts only measured videos under 50 fps that aren't in line already;
 * - the status line says how many are left and what the next one waits for;
 * - builds or iPhones that can't make copies show why instead of a button that does nothing;
 * - the sheet's "Upgrade to 60 fps" and the Settings row are wired to the core (static reads of the screen code);
 * - the setting is in media.prefs (default on), which the backup copies.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Fps60Status } from '../src/core/media/fps60.ts';

const calls: { method: string; args: unknown }[] = [];
vi.mock('../src/ui/capacitor-client.ts', () => ({
  callCore: (method: string, args: unknown) => {
    calls.push({ method, args });
    if (method === 'media.fps60Queue') return Promise.resolve({ queued: (args as { items: unknown[] }).items.length, status: { ...status(), waiting: 2, queued: ['d1/v01.mp4', 'd2/v01.mp4'] } });
    return Promise.resolve(status());
  },
}));
vi.mock('../src/ui/core-events.ts', () => ({ onCoreEvent: () => () => undefined }));

const { AUTO60_NOTE, autoUpgradeLine, fps60BlockHtml, fps60Line, queueFps60, upgradable, upgradeLabel, watchFps60 } = await import('../src/ui/media/fps60-ui.ts');

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string): string => readFileSync(path.join(root, rel), 'utf8');

function status(over: Partial<Fps60Status> = {}): Fps60Status {
  return { available: true, supported: true, on: true, waiting: 0, queued: [], done: 0, failed: 0, ...over };
}

const LIST = [
  { id: 'd1', files: [{ name: 'v01.mp4', kind: 'video' as const, fps: 30 }, { name: 'v02.mp4', kind: 'video' as const, fps: 60 }, { name: 'p001.jpg', kind: 'photo' as const }] },
  { id: 'd2', files: [{ name: 'v01.mp4', kind: 'video' as const, fps: 49.9 }] },
  { id: 'd3', files: [{ name: 'v01.mp4', kind: 'video' as const }] }, // not measured yet: not counted
  { id: 'd4', files: [{ name: 'v01.mp4', kind: 'video' as const, fps: 50 }] },
];

describe('the Downloads screen block', () => {
  it('counts only measured videos under 50 fps, minus those already in line', () => {
    expect(upgradable(LIST, null)).toEqual([
      { id: 'd1', name: 'v01.mp4' },
      { id: 'd2', name: 'v01.mp4' },
    ]);
    expect(upgradable(LIST, status({ queued: ['d1/v01.mp4'] }))).toEqual([{ id: 'd2', name: 'v01.mp4' }]);
    expect(upgradeLabel(12)).toBe('Upgrade 12 videos to 60 fps');
    expect(upgradeLabel(1)).toBe('Upgrade 1 video to 60 fps');
    const html = fps60BlockHtml(LIST, status());
    expect(html).toContain('Upgrade 2 videos to 60 fps');
    expect(html).toContain('data-f60-all');
    expect(html).not.toMatch(/share/i);
  });

  it('the status line: how many are left and what the next one waits for', () => {
    expect(fps60Line(status())).toBeNull();
    expect(fps60Line(status({ waiting: 3, wait: 'charger' }))).toBe('Making 60 fps copies: 3 left · waits for the charger');
    expect(fps60Line(status({ waiting: 2, running: { id: 'd1', name: 'v01.mp4', title: 'T', step: 'convert', done: 0.42 } }))).toBe('Making 60 fps copies: 3 left · making the copy, 42 %');
    expect(fps60Line(status({ waiting: 0, running: { id: 'd1', name: 'v01.mp4', title: 'T', step: 'download', done: 0.5 } }))).toBe('Making 60 fps copies: 1 left · downloading the site’s 60 fps copy, 50 %');
    expect(fps60Line(status({ waiting: 1, wait: 'wifi' }))).toContain('waits for Wi-Fi');
    // All in line: no button, only the status line.
    const html = fps60BlockHtml(LIST, status({ waiting: 2, wait: 'heat', queued: ['d1/v01.mp4', 'd2/v01.mp4'] }));
    expect(html).not.toContain('data-f60-all');
    expect(html).toContain('waits for the phone to cool down');
  });

  it('the automatic recheck: quiet while it looks, one line while it downloads a replacement; the Settings summary', () => {
    expect(fps60Line(status({ rechecking: { id: 'd1', name: 'v01.mp4', step: 'check', done: 0 } }))).toBeNull();
    expect(fps60Line(status({ rechecking: { id: 'd1', name: 'v01.mp4', step: 'download', done: 0.4 } }))).toBe('Upgrading a saved video to 60 fps, 40 %');
    // A job in line speaks first.
    expect(fps60Line(status({ waiting: 1, wait: 'charger', rechecking: { id: 'd1', name: 'v01.mp4', step: 'download', done: 0.4 } }))).toBe('Making 60 fps copies: 1 left · waits for the charger');
    expect(autoUpgradeLine(status({ auto: { on: true, upgraded: 3, checking: false, due: 0 } }))).toBe('Upgraded 3 saved videos to 60 fps');
    expect(autoUpgradeLine(status({ auto: { on: true, upgraded: 1, checking: false, due: 0 } }))).toBe('Upgraded 1 saved video to 60 fps');
    expect(autoUpgradeLine(status({ auto: { on: true, upgraded: 0, checking: false, due: 4 } }))).toBe(AUTO60_NOTE);
    expect(AUTO60_NOTE).toBe('Rechecks slower saved videos on Wi-Fi while the app is open and swaps in the site’s 60 fps copy');
  });

  it('an older build or an iPhone that can’t: says why, no button', () => {
    const old = fps60BlockHtml(LIST, status({ available: false, supported: false, why: 'Making 60 fps copies needs the next app build.' }));
    expect(old).toContain('needs the next app build');
    expect(old).not.toContain('data-f60-all');
    const cant = fps60BlockHtml(LIST, status({ supported: false, why: 'This iPhone can’t make 60 fps copies (needs iOS 26 and a supported chip).' }));
    expect(cant).toContain('can’t make 60 fps copies');
    expect(cant).not.toContain('data-f60-all');
    expect(fps60BlockHtml([], status({ supported: false, why: 'x' }))).toBe('');
  });

  it('Upgrade queues through media.fps60Queue and the screen hears the new status', async () => {
    const seen: (Fps60Status | null)[] = [];
    const off = watchFps60((s) => seen.push(s));
    expect(await queueFps60(upgradable(LIST, null))).toBe(2);
    off();
    expect(calls.at(-1)).toEqual({ method: 'media.fps60Queue', args: { items: [{ id: 'd1', name: 'v01.mp4' }, { id: 'd2', name: 'v01.mp4' }] } });
    expect(seen.at(-1)).toMatchObject({ waiting: 2 });
  });
});

describe('wired into the screens (static reads)', () => {
  it('Downloads: the block is drawn, the Upgrade button and the long-press sheet both queue; no share anywhere', () => {
    const ui = read('src/ui/media/media-ui.ts');
    const open = ui.slice(ui.indexOf('export function openDownloads('), ui.indexOf('export function openDownloads(') + 9000);
    expect(open).toContain('<div data-dl-f60></div>');
    expect(open).toMatch(/fps60BlockHtml\(list, f60\)/);
    expect(open).toMatch(/closest\('\[data-f60-all\]'\)/);
    expect(open).toMatch(/upgradable\(\[x\], f60\)/);
    const dl = read('src/ui/media/downloads-ui.ts');
    expect(dl).toContain("{ title: 'Upgrade to 60 fps' }");
    expect(dl).toMatch(/upgradeOf\?\.\(x\)/);
    // No share button or sheet (owner rule): no Share action, no share sheet call.
    for (const f of ['src/ui/media/fps60-ui.ts', 'src/ui/media/downloads-ui.ts']) expect(read(f)).not.toMatch(/title: 'Share|shareSheet|ShareSheet|navigator\.share|data-share/);
  });

  it('Settings › ERO: the Save Videos at 60 fps switch is next to Smooth Motion and sets media.prefs saveAt60', () => {
    const ero = read('src/ui/media/ero-section.ts');
    const smooth = ero.indexOf('data-testid="ero-smooth-motion"');
    const save = ero.indexOf('data-testid="ero-save60"');
    expect(smooth).toBeGreaterThan(0);
    expect(save).toBeGreaterThan(smooth);
    expect(ero.slice(smooth + 1, save)).not.toContain('data-testid='); // right after it
    expect(ero).toMatch(/callCore<\{ saveAt60\?: boolean \}>\('media\.setPrefs', \{ saveAt60: want \}\)/);
    expect(ero).toMatch(/'media\.fps60Status'/);
  });

  it('the setting lives in media.prefs (default on), which the backup copies', () => {
    const svc = read('src/core/media/service.ts');
    expect(svc).toContain('saveAt60: raw?.saveAt60 !== false');
    expect(svc).toMatch(/if \(typeof o\.saveAt60 === 'boolean'\) p\.saveAt60 = o\.saveAt60;/);
    expect(read('src/core/backup/sections.ts')).toContain('media/prefs.json');
  });
});
