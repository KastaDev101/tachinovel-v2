/** PC voice: descriptor checks, timings → manifest, alignment onto the chapter's script (src/core/narration/pc-voice.ts). */
import { describe, expect, it } from 'vitest';
import { htmlToBlocks } from '@v1tts/frontend.ts';
import {
  alignKey,
  alignPcSentences,
  pcFallbackSegments,
  pcImport,
  pcVoiceKey,
  validatePcDrop,
  type PcDrop,
  type PcSentence,
} from '../src/core/narration/pc-voice.ts';
import { speechScript } from '../src/core/narration/speech-script.ts';
import { pcSyncNovel, recentNovels } from '../src/core/pc-sync.ts';
import type { ChapterMeta, LibraryEntry } from '@v1/shared/contracts/domain.ts';
import { audioRow, buildBadges, normalizeAudioStatus, pcVoiceName } from '../src/ui/native/audio-status.ts';
import { voiceLabel } from '../src/ui/native/listen-controls.ts';

const SHA = 'a'.repeat(64);

function descriptor(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    kind: 'tachinovel.pcvoice',
    novelKey: 'stonescape:shadow-slave',
    chapterPath: 'shadow-slave/12.00',
    chapterName: 'Chapter 12',
    voiceName: 'Ava HD',
    audioFile: '0123abcd-ff00.m4a',
    audioBytes: 1_234_567,
    audioSha256: SHA,
    durationS: 10,
    sentences: [
      { text: 'The rain had stopped.', t0: 0, t1: 2, paragraph: 0, charStart: 0, charEnd: 21 },
      { text: 'We walked on.', t0: 2.3, t1: 4, paragraph: 1, charStart: 23, charEnd: 36 },
    ],
    ...over,
  };
}

function valid(over: Record<string, unknown> = {}): PcDrop {
  const r = validatePcDrop(descriptor(over));
  if (!r.ok) throw new Error(r.problems.join('; '));
  return r.drop;
}

function problems(over: Record<string, unknown>): string[] {
  const r = validatePcDrop(descriptor(over));
  return r.ok ? [] : r.problems;
}

describe('PC voice: descriptor checks', () => {
  it('accepts a good descriptor and splits the novel key', () => {
    const d = valid();
    expect(d.pluginId).toBe('stonescape');
    expect(d.novelPath).toBe('shadow-slave');
    expect(d.sentences).toHaveLength(2);
    expect(d.durationS).toBe(10);
    expect(pcVoiceKey(d.voiceName)).toBe('pc:Ava HD');
  });

  it('takes the duration from the last sentence when none is given, and lower-cases the hash', () => {
    const d = valid({ durationS: undefined, audioSha256: 'A'.repeat(64) });
    expect(d.durationS).toBe(4);
    expect(d.audioSha256).toBe(SHA);
  });

  it('refuses unsafe file names, bad hashes and keys', () => {
    expect(problems({ audioFile: '../evil.m4a' }).join()).toMatch(/audioFile/);
    expect(problems({ audioFile: 'a/b.m4a' }).join()).toMatch(/audioFile/);
    expect(problems({ audioFile: 'chapter.mp3' }).join()).toMatch(/audioFile/);
    expect(problems({ audioSha256: 'xyz' }).join()).toMatch(/audioSha256/);
    expect(problems({ novelKey: 'no-colon' }).join()).toMatch(/novelKey/);
    expect(problems({ novelKey: 'src:' }).join()).toMatch(/novel path/);
    expect(problems({ pluginId: 'other' }).join()).toMatch(/pluginId/);
    expect(problems({ voiceName: 'a/b' }).join()).toMatch(/voiceName/);
    expect(problems({ kind: 'other' }).join()).toMatch(/kind/);
    expect(problems({ schemaVersion: 2 }).join()).toMatch(/schemaVersion/);
    expect(problems({ audioBytes: 0 }).join()).toMatch(/audioBytes/);
    expect(validatePcDrop('nope').ok).toBe(false);
  });

  it('refuses sentences out of order, with bad times, or ending after the audio', () => {
    const s = (list: unknown[]) => problems({ sentences: list }).join();
    expect(s([])).toMatch(/non-empty/);
    expect(s([{ text: 'a', t0: 2, t1: 1, paragraph: 0 }])).toMatch(/bad times/);
    expect(s([{ text: 'a', t0: Number.NaN, t1: 1, paragraph: 0 }])).toMatch(/bad times/);
    expect(s([{ text: '  ', t0: 0, t1: 1, paragraph: 0 }])).toMatch(/no text/);
    expect(s([{ text: 'a', t0: 0, t1: 1 }])).toMatch(/paragraph/);
    expect(
      s([
        { text: 'a', t0: 3, t1: 4, paragraph: 0 },
        { text: 'b', t0: 1, t1: 2, paragraph: 0 },
      ]),
    ).toMatch(/starts before/);
    expect(problems({ durationS: 2.5 }).join()).toMatch(/ends after/);
  });
});

describe('PC voice: timings → manifest', () => {
  it('without chapter text: the PC sentences with their paragraphs, in the manifest tuple format', () => {
    const d = valid();
    expect(pcFallbackSegments(d.sentences)).toEqual([
      [0, 0, 0, 21, 0, 2000, 0, 0, 0],
      [1, 1, 23, 36, 2300, 4000, 0, 0, 1],
    ]);
    const r = pcImport(d, null, '2026-12-10T00:00:00.000Z');
    if (!r.ok) throw new Error('not ok');
    expect(r.aligned).toBe(false);
    expect(r.voiceKey).toBe('pc:Ava HD');
    expect(r.durationMs).toBe(10_000);
    const m = r.manifest as { kind: string; audio: { durationMs: number; file: string }; chapter: { title: string }; render: { voiceKey: string; pc: boolean; align: string } };
    expect(m.kind).toBe('tachinovel.narration');
    expect(m.audio).toMatchObject({ durationMs: 10_000, file: '0123abcd-ff00.m4a', offsetMs: 0 });
    expect(m.chapter.title).toBe('Chapter 12');
    expect(m.render).toMatchObject({ voiceKey: 'pc:Ava HD', pc: true, align: 'timings' });
  });
});

const CHAPTER = [
  '<h1>Chapter 12: Rain</h1>',
  '<p>The rain had stopped by the time we reached the old bridge. For a moment the whole city held its breath.</p>',
  '<p>“Wait,” she said. It was 12 o’clock.</p>',
  '<p>We walked on in silence, counting the lamps that still burned along the river.</p>',
].join('');

function chapterScript() {
  const blocks = htmlToBlocks(CHAPTER);
  const script = speechScript(blocks, { title: 'Chapter 12: Rain' });
  return { items: script.items, blockTexts: blocks.map((b) => b.text) };
}

describe('PC voice: alignment onto the chapter script', () => {
  it('times every script sentence the PC said, in order, with the script ids and ranges', () => {
    const { items, blockTexts } = chapterScript();
    // The PC split differently (two sentences as one), wrote the number as words and left out the title.
    const pc: PcSentence[] = [
      { text: 'The rain had stopped by the time we reached the old bridge. For a moment the whole city held its breath.', t0: 0.5, t1: 6.5, paragraph: 0 },
      { text: '"Wait," she said.', t0: 7, t1: 8, paragraph: 1 },
      { text: 'It was twelve o\'clock.', t0: 8.2, t1: 9.6, paragraph: 1 },
      { text: 'We walked on in silence, counting the lamps that still burned along the river.', t0: 10, t1: 14, paragraph: 2 },
    ];
    const { segments, matched } = alignPcSentences(items, blockTexts, pc);
    expect(matched).toBeGreaterThanOrEqual(3);
    const ids = new Set(items.map((i) => i.id));
    for (const s of segments) expect(ids.has(s[0])).toBe(true);
    // Increasing times, inside the audio.
    for (let i = 1; i < segments.length; i++) expect(segments[i]![4]).toBeGreaterThanOrEqual(segments[i - 1]![4]);
    expect(segments[0]![4]).toBeGreaterThanOrEqual(500);
    expect(segments.at(-1)![5]).toBeLessThanOrEqual(14_000);
    // The first long PC sentence is split over the script's two sentences of that paragraph.
    const first = items.find((i) => blockTexts[i.block]!.slice(i.start, i.end).startsWith('The rain'))!;
    const second = items.find((i) => blockTexts[i.block]!.slice(i.start, i.end).startsWith('For a moment'))!;
    const s1 = segments.find((s) => s[0] === first.id)!;
    const s2 = segments.find((s) => s[0] === second.id)!;
    expect(s1[4]).toBe(500);
    expect(s1[5]).toBeGreaterThan(2500);
    expect(s1[5]).toBeLessThan(4500);
    expect(s2[5]).toBe(6500);
    expect([s1[1], s1[2], s1[3], s1[8]]).toEqual([first.block, first.start, first.end, first.paragraph]);
    // The last sentence keeps its own time.
    expect(segments.at(-1)!.slice(4, 6)).toEqual([10_000, 14_000]);
  });

  it('falls back to the PC sentences when the text is different', () => {
    const { items, blockTexts } = chapterScript();
    const d = valid({
      sentences: [
        { text: 'Completely different words here.', t0: 0, t1: 2, paragraph: 0 },
        { text: 'Nothing like the chapter at all.', t0: 2, t1: 4, paragraph: 1 },
      ],
    });
    const r = pcImport(d, { title: 'Chapter 12: Rain', items, blockTexts }, '2026-12-10T00:00:00.000Z');
    if (!r.ok) throw new Error('not ok');
    expect(r.aligned).toBe(false);
    expect(r.matched).toBe(0);
  });

  it('uses the script when enough sentences match, and carries next/prev into the manifest', () => {
    const { items, blockTexts } = chapterScript();
    const d = valid({
      durationS: 20,
      sentences: [
        { text: 'The rain had stopped by the time we reached the old bridge.', t0: 0, t1: 3, paragraph: 0 },
        { text: 'For a moment the whole city held its breath.', t0: 3.2, t1: 6, paragraph: 0 },
        { text: 'We walked on in silence, counting the lamps that still burned along the river.', t0: 9, t1: 13, paragraph: 2 },
      ],
    });
    const r = pcImport(d, { title: 'Chapter 12: Rain', items, blockTexts, next: { path: 'c13', name: 'Chapter 13' } }, '2026-12-10T00:00:00.000Z');
    if (!r.ok) throw new Error('not ok');
    expect(r.aligned).toBe(true);
    expect(r.matched).toBe(3);
    const m = r.manifest as { chapter: { next: unknown; title: string }; render: { align: string } };
    expect(m.chapter.next).toEqual({ chapterPath: 'c13', title: 'Chapter 13' });
    expect(m.chapter.title).toBe('Chapter 12: Rain');
    expect(m.render.align).toBe('script');
  });

  it('compares letters and digits only', () => {
    expect(alignKey('“Wait,” she said — 12!')).toBe('waitshesaid12');
  });
});

describe('PC sync state', () => {
  const entry = (over: Partial<LibraryEntry> = {}): LibraryEntry => ({
    key: 'src:n1',
    pluginId: 'src',
    path: 'n1',
    name: 'Novel',
    addedAt: 1,
    chapterCount: 5,
    unreadCount: 0,
    downloadedCount: 0,
    categoryIds: [],
    ...over,
  });
  const chapters: ChapterMeta[] = [
    { path: 'c1', name: 'One', number: 1 },
    { path: 'c2', name: 'Two', number: 2 },
    { path: 'c3', name: 'Three', number: 3, locked: true },
    { path: 'c4', name: 'Four', number: 4 },
    { path: 'c5', name: 'Five', number: 5 },
  ];

  it('lists the chapter being read and the unlocked ones after it', () => {
    const n = pcSyncNovel(entry(), { lastChapterPath: 'c2', lastReadAt: 99, position: { percent: 0.4, paragraph: 7 } }, chapters);
    expect(n.current).toEqual({ path: 'c2', name: 'Two', number: 2, index: 1, percent: 0.4, paragraph: 7, finished: false });
    expect(n.upcoming.map((c) => c.path)).toEqual(['c2', 'c4', 'c5']);
    expect(n.lastReadAt).toBe(99);
  });

  it('starts after a finished chapter, and from the first chapter when nothing was read', () => {
    expect(pcSyncNovel(entry(), { lastChapterPath: 'c2', position: { percent: 1, paragraph: 0 } }, chapters).upcoming.map((c) => c.path)).toEqual(['c4', 'c5']);
    const fresh = pcSyncNovel(entry(), null, chapters, 2);
    expect(fresh.current).toBeUndefined();
    expect(fresh.upcoming.map((c) => c.path)).toEqual(['c1', 'c2']);
  });

  it('falls back to the library entry when there is no progress or chapter list', () => {
    const n = pcSyncNovel(entry({ lastChapterPath: 'c9', lastChapterName: 'Nine', lastReadAt: 5 }), null, null);
    expect(n.current).toMatchObject({ path: 'c9', name: 'Nine', index: -1 });
    expect(n.upcoming).toEqual([]);
    expect(n.chapterCount).toBe(5);
  });

  it('keeps the most recently read novels', () => {
    const list = [entry({ key: 'a', lastReadAt: 1 }), entry({ key: 'b', lastReadAt: 3 }), entry({ key: 'c' })];
    expect(recentNovels(list, 2).map((e) => e.key)).toEqual(['b', 'a']);
  });
});

describe('PC voice in the UI', () => {
  const status = (audio: Record<string, unknown>[]) => normalizeAudioStatus({ audio, jobs: [] });
  const a = (over: Record<string, unknown>) => ({ novelKey: 'k', chapterPath: 'c1', title: 'C1', voice: 'v', bytes: 1e6, durationSec: 600, createdAt: 1, kind: 'download', fresh: true, ...over });

  it('marks PC chapters with their own badge, other audio as before', () => {
    const b = buildBadges(status([a({ chapterPath: 'c1', kind: 'pc', voice: 'pc:Ava' }), a({ chapterPath: 'c2' })]));
    expect(b.get('k\u001fc1')).toBe('pc');
    expect(b.get('k\u001fc2')).toBe('audio');
  });

  it('names the PC voice in the player and the audio list', () => {
    expect(pcVoiceName('pc:Ava HD')).toBe('Ava HD');
    expect(pcVoiceName('nephis|r1')).toBeNull();
    expect(voiceLabel({ engine: 'audio', status: 'playing', voice: { kokoroVoice: 'pc:Ava', kokoroName: 'pc:Ava' } })).toBe('PC voice');
    expect(audioRow(a({ kind: 'pc', voice: 'pc:Ava' }) as never)).toContain('PC voice');
  });
});
