/**
 * Candidate manga sources: the owner's Keep / Drop verdicts (src/core/trial-verdicts.ts), stored in the synced store
 * and written to the app log as one line. Fake source ids only.
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { TrialVerdicts, trialVerdictLine } from '../src/core/trial-verdicts.ts';

function store(): FileStore & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    root: '/mem',
    isSynced: true,
    readText: (p) => Promise.resolve(files.get(p) ?? null),
    writeText: (p, t) => {
      files.set(p, t);
      return Promise.resolve();
    },
    readBase64: () => Promise.resolve(null),
    writeBase64: () => Promise.resolve(),
    exists: (p) => files.has(p),
    remove: (p) => void files.delete(p),
    move: () => undefined,
    list: () => [],
    size: () => 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

describe('trial verdicts', () => {
  it('the log line names sources without the -manga suffix, in number order', () => {
    expect(trialVerdictLine({ 'msite20-manga': 'drop', 'msite3-manga': 'keep', other: 'keep' })).toBe('trial verdicts: msite3=keep, msite20=drop, other=keep');
    expect(trialVerdictLine({})).toBe('trial verdicts: (none)');
  });

  it('keeps, drops and clears; persists; logs every change and once per launch', async () => {
    const s = store();
    const lines: string[] = [];
    const a = new TrialVerdicts(s, (l) => lines.push(l));
    expect(await a.get()).toEqual({});
    expect(lines).toEqual([]);
    await a.set('msite41-manga', 'keep');
    await a.set('msite42-manga', 'drop');
    expect(await a.set('msite43-manga', 'drop')).toEqual({ 'msite41-manga': 'keep', 'msite42-manga': 'drop', 'msite43-manga': 'drop' });
    expect(await a.set('msite43-manga', null)).toEqual({ 'msite41-manga': 'keep', 'msite42-manga': 'drop' });
    expect(lines.at(-1)).toBe('trial verdicts: msite41=keep, msite42=drop');
    // Next launch: read back, one line in the log.
    const next: string[] = [];
    const b = new TrialVerdicts(s, (l) => next.push(l));
    expect(await b.get()).toEqual({ 'msite41-manga': 'keep', 'msite42-manga': 'drop' });
    await b.get();
    expect(next).toEqual(['trial verdicts: msite41=keep, msite42=drop']);
  });

  it('a verdict keeps what another device changed in the file meanwhile (audit L3)', async () => {
    const s = store();
    const a = new TrialVerdicts(s, () => undefined);
    await a.set('msite60-manga', 'keep');
    s.files.set('manga/trial-verdicts.json', JSON.stringify({ schemaVersion: 1, verdicts: { 'msite60-manga': 'keep', 'msite61-manga': 'drop' } }));
    expect(await a.set('msite62-manga', 'keep')).toEqual({ 'msite60-manga': 'keep', 'msite61-manga': 'drop', 'msite62-manga': 'keep' });
    await Promise.all([a.set('msite63-manga', 'drop'), a.set('msite60-manga', null)]);
    expect((JSON.parse(s.files.get('manga/trial-verdicts.json') ?? '{}') as { verdicts?: unknown }).verdicts).toEqual({ 'msite61-manga': 'drop', 'msite62-manga': 'keep', 'msite63-manga': 'drop' });
  });

  it('a verdict list that cannot be read right now is never written over (QA track 4)', async () => {
    const s = store();
    s.files.set('manga/trial-verdicts.json', JSON.stringify({ schemaVersion: 1, verdicts: { 'msite60-manga': 'keep', 'msite61-manga': 'drop' } }));
    let offline = true;
    const flaky = { ...s, readText: (p: string) => (offline ? Promise.reject(new Error('iCloud download failed')) : s.readText(p)) };
    const t = new TrialVerdicts(flaky, () => undefined);
    await expect(t.set('msite62-manga', 'keep')).rejects.toMatchObject({ code: 'STORAGE', retryable: true });
    expect((JSON.parse(s.files.get('manga/trial-verdicts.json') ?? '{}') as { verdicts?: unknown }).verdicts).toEqual({ 'msite60-manga': 'keep', 'msite61-manga': 'drop' });
    offline = false;
    expect(await t.set('msite62-manga', 'keep')).toEqual({ 'msite60-manga': 'keep', 'msite61-manga': 'drop', 'msite62-manga': 'keep' });
  });

  it('refuses bad input; a damaged file reads as no verdicts', async () => {
    const s = store();
    const a = new TrialVerdicts(s, () => undefined);
    await expect(a.set('', 'keep')).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(a.set('msite50-manga', 'maybe')).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    s.files.set('manga/trial-verdicts.json', '{nope');
    expect(await new TrialVerdicts(s, () => undefined).get()).toEqual({});
    s.files.set('manga/trial-verdicts.json', JSON.stringify({ schemaVersion: 1, verdicts: { 'msite51-manga': 'keep', 'msite52-manga': 'later', 'bad=id': 'drop' } }));
    expect(await new TrialVerdicts(s, () => undefined).get()).toEqual({ 'msite51-manga': 'keep' });
  });
});
