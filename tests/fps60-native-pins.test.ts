/**
 * Save Videos at 60 fps: the host API names the core calls are pinned against the Swift that answers them (static
 * reads: no Mac here, CI compiles the Swift). If the Swift side isn't in this tree, the core's own contract names are
 * pinned instead, so a rename on either side fails here and not on the phone.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string): string => readFileSync(path.join(root, rel), 'utf8');
const MEMBERS = ['fps60Caps', 'fps60Convert', 'fps60Progress', 'fps60Cancel', 'remoteVideoInfo'] as const;
/** Every code the queue (src/core/media/fps60.ts) acts on, and the contract's two argument errors. */
const CODES = ['UNSUPPORTED', 'ALREADY', 'HDR', 'NOT_CHARGING', 'HOT', 'PAUSED', 'BUSY', 'FAILED', 'INVALID_ARGS', 'NOT_FOUND'] as const;
const SWIFT_API = 'ios/App/App/Native/Core/NativeHostAPI+Fps60.swift';
const SWIFT_CONVERTER = 'ios/App/App/Native/Shell/GalleryFps60.swift';
const swiftHere = existsSync(path.join(root, SWIFT_API));

describe('60 fps host API: the core and the Swift agree', () => {
  it('the core declares the five members as optional (older builds lack them) with the contract’s arguments', () => {
    const api = read('src/core/native-api.ts');
    expect(api).toMatch(/fps60Caps\?\(cb: /);
    expect(api).toMatch(/fps60Convert\?\(id: string, name: string, cb: /);
    expect(api).toMatch(/fps60Progress\?\(cb: /);
    expect(api).toMatch(/fps60Cancel\?\(cb: /);
    expect(api).toMatch(/remoteVideoInfo\?\(url: string, headersJson: string, cb: /);
    // The wrapper feature-detects every member it needs (typeof === 'function'), never assumes them.
    const t = read('src/core/downloads/transfers.ts');
    for (const m of ['fps60Caps', 'fps60Convert', 'fps60Progress', 'fps60Cancel', 'remoteVideoInfo']) expect(t).toMatch(new RegExp(`typeof t\\.${m} [!=]== 'function'`));
  });

  it.runIf(swiftHere)('the Swift sets exactly these members on __native.transfers, with the same argument counts', () => {
    const swift = read(SWIFT_API);
    const set = [...swift.matchAll(/set\(o, "(\w+)", fn\(/g)].map((x) => x[1]);
    expect(set.sort()).toEqual([...MEMBERS].sort());
    // Arity: block parameters before the callback (JSVal).
    expect(swift).toMatch(/let caps: @convention\(block\) \(JSVal\) -> Void/);
    expect(swift).toMatch(/let convert: @convention\(block\) \(String, String, JSVal\) -> Void/);
    expect(swift).toMatch(/let progress: @convention\(block\) \(JSVal\) -> Void/);
    expect(swift).toMatch(/let cancel: @convention\(block\) \(JSVal\) -> Void/);
    expect(swift).toMatch(/let remote: @convention\(block\) \(String, String, JSVal\) -> Void/);
    // Wired into transfers(in:).
    expect(read('ios/App/App/Native/Core/NativeHostAPI+Transfers.swift')).toMatch(/addFps60\(to: o\)/);
    // In the Xcode project (else CI never compiles it).
    const pbx = read('ios/App/App.xcodeproj/project.pbxproj');
    expect(pbx).toContain('NativeHostAPI+Fps60.swift in Sources');
    expect(pbx).toContain('GalleryFps60.swift in Sources');
  });

  it.runIf(swiftHere)('every error code the queue acts on is one the Swift can send; PAUSED reasons match the waits', () => {
    const conv = read(SWIFT_CONVERTER);
    for (const c of CODES) expect(conv, c).toContain(`"${c}"`);
    for (const reason of ['hot', 'unplugged', 'background', 'cancelled', 'crashed']) expect(conv, reason).toContain(`reason: "${reason}"`);
    const core = read('src/core/media/fps60.ts');
    expect(core).toMatch(/PAUSE_REASONS[^\n]*hot: 'heat', unplugged: 'charger', background: 'paused', cancelled: 'paused', crashed: 'crashed'/);
  });

  it.runIf(swiftHere)('frames are made only on screen (build 446 crashed inside Apple’s frame engine): gate, drain, crash guard, frame order', () => {
    const conv = read(SWIFT_CONVERTER);
    const run = read('ios/App/App/Native/Shell/GalleryFps60Run.swift');
    const frames = read('ios/App/App/Native/Shell/GalleryFps60Frames.swift');
    // Every step of the picture loop, and setting the engine up, happens between enter and leave.
    expect(run).toMatch(/gate\.enter\(wait: 0\.25\) else \{ continue \}[\s\S]{0,200}advance\(\)[\s\S]{0,60}gate\.leave\(\)/);
    expect(run.match(/refill\(\)|render\(outbox/g)).toHaveLength(3); // refill's definition and advance()'s two calls
    expect(conv).toMatch(/gate\.enter\(wait: 5\)[\s\S]{0,200}Fps60Engine\.inbetweener[\s\S]{0,60}gate\.leave\(\)/);
    // Leaving the screen is answered inside the notification (no queue), after the running step ended.
    expect(conv).toMatch(/didEnterBackgroundNotification, object: nil, queue: nil\) \{ _ in GalleryFps60\.shared\.leaveScreen\(\)/);
    // A request that doesn't start where the last one ended says so.
    expect(frames).toMatch(/submissionMode: follows \? \.sequential : \.random/);
    expect(read('ios/App/App.xcodeproj/project.pbxproj')).toContain('GalleryFps60Gate.swift in Sources');
    expect(read('ci/fps60-check.sh')).toContain('GalleryFps60Gate.swift');
  });

  it.skipIf(swiftHere)('without the Swift in this tree: the contract names stay as briefed', () => {
    const t = read('src/core/downloads/transfers.ts');
    for (const m of MEMBERS) expect(t).toContain(m);
  });
});
