/**
 * "The video's format couldn't be saved to mp4" (owner 2026-12-11, a 16-min 1440p post in Saved). The app's own HLS
 * downloader (GalleryHLS.swift) refused any stream whose best version keeps its sound in a separate rendition, then
 * AVFoundation's downloader fetched it but could not export the offline .movpkg. Swift only runs in CI, so these are
 * PC-side guards: the stream classes as ffmpeg writes them (tests/fixtures/media/hls, made with ffmpeg 7: fMP4 + separate
 * audio, MPEG-TS + separate audio, packed ADTS audio, a mixed VP9/AV1/AVC ladder), small TS mirrors of the Swift
 * decisions pinned to the Swift text so they can't drift, and the Swift route itself.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { typeBodies, TYPE_BODY_LIMIT, maskSwift } from '../tools/swift-static.ts';

const root = path.resolve(import.meta.dirname, '..');
const SHELL = 'ios/App/App/Native/Shell';
const read = (p: string): string => readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
const fx = (n: string): Buffer => readFileSync(path.join(root, 'tests', 'fixtures', 'media', 'hls', n));
const hls = read(`${SHELL}/GalleryHLS.swift`);
const playlist = read(`${SHELL}/GalleryHLSPlaylist.swift`);
const demux = read(`${SHELL}/GalleryTSDemux.swift`);
const normalize = read(`${SHELL}/GalleryNormalize.swift`);
const fallback = read(`${SHELL}/GalleryHLSFallback.swift`);
const downloader = read(`${SHELL}/GalleryDownloader.swift`);
// The downloader's URLSession side (fallback to Apple's downloader, chunk replies) and its job state, split out of
// GalleryDownloader.swift for SwiftLint's limits (owner 2026-12-12, downloads speed round).
const downloaderTasks = read(`${SHELL}/GalleryDownloaderTasks.swift`);
const downloadJob = read(`${SHELL}/GalleryDownloadJob.swift`);
const downloaderAll = [downloader, downloaderTasks, downloadJob].join('\n');

/** Attribute list of an #EXT-X tag, like HLSPlaylist.attributes. */
function attrs(line: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of line.slice(line.indexOf(':') + 1).matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) out[m[1] as string] = (m[2] as string).replace(/^"|"$/g, '');
  return out;
}
interface Variant {
  uri: string;
  pixels: number;
  bandwidth: number;
  shortSide: number;
  codecs: string;
  audio?: string;
}
/** Mirror of HLSPlaylist's multivariant parse (the parts choose() reads). */
function parse(text: string): { variants: Variant[]; audio: Map<string, { uri: string; isDefault: boolean }[]> } {
  const lines = text.split(/\r?\n/);
  const variants: Variant[] = [];
  const audio = new Map<string, { uri: string; isDefault: boolean }[]>();
  lines.forEach((l, i) => {
    if (l.startsWith('#EXT-X-MEDIA:')) {
      const a = attrs(l);
      if (a.TYPE?.toUpperCase() === 'AUDIO' && a.URI && a['GROUP-ID']) audio.set(a['GROUP-ID'], [...(audio.get(a['GROUP-ID']) ?? []), { uri: a.URI, isDefault: a.DEFAULT?.toUpperCase() === 'YES' }]);
    } else if (l.startsWith('#EXT-X-STREAM-INF:')) {
      const a = attrs(l);
      const [w, h] = (a.RESOLUTION ?? '').toLowerCase().split('x').map(Number) as [number, number];
      variants.push({ uri: lines[i + 1] ?? '', pixels: w * h || 0, bandwidth: Number(a.BANDWIDTH) || 0, shortSide: Math.min(w, h) || 0, codecs: (a.CODECS ?? '').toLowerCase(), ...(a.AUDIO ? { audio: a.AUDIO } : {}) });
    }
  });
  return { variants, audio };
}
/** Mirror of HLSVariant.unsaveable. */
function unsaveable(codecs: string, av1: boolean): string | undefined {
  for (const raw of codecs.split(',')) {
    const c = raw.trim();
    if (c.startsWith('vp09') || c.startsWith('vp9')) return 'VP9';
    if (c.startsWith('vp08') || c.startsWith('vp8')) return 'VP8';
    if (c.startsWith('av01') && !av1) return 'AV1';
  }
  return undefined;
}
const best = (v: Variant[]): Variant | undefined => v.reduce<Variant | undefined>((m, x) => (!m || x.pixels > m.pixels || (x.pixels === m.pixels && x.bandwidth > m.bandwidth) ? x : m), undefined);
const label = (v: Variant): string => (v.shortSide >= 2000 ? '4K' : v.shortSide > 0 ? `${v.shortSide}p` : 'a lower quality');
/** Mirror of GalleryHLSTask.choose. */
function choose(text: string, av1: boolean): { uri: string; audio?: string; note?: string } {
  const p = parse(text);
  const top = best(p.variants);
  if (!top) throw new Error('the stream lists no versions');
  const pick = best(p.variants.filter((v) => unsaveable(v.codecs, av1) === undefined));
  if (!pick) throw new Error(`every version uses ${unsaveable(top.codecs, av1) ?? 'an unknown format'}, which this iPhone can't save`);
  const codec = unsaveable(top.codecs, av1);
  const note = codec && top.pixels > pick.pixels ? `Saved at ${label(pick)}: the ${label(top)} copy uses ${codec}, which this iPhone can't save` : undefined;
  let audio: string | undefined;
  if (pick.audio && p.audio.has(pick.audio)) {
    const list = p.audio.get(pick.audio) ?? [];
    audio = (list.find((r) => r.isDefault) ?? list[0])?.uri;
  }
  return { uri: pick.uri, ...(audio ? { audio } : {}), ...(note ? { note } : {}) };
}
/** Mirror of PackedAudioRemux.looksPacked. */
const looksPacked = (b: Buffer): boolean => (b.length >= 3 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) || (b.length >= 2 && b[0] === 0xff && ((b[1] as number) & 0xf6) === 0xf0);

describe('the mirrors match the Swift text (drift guard)', () => {
  it('unsaveable, best, label, the audio pick and looksPacked read the same in Swift', () => {
    expect(playlist).toContain('if codec.hasPrefix("vp09") || codec.hasPrefix("vp9") { return "VP9" }');
    expect(playlist).toContain('if codec.hasPrefix("av01"), !av1 { return "AV1" }');
    expect(playlist).toContain('if a["TYPE"]?.uppercased() == "AUDIO", let uri = a["URI"], let group = a["GROUP-ID"] {');
    expect(playlist).toContain('isDefault: a["DEFAULT"]?.uppercased() == "YES"');
    expect(playlist).toContain('if shortSide >= 2000 { return "4K" }');
    expect(playlist).toContain('guard let rendition = list.first(where: \\.isDefault) ?? list.first else {');
    expect(playlist).toContain('note = "Saved at \\(pick.label): the \\(top.label) copy uses \\(codec), which this iPhone can\'t save"');
    expect(demux).toContain('return b[0] == 0xFF && (b[1] & 0xF6) == 0xF0');
  });
});

describe('stream classes (ffmpeg fixtures)', () => {
  it('fMP4/CMAF with the sound in its own rendition: the picture and the default sound track are both fetched (was UNSUPPORTED)', () => {
    expect(choose(fx('fmp4-master.m3u8').toString(), true)).toEqual({ uri: 'v0.m3u8', audio: 'v1.m3u8' });
    // The sound rendition is fMP4 too (EXT-X-MAP): the joined-file route, then GalleryAudioMux joins the two.
    expect(fx('fmp4-audio.m3u8').toString()).toMatch(/#EXT-X-MAP:URI="init_1\.mp4"/);
    expect(fx('fmp4-audio-seg.bin').subarray(4, 8).toString('latin1')).toBe('styp');
  });

  it('MPEG-TS with a separate sound rendition: the same, its audio-only TS pieces go through TSRemux', () => {
    expect(choose(fx('ts-master.m3u8').toString(), true)).toEqual({ uri: 'v0.m3u8', audio: 'v1.m3u8' });
    expect(fx('ts-audio.bin')[0]).toBe(0x47);
    expect(looksPacked(fx('ts-audio.bin'))).toBe(false);
  });

  it('packed audio pieces (ADTS, or an ID3 tag first) go to PackedAudioRemux instead of being refused', () => {
    const adts = fx('packed-adts.bin');
    expect(adts[0]).not.toBe(0x47);
    expect(looksPacked(adts)).toBe(true);
    const id3 = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 5]), Buffer.alloc(5), adts]);
    expect(looksPacked(id3)).toBe(true);
    expect(looksPacked(Buffer.from('<html>'))).toBe(false);
  });

  it('a 1440p ladder whose top rungs are VP9/AV1: saves the best AVC rung with a note, or AV1 where the iPhone decodes it', () => {
    const text = fx('mixed-ladder.m3u8').toString();
    expect(choose(text, false)).toEqual({ uri: 'avc-1080/index.m3u8', audio: 'audio/index.m3u8', note: "Saved at 1080p: the 1440p copy uses VP9, which this iPhone can't save" });
    // iPhone 16 (A18) decodes AV1 in hardware: the AV1 1440p rung, no note.
    expect(choose(text, true)).toEqual({ uri: 'av1-1440/index.m3u8', audio: 'audio/index.m3u8' });
    expect(() => choose('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=2560x1440,CODECS="vp09.00.50.08"\na.m3u8\n', true)).toThrow("every version uses VP9, which this iPhone can't save");
  });
});

describe('the Swift route (ships in the next CI build)', () => {
  it('GalleryHLS: separate sound fetched after the picture, joined without re-encoding, failures name the step', () => {
    expect(hls).toMatch(/let choice = try Self\.choose\(multivariant, av1: VTIsHardwareDecodeSupported\(FourCharCode\(0x6176_3031\)\)\)/);
    expect(hls).toMatch(/if audioURL != nil \{ return startAudioTrack\(\) \}/);
    expect(hls).toMatch(/if videoTrack != nil \{ return mergeTracks\(\) \}/);
    expect(hls).toMatch(/GalleryAudioMux\.merge\(video: video, audio: sound, to: out\)/);
    expect(hls).toContain('"Couldn\'t save: the stream\'s sound is a separate track and \\(problem)."');
    expect(hls).toContain('"The app\'s own downloader couldn\'t save it: \\(why)."');
    // The join and AVFoundation's export send a progress beat so the page's watchdog never takes them for a stall.
    expect(hls).toMatch(/timer\.schedule\(deadline: \.now\(\) \+ 5, repeating: 5\)/);
    expect(fallback).toMatch(/repeating: 5/);
  });

  it('GalleryAudioMux: passthrough to .mp4, retried as .mov, checked for sound and full length', () => {
    expect(normalize).toMatch(/enum GalleryAudioMux \{/);
    expect(normalize).toMatch(/AVAssetExportPresetPassthrough/);
    expect(normalize).toContain('.mov');
    expect(normalize).toContain('the copy came out silent');
    expect(normalize).toMatch(/max\(2\.0, duration \* 0\.02\)/);
  });

  it('AVFoundation fallback: a real file ending, passthrough MP4 then MOV then re-encode, each failure says which step', () => {
    expect(fallback).toContain('.remux.fallback.mp4');
    expect(fallback).toContain("Apple's downloader couldn't fetch it");
    expect(fallback).toContain("Apple's downloader fetched it, but it couldn't be copied to a file (MP4, MOV and re-encode refused).");
    // GalleryDownloader keeps both reasons (the app's own downloader's and Apple's) in the error, and logs it.
    expect(downloaderAll).toContain('let both = failure.code == "UNAVAILABLE" ? first.message : "\\(first.message) \\(failure.message)"');
    expect(downloader).toMatch(/Logger\(subsystem: "app\.tachinovel", category: "gallery-downloads"\)/);
    expect(downloader).toContain('let what = "\\(job.id) failed [\\(failure.code)]"');
    expect(downloader).toMatch(/Self\.log\.error\("download \\\(what/);
    expect(downloader).toMatch(/Self\.log\.error\("download skipped/);
  });

  // "Didn't convert to MP4" (owner 2026-12-12, build 432). The in-app route wrote its copy as "v01.mp4.part" and asked
  // AVFoundation whether that file plays; AVFoundation reads a local file's container from its extension, so the copy
  // was refused every time and every stream fell through to the .movpkg route that can't be exported.
  it('the work files keep a real .mp4 ending (AVFoundation goes by the extension), hidden so the sweep takes them', () => {
    expect(hls).toContain('self.part = dir.appendingPathComponent(".\\(spec.name).remux.part.mp4", isDirectory: false)');
    expect(hls).toContain('let held = dir.appendingPathComponent(".\\(spec.name).remux.video.mp4", isDirectory: false)');
    expect(hls).not.toMatch(/spec\.name \+ "\.part"|spec\.name \+ "\.video\.part"/);
    const manifest = read(`${SHELL}/GalleryDownloadManifest.swift`);
    expect(manifest).toContain('for name in names where name.hasSuffix(".part") || isHalfWritten(name) {');
    // every work file name the Swift writes is a hidden ".remux." or ".convert." one (isHalfWritten)
    expect(manifest).toMatch(/static func isHalfWritten\(_ name: String\) -> Bool/);
    for (const m of [...hls.matchAll(/appendingPathComponent\("([^"]+)"/g), ...fallback.matchAll(/appendingPathComponent\("([^"]+)"/g)]) {
      const name = (m[1] as string).replace(/\\\(spec\.name\)/, 'v01.mp4');
      expect(name, name).toMatch(/^\.v01\.mp4\.(remux|convert)\.[a-z.]*\.(mp4|mov)$/);
    }
  });

  it('a failure says where it stood: step, stream kind, pieces, bytes, version, HTTP status and the native error', () => {
    const downloads = read(`${SHELL}/GalleryDownloads.swift`);
    expect(downloads).toMatch(/var detail: \[String: String\] = \[:\]/);
    expect(downloads).toMatch(/static func describe\(_ error: any Error\) -> \[String: String\]/);
    expect(downloads).toContain('"errorDomain": ns.domain, "errorCode": String(ns.code)');
    // the in-app route stamps its step + kind, and adds them on every failure
    for (const step of ['playlist', 'version playlist', 'init section', 'pieces', 'remux finish', 'check copy', 'sound playlist', 'join picture + sound', 'move into place']) {
      expect(hls, step).toContain(`step = "${step}"`);
    }
    for (const kind of ['hls-fmp4', 'hls-ts', 'hls-packed-audio']) expect(hls, kind).toContain(`kind = "${kind}"`);
    expect(hls).toContain('result = .failure(failure.adding(context(failure)))');
    expect(hls).toContain('let probe = await GalleryPlayable.probe(url)');
    expect(normalize).toMatch(/static func probe\(_ url: URL\) async -> \(ok: Bool, detail: \[String: String\]\)/);
    expect(normalize).toMatch(/static func merge\(video: URL, audio: URL, to out: URL\) async -> \(problem: String\?, detail: \[String: String\]\)/);
    // the fallback's export answers are kept per container
    expect(fallback).toContain('detail["mp4." + key] = value');
    expect(fallback).toContain('detail["mov." + key] = value');
    expect(fallback).toContain('detail["hevc." + key] = value');
    // both routes' details travel together; the plugin hands them to the page as data.detail / skipped[].detail
    expect(downloaderAll).toContain('for (key, value) in first.detail { detail["inApp." + key] = value }');
    expect(downloaderAll).toContain('GalleryDownloadSkip(name: file.spec.name, code: failure.code, message: failure.message, detail: failure.detail)');
    const plugin = read(`${SHELL}/CorePlugin.swift`);
    expect(plugin).toContain('let data: [String: Any]? = problem.detail.isEmpty ? nil : ["detail": problem.detail]');
    expect(plugin).toContain('call.reject(problem.message, problem.code, nil, data)');
    expect(plugin).toContain('"detail": skip.detail');
  });

  it('stays inside the CI SwiftLint limits (type body, file length, line length)', () => {
    for (const [name, src] of Object.entries({ hls, playlist, demux, normalize, fallback, downloader, downloaderTasks, downloadJob })) {
      for (const t of typeBodies(src)) expect(t.lines, `${name} ${t.name}`).toBeLessThanOrEqual(TYPE_BODY_LIMIT);
      expect(src.split('\n').length, name).toBeLessThanOrEqual(600);
      expect(maskSwift(src).split('\n').filter((l) => l.length > 160), name).toEqual([]);
    }
  });
});
