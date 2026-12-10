/**
 * PC voice: chapter audio narrated on Kasta's PC and copied into the app over USB (tachinovel_pc_companion).
 *
 * The companion drops two files into Application Support/NarrationAudio/pc-inbox/: the chapter's `<id>.m4a`, then its
 * descriptor `<id>.pcvoice.json` (written last, so a descriptor means the audio is complete). PCVoiceSync.swift checks
 * the audio's size and SHA-256 and hands the descriptor to the core (`narration.pcImport`), which does what is here:
 *   - validatePcDrop: the descriptor is well formed (names, sizes, times in order) before anything is kept;
 *   - alignPcSentences: the PC's sentences laid onto the chapter's own sentence script (speech-script.ts, the reader's
 *     canonical blocks), so the reader highlights the sentence being heard exactly like audio made on the iPhone;
 *     each script sentence gets its time from the PC's timeline, matched by text (numbers and punctuation may differ);
 *   - pcFallbackSegments: when the chapter's text can't be had (offline), the PC's own sentences with their paragraphs
 *     (the reader then highlights the paragraph; PCVoiceSync aligns again later);
 *   - pcManifest: the timestamp manifest (NarrationManifest.swift, kind "tachinovel.narration") stored beside the audio.
 * Its voice key is "pc:<voiceName>": always playable for its chapter whatever voice is chosen, preferred over audio
 * made on the iPhone, never swept as stale (NarrationAudio.swift NarrationVoiceKey.isPC).
 *
 * Pure ES2023 (core context and Node tests).
 */

export const PC_DROP_KIND = 'tachinovel.pcvoice';
export const PC_DROP_SCHEMA = 1;
export const PC_VOICE_PREFIX = 'pc:';

/** Limits a descriptor must keep (a chapter of a few hours at most). */
export const PC_LIMITS = { maxSentences: 20_000, maxText: 4000, maxBytes: 2_000_000_000, maxPath: 2048, maxSeconds: 6 * 3600 } as const;

/** One spoken sentence of the PC render: its text, start and end (seconds), and its paragraph in the PC's text. */
export interface PcSentence {
  text: string;
  t0: number;
  t1: number;
  paragraph: number;
  charStart?: number;
  charEnd?: number;
}

/** A validated descriptor. */
export interface PcDrop {
  novelKey: string;
  pluginId: string;
  novelPath: string;
  chapterPath: string;
  chapterName?: string;
  novelName?: string;
  voiceName: string;
  audioFile: string;
  audioBytes: number;
  audioSha256: string;
  /** Seconds (the descriptor's, else the last sentence's end). */
  durationS: number;
  sentences: PcSentence[];
}

export type PcDropCheck = { ok: true; drop: PcDrop } | { ok: false; problems: string[] };

/** Manifest segment tuple: [id, block, start, end, t0Ms, t1Ms, hash24, kindCode, paragraph]. */
export type SegmentTuple = [number, number, number, number, number, number, number, number, number];

/** The script fields alignment reads (speech-script.ts SpeechItem). */
export interface AlignItem {
  id: number;
  block: number;
  paragraph: number;
  start: number;
  end: number;
  hash: number;
  text: string;
}

const VOICE_NAME = /^[\p{L}\p{N} ._()'+-]{1,64}$/u;
const AUDIO_FILE = /^[A-Za-z0-9_-]{1,80}\.m4a$/;
const SHA256 = /^[0-9a-f]{64}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function finite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function nonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function str(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined;
}

/** The voice key PC audio is filed under ("pc:Ava"). */
export function pcVoiceKey(voiceName: string): string {
  return `${PC_VOICE_PREFIX}${voiceName.trim()}`;
}

export function isPcVoiceKey(key: string): boolean {
  return key.startsWith(PC_VOICE_PREFIX);
}

/** Check a descriptor from the PC. Problems are plain words, at most 20. */
export function validatePcDrop(raw: unknown): PcDropCheck {
  const problems: string[] = [];
  const add = (p: string): void => {
    if (problems.length < 20) problems.push(p);
  };
  if (!isRecord(raw)) return { ok: false, problems: ['The descriptor is not a JSON object'] };
  if (raw.kind !== PC_DROP_KIND) add(`kind must be "${PC_DROP_KIND}"`);
  if (raw.schemaVersion !== PC_DROP_SCHEMA) add(`schemaVersion must be ${PC_DROP_SCHEMA}`);

  const novelKey = str(raw.novelKey, PC_LIMITS.maxPath);
  const colon = novelKey?.indexOf(':') ?? -1;
  if (!novelKey || colon <= 0) add('novelKey must be "pluginId:novelPath"');
  const pluginId = novelKey && colon > 0 ? novelKey.slice(0, colon) : '';
  const novelPath = novelKey && colon > 0 ? novelKey.slice(colon + 1) : '';
  if (raw.pluginId !== undefined && raw.pluginId !== pluginId) add('pluginId does not match novelKey');
  if (raw.novelPath !== undefined && raw.novelPath !== novelPath) add('novelPath does not match novelKey');
  if (novelKey && !novelPath) add('novelKey has no novel path');

  const chapterPath = str(raw.chapterPath, PC_LIMITS.maxPath);
  if (!chapterPath) add('chapterPath is required');
  const voiceName = typeof raw.voiceName === 'string' ? raw.voiceName.trim() : '';
  if (!VOICE_NAME.test(voiceName)) add('voiceName must be 1-64 letters, digits, spaces or ._()\'+-');
  const audioFile = typeof raw.audioFile === 'string' ? raw.audioFile : '';
  if (!AUDIO_FILE.test(audioFile)) add('audioFile must be a plain name ending in .m4a');
  if (!nonNegInt(raw.audioBytes) || raw.audioBytes <= 0 || raw.audioBytes > PC_LIMITS.maxBytes) add('audioBytes must be a positive whole number');
  const sha = typeof raw.audioSha256 === 'string' ? raw.audioSha256.toLowerCase() : '';
  if (!SHA256.test(sha)) add('audioSha256 must be 64 hex digits');

  const sentences: PcSentence[] = [];
  if (!Array.isArray(raw.sentences) || raw.sentences.length === 0) {
    add('sentences must be a non-empty list');
  } else if (raw.sentences.length > PC_LIMITS.maxSentences) {
    add(`at most ${PC_LIMITS.maxSentences} sentences`);
  } else {
    let lastT0 = -Infinity;
    raw.sentences.forEach((s: unknown, i) => {
      if (!isRecord(s)) return add(`sentence ${i} is not an object`);
      const text = typeof s.text === 'string' ? s.text.trim() : '';
      if (!text || text.length > PC_LIMITS.maxText) return add(`sentence ${i} has no text (or too much)`);
      if (!finite(s.t0) || !finite(s.t1) || s.t0 < 0 || s.t1 < s.t0 || s.t1 > PC_LIMITS.maxSeconds) return add(`sentence ${i} has bad times`);
      // Starts never go back (a millisecond of rounding is allowed).
      if (s.t0 < lastT0 - 0.001) return add(`sentence ${i} starts before the one before it`);
      lastT0 = s.t0;
      if (!nonNegInt(s.paragraph)) return add(`sentence ${i} needs a paragraph number`);
      const out: PcSentence = { text, t0: s.t0, t1: s.t1, paragraph: s.paragraph };
      if (nonNegInt(s.charStart)) out.charStart = s.charStart;
      if (nonNegInt(s.charEnd)) out.charEnd = s.charEnd;
      sentences.push(out);
    });
  }
  const lastEnd = sentences.reduce((m, s) => Math.max(m, s.t1), 0);
  let durationS = lastEnd;
  if (raw.durationS !== undefined) {
    if (!finite(raw.durationS) || raw.durationS <= 0 || raw.durationS > PC_LIMITS.maxSeconds) add('durationS must be a positive number of seconds');
    else if (lastEnd > raw.durationS + 1) add('a sentence ends after the audio does');
    else durationS = raw.durationS;
  }
  if (problems.length > 0 || !novelKey || !chapterPath) return { ok: false, problems };
  const drop: PcDrop = {
    novelKey,
    pluginId,
    novelPath,
    chapterPath,
    voiceName,
    audioFile,
    audioBytes: raw.audioBytes as number,
    audioSha256: sha,
    durationS,
    sentences,
  };
  const chapterName = str(raw.chapterName, 500);
  const novelName = str(raw.novelName, 500);
  if (chapterName) drop.chapterName = chapterName;
  if (novelName) drop.novelName = novelName;
  return { ok: true, drop };
}

/** Text as compared: letters and digits only, lower case (the PC's cleanup and the reader's may differ in the rest). */
export function alignKey(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

interface Anchor {
  a: number;
  b: number;
  t0: number;
  t1: number;
}

/** Where `p` sits in `s` at or after `from` (not further than `window` past it): [start, end), or null. */
function locate(s: string, p: string, from: number, window: number): [number, number] | null {
  const within = (i: number): boolean => i >= 0 && i - from <= window;
  const exact = s.indexOf(p, from);
  if (within(exact)) return [exact, exact + p.length];
  // Long sentences: by their first and last letters (a number spelt differently in the middle still matches).
  if (p.length < 16) return null;
  const k = 12;
  const head = s.indexOf(p.slice(0, k), from);
  if (!within(head)) return null;
  const tail = s.indexOf(p.slice(-k), head + k);
  if (tail >= 0 && tail + k - head <= p.length * 1.6 + 20) return [head, tail + k];
  return [head, Math.min(s.length, head + p.length)];
}

/**
 * The chapter's script sentences timed from the PC's sentences. `blockTexts`: the canonical block texts the script's
 * ranges point into (htmlToBlocks). Script sentences the PC didn't say (none of its time) are left out; the highlight
 * stays on the sentence before. `matched`: PC sentences found in the chapter's text.
 */
export function alignPcSentences(items: readonly AlignItem[], blockTexts: readonly string[], sentences: readonly PcSentence[]): { segments: SegmentTuple[]; matched: number } {
  let s = '';
  const spans: [number, number][] = [];
  for (const it of items) {
    const display = blockTexts[it.block]?.slice(it.start, it.end) || it.text;
    const a = s.length;
    s += alignKey(display);
    spans.push([a, s.length]);
  }
  const anchors: Anchor[] = [];
  let cursor = 0;
  for (const sen of sentences) {
    const p = alignKey(sen.text);
    if (!p) continue;
    // Short lines ("Oh.") only close by; longer ones may skip a passage the PC left out (a title, a note).
    const window = p.length < 6 ? 200 : Math.max(4000, p.length * 8);
    const hit = locate(s, p, cursor, window);
    if (!hit) continue;
    anchors.push({ a: hit[0], b: hit[1], t0: sen.t0, t1: sen.t1 });
    cursor = hit[1];
  }
  if (anchors.length === 0) return { segments: [], matched: 0 };
  // Piecewise-linear time over the text: each matched sentence spans its letters; gaps between them are interpolated.
  // Where one sentence ends at the letter the next starts on, both points stay (a step: the pause between them).
  const pos: number[] = [];
  const time: number[] = [];
  let lastT = 0;
  for (const an of anchors) {
    for (const [p, t] of [
      [an.a, an.t0],
      [an.b, an.t1],
    ] as const) {
      lastT = Math.max(lastT, t);
      pos.push(Math.max(p, pos[pos.length - 1] ?? 0));
      time.push(lastT);
    }
  }
  /** Time at letter `c`: a sentence's start takes the later side of a step (`after`), its end the earlier one. */
  const timeAt = (c: number, after: boolean): number => {
    const last = pos.length - 1;
    if (c <= (pos[0] as number) && !(after && c === pos[0])) return time[0] as number;
    if (c >= (pos[last] as number)) return time[last] as number;
    // The first point past c (after) or at/past c (before): binary search.
    let lo = 0;
    let hi = last;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const v = pos[mid] as number;
      if (after ? v <= c : v < c) lo = mid + 1;
      else hi = mid;
    }
    if (!after && pos[lo] === c) return time[lo] as number;
    if (after && lo > 0 && pos[lo - 1] === c) return time[lo - 1] as number;
    const p0 = pos[lo - 1] as number;
    const p1 = pos[lo] as number;
    const t0 = time[lo - 1] as number;
    const t1 = time[lo] as number;
    return p1 === p0 ? t1 : t0 + ((c - p0) / (p1 - p0)) * (t1 - t0);
  };
  const ms = (t: number): number => Math.round(t * 1000);
  const segments: SegmentTuple[] = [];
  items.forEach((it, k) => {
    const [a, b] = spans[k] as [number, number];
    if (b <= a) return;
    const t0 = timeAt(a, true);
    const t1 = timeAt(b, false);
    if (t1 - t0 < 0.04) return;
    segments.push([it.id, it.block, it.start, it.end, ms(t0), ms(t1), it.hash & 0xffffff, 0, it.paragraph]);
  });
  return { segments, matched: anchors.length };
}

/** Without the chapter's text: the PC's own sentences (the reader highlights their paragraph). */
export function pcFallbackSegments(sentences: readonly PcSentence[]): SegmentTuple[] {
  return sentences.map((s, i) => [i, s.paragraph, s.charStart ?? 0, s.charEnd ?? 0, Math.round(s.t0 * 1000), Math.round(s.t1 * 1000), 0, 0, s.paragraph]);
}

/** A share of matched sentences below this means the PC read different text: its own sentences are used instead. */
export const MIN_ALIGNED_SHARE = 0.5;

export interface PcManifestOptions {
  segments: SegmentTuple[];
  /** 'script': timed onto the chapter's script; 'timings': the PC's sentences (no chapter text). */
  align: 'script' | 'timings';
  matched: number;
  title?: string;
  next?: { path: string; name?: string };
  prev?: { path: string; name?: string };
  createdAt: string;
}

/** The manifest (NarrationManifest.swift's format) stored beside the audio. PCVoiceSync sets audio.file. */
export function pcManifest(drop: PcDrop, o: PcManifestOptions): Record<string, unknown> {
  const voice = pcVoiceKey(drop.voiceName);
  const chapter: Record<string, unknown> = {
    pluginId: drop.pluginId,
    novelPath: drop.novelPath,
    chapterPath: drop.chapterPath,
    title: o.title || drop.chapterName || drop.chapterPath,
  };
  if (o.next) chapter.next = { chapterPath: o.next.path, ...(o.next.name ? { title: o.next.name } : {}) };
  if (o.prev) chapter.prev = { chapterPath: o.prev.path, ...(o.prev.name ? { title: o.prev.name } : {}) };
  return {
    schemaVersion: 1,
    kind: 'tachinovel.narration',
    createdAt: o.createdAt,
    engine: { name: 'pc', runtime: 'PC narration (USB)', voice, speed: 1, frontendVersion: 1 },
    chapter,
    audio: { file: drop.audioFile, format: 'm4a', sampleRate: 0, offsetMs: 0, durationMs: Math.round(drop.durationS * 1000) },
    segments: [...o.segments].sort((x, y) => x[4] - y[4]),
    render: {
      voiceKey: voice,
      pc: true,
      voiceName: drop.voiceName,
      align: o.align,
      matched: o.matched,
      sentences: drop.sentences.length,
      audioSha256: drop.audioSha256,
    },
  };
}

export interface PcChapterText {
  title: string;
  items: readonly AlignItem[];
  blockTexts: readonly string[];
  next?: { path: string; name?: string };
  prev?: { path: string; name?: string };
}

export type PcImportResult =
  | {
      ok: true;
      novelKey: string;
      chapterPath: string;
      title: string;
      voiceKey: string;
      durationMs: number;
      sentences: number;
      aligned: boolean;
      matched: number;
      manifest: Record<string, unknown>;
    }
  | { ok: false; problems: string[] };

/** The import's answer for a validated drop: timed onto `text` when it matches well enough, else the PC's own sentences. */
export function pcImport(drop: PcDrop, text: PcChapterText | null, createdAt: string): PcImportResult {
  let align: PcManifestOptions['align'] = 'timings';
  let segments = pcFallbackSegments(drop.sentences);
  let matched = 0;
  if (text && text.items.length > 0) {
    const r = alignPcSentences(text.items, text.blockTexts, drop.sentences);
    matched = r.matched;
    if (r.segments.length > 0 && r.matched >= Math.ceil(drop.sentences.length * MIN_ALIGNED_SHARE)) {
      align = 'script';
      segments = r.segments;
    }
  }
  const title = text?.title || drop.chapterName || drop.chapterPath;
  const manifest = pcManifest(drop, {
    segments,
    align,
    matched,
    title,
    createdAt,
    ...(text?.next ? { next: text.next } : {}),
    ...(text?.prev ? { prev: text.prev } : {}),
  });
  return {
    ok: true,
    novelKey: drop.novelKey,
    chapterPath: drop.chapterPath,
    title,
    voiceKey: pcVoiceKey(drop.voiceName),
    durationMs: Math.round(drop.durationS * 1000),
    sentences: segments.length,
    aligned: align === 'script',
    matched,
    manifest,
  };
}
