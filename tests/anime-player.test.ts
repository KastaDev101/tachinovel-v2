/** The anime player's pure rules: subtitle conversion, seek thumbnails, skips, next-episode timing, variant choice. */
import { describe, expect, it } from 'vitest';
import type { AnimeEpisodeWithState, AnimeVariant } from '../src/core/anime/contract.ts';
import { activeSkip, audioChoices, cleanSkips, clock, isWatched, nextCardAt, outroStart, pickSubtitle, pickVariant, resumeAt, resumeEpisode, sameLang } from '../src/core/anime/playback.ts';
import { cueSpans, cuesAt, parseSubtitle, parseThumbnails, resolveUrl, sniffSubtitle, thumbAt, toWebVtt } from '../src/core/anime/subtitles.ts';
import { animeWireError } from '../src/core/anime/wire.ts';
import { AnimeSourceError } from '../src/core/anime/errors.ts';

describe('subtitles', () => {
  it('sniffs SRT inside a .vtt, VTT and ASS by content', () => {
    expect(sniffSubtitle('﻿1\n00:00:01,000 --> 00:00:02,000\nHi\n')).toBe('srt');
    expect(sniffSubtitle('WEBVTT\n\n00:01.000 --> 00:02.000\nHi')).toBe('vtt');
    expect(sniffSubtitle('[Script Info]\nTitle: x\n')).toBe('ass');
    expect(sniffSubtitle('<html>blocked</html>')).toBeNull();
  });

  it('SRT with {\\an8}, CRLF, HTML and entities → placed, escaped cues', () => {
    const srt = '1\r\n00:00:01,000 --> 00:00:02,500\r\n{\\an8}<font color="red">Sign</font>\r\n\r\n2\r\n00:00:03,000 --> 00:00:05,000\r\n{\\i1}Whisper{\\i0} &amp; <b>loud\r\nsecond line\r\n';
    const r = parseSubtitle(srt);
    expect(r?.from).toBe('srt');
    expect(r?.cues).toEqual([
      { start: 1, end: 2.5, text: 'Sign', line: 'top', align: 'center' },
      { start: 3, end: 5, text: '<i>Whisper</i> &amp; <b>loud\nsecond line</b>', line: 'bottom', align: 'center' },
    ]);
    expect(cueSpans(r?.cues[1]?.text ?? '')).toEqual([
      [
        { text: 'Whisper', i: true, b: false, u: false },
        { text: ' & ', i: false, b: false, u: false },
        { text: 'loud', i: false, b: true, u: false },
      ],
      [{ text: 'second line', i: false, b: true, u: false }],
    ]);
  });

  it('VTT keeps positions; output is valid WebVTT with line settings', () => {
    const r = parseSubtitle('WEBVTT\n\nNOTE x\n\n00:00:01.000 --> 00:00:02.000 line:0\nTop\n\n00:00:02.000 --> 00:00:04.000\nBottom\n');
    const vtt = toWebVtt(r?.cues ?? []);
    expect(vtt.startsWith('WEBVTT\n')).toBe(true);
    expect(vtt).toContain('00:00:02.000 --> 00:00:04.000');
  });

  it('ASS dialogue: style alignment, inline \\an, \\N breaks, drawings dropped', () => {
    const ass = [
      '[Script Info]',
      'ScriptType: v4.00+',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, Alignment',
      'Style: Default,Arial,20,2',
      'Style: Sign,Arial,20,8',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Line one\\Nline two',
      'Dialogue: 0,0:00:01.50,0:00:03.00,Sign,,0,0,0,,A sign, with commas',
      'Dialogue: 0,0:00:02.00,0:00:03.00,Default,,0,0,0,,{\\p1}m 0 0 l 10 10{\\p0}',
      'Dialogue: 0,0:00:04.00,0:00:05.00,Default,,0,0,0,,{\\an9}Corner',
    ].join('\n');
    const r = parseSubtitle(ass);
    expect(r?.from).toBe('ass');
    expect(r?.cues.map((c) => [c.text, c.line, c.align])).toEqual([
      ['Line one\nline two', 'bottom', 'center'],
      ['A sign, with commas', 'top', 'center'],
      ['Corner', 'top', 'right'],
    ]);
  });

  it('cuesAt finds overlapping cues, top lines first', () => {
    const cues = parseSubtitle('1\n00:00:01,000 --> 00:00:10,000\nLong\n\n2\n00:00:02,000 --> 00:00:03,000\n{\\an8}Top\n')?.cues ?? [];
    expect(cuesAt(cues, 2.5).map((c) => c.text)).toEqual(['Top', 'Long']);
    expect(cuesAt(cues, 0.5)).toEqual([]);
    expect(cuesAt(cues, 10)).toEqual([]);
  });

  it('seek thumbnails: sprite rectangles with absolute https URLs', () => {
    const vtt = 'WEBVTT\n\n00:00.000 --> 00:05.000\nsprite-0.jpg#xywh=0,0,160,90\n\n00:05.000 --> 00:10.000\nsprite-0.jpg#xywh=160,0,160,90\n\n00:10.000 --> 00:15.000\njavascript:alert(1)\n';
    const t = parseThumbnails(vtt, 'https://cdn.example.test/v/1/thumbs.vtt');
    expect(t).toHaveLength(2);
    expect(thumbAt(t, 7)).toEqual({ start: 5, end: 10, url: 'https://cdn.example.test/v/1/sprite-0.jpg', x: 160, y: 0, w: 160, h: 90 });
    expect(thumbAt(t, 20)).toBeNull();
    expect(resolveUrl('https://a.test/x/y/z.vtt', '../s.jpg')).toBe('https://a.test/x/s.jpg');
    expect(resolveUrl('https://a.test/x/z.vtt', '//b.test/s.jpg')).toBe('https://b.test/s.jpg');
  });
});

describe('playback rules', () => {
  it('watched at 90% or past a late outro start, never by an early "outro"', () => {
    expect(isWatched(1296, 1440)).toBe(true);
    expect(isWatched(1200, 1440)).toBe(false);
    expect(isWatched(1300, 1440, 1290)).toBe(true);
    expect(isWatched(400, 1440, 300)).toBe(false);
    expect(isWatched(10, 0)).toBe(false);
  });

  it('skips: merged duplicates, the pill hides in the last second, the next card starts at the outro', () => {
    const skips = cleanSkips([
      { kind: 'outro', start: 1300, end: 1390 },
      { kind: 'intro', start: 60, end: 150 },
      { kind: 'intro', start: 62, end: 152 },
      { kind: 'recap', start: 0, end: 0 },
      { kind: 'intro', start: 0, end: 900 },
    ]);
    expect(skips).toEqual([
      { kind: 'intro', start: 60, end: 152 },
      { kind: 'outro', start: 1300, end: 1390 },
    ]);
    expect(activeSkip(skips, 100)?.kind).toBe('intro');
    expect(activeSkip(skips, 151.5)).toBeNull();
    expect(nextCardAt(1440, skips)).toBe(1300);
    expect(nextCardAt(1440, [])).toBe(1420);
    expect(nextCardAt(0, skips)).toBeNull();
    expect(outroStart([{ kind: 'outro', start: 200, end: 290 }], 1440)).toBeUndefined();
  });

  it('resume a few seconds back; from the start when watched, barely begun or nearly over', () => {
    expect(resumeAt(600, 1440, false)).toBe(597);
    expect(resumeAt(600, 1440, true)).toBe(0);
    expect(resumeAt(10, 1440, false)).toBe(0);
    expect(resumeAt(1420, 1440, false)).toBe(0);
    expect(resumeAt(undefined, undefined, false)).toBe(0);
  });

  const v = (audio: 'sub' | 'dub', subs: 'soft' | 'hard' | 'none', extra: Partial<AnimeVariant> = {}): AnimeVariant => ({
    audio,
    subs,
    provider: 'P',
    servers: [{ name: 'A', streams: [{ url: `https://cdn.test/${audio}-${subs}.m3u8`, type: 'hls' }] }],
    subtitles: [],
    ...extra,
  });

  it('variant: remembered audio first, soft subs before burned-in, rewrite last, unplayable never', () => {
    const list = [v('sub', 'hard'), v('sub', 'soft', { rewrite: { segmentOrigin: 'https://x.test' } }), v('dub', 'none'), v('sub', 'soft', { servers: [] }), v('sub', 'soft')];
    expect(pickVariant(list, 'sub')).toBe(list[4]);
    expect(pickVariant(list, 'dub')).toBe(list[2]);
    expect(pickVariant([v('sub', 'soft')], 'dub')?.audio).toBe('sub'); // no dub: falls back to sub
    expect(audioChoices(list).map((x) => x.audio)).toEqual(['sub', 'dub']);
    expect(audioChoices([v('sub', 'soft')]).map((x) => x.audio)).toEqual(['sub']);
  });

  it('subtitle track: wanted language (full before forced), else the default, off when the language is empty', () => {
    const subs = [
      { url: 'https://s/1', lang: 'es', label: 'Spanish', format: 'vtt' as const },
      { url: 'https://s/2', lang: 'en', label: 'English (signs)', forced: true, format: 'vtt' as const },
      { url: 'https://s/3', lang: 'eng', label: 'English', format: 'vtt' as const },
      { url: 'https://s/4', lang: 'pt', label: 'Portuguese', default: true, format: 'vtt' as const },
    ];
    expect(pickSubtitle(subs, 'en')?.url).toBe('https://s/3');
    expect(pickSubtitle(subs, 'de')?.url).toBe('https://s/4');
    expect(pickSubtitle(subs, '')).toBeNull();
    expect(sameLang('en-US', 'English')).toBe(true);
  });

  it('resume episode: the started one, else the one after the last watched', () => {
    const ep = (n: number, watched: boolean): AnimeEpisodeWithState => ({ number: n, title: `E${n}`, watched });
    const eps = [ep(1, true), ep(2, true), ep(3, false), ep(4, false)];
    expect(resumeEpisode(eps)?.number).toBe(3);
    expect(resumeEpisode(eps, 2)?.number).toBe(3);
    expect(resumeEpisode([ep(1, false), ep(2, false)], 2)?.number).toBe(2);
    expect(resumeEpisode([ep(1, true)], 1)?.number).toBe(1);
    expect(clock(3723)).toBe('1:02:03');
    expect(clock(65)).toBe('1:05');
  });
});

describe('anime wire errors', () => {
  it('maps adapter errors to the app error codes (removed titles read as removed)', () => {
    expect(animeWireError(new AnimeSourceError('REMOVED', 'gone'))).toMatchObject({ code: 'NOT_FOUND', reason: 'removed', retryable: false });
    expect(animeWireError(new AnimeSourceError('NOT_FOUND', 'x'))).toMatchObject({ code: 'NOT_FOUND', reason: 'not-found' });
    expect(animeWireError(new AnimeSourceError('LOGIN', 'x'))).toMatchObject({ code: 'LOCKED', reason: 'needs-account' });
    expect(animeWireError(new AnimeSourceError('NEEDS_BROWSER', 'x', 'https://a.test/'))).toMatchObject({ code: 'CLOUDFLARE', reason: 'bot-check' });
    expect(animeWireError(new Error('boom'))).toMatchObject({ code: 'PLUGIN' });
  });
});
