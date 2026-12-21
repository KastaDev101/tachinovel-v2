/**
 * The download-event listener crash (builds 441-445, MetricKit: EXC_BAD_ACCESS SIGILL at a thread's stack guard while
 * downloading). CoreTransferEvents kept the core's listener straight in OSAllocatedUnfairLock<Sink?>; every withLock
 * wrote it back wrapped in two more reabstraction thunks, so each progress event made the listener two calls deeper
 * until a call overflowed the URLSession delegate thread's stack. The listener now sits in a class box
 * (CoreTransferSink.swift), proven on CI by tests/swift/transfer-sink (ci/transfer-sink-check.sh). These pins keep the
 * pattern out of every native file: no closure as the state of a generic lock.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string): string => readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

function swiftFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) out.push(...swiftFiles(abs));
    else if (name.endsWith('.swift')) out.push(abs);
  }
  return out;
}

const appSwift = swiftFiles(path.join(root, 'ios/App/App'));
const texts = appSwift.map((file) => ({ file: path.relative(root, file).replace(/\\/g, '/'), text: readFileSync(file, 'utf8') }));

/** Names declared as closure types anywhere in the app (`typealias Sink = @Sendable (String, String) -> Void`). */
const closureAliases = new Set<string>();
for (const { text } of texts) {
  for (const m of text.matchAll(/typealias\s+(\w+)\s*=\s*([^\n]+)/g)) {
    if (m[1] && m[2]?.includes('->')) closureAliases.add(m[1]);
  }
}

/** A lock state that is a closure (or an optional / tuple holding one): re-wrapped on every withLock. */
function isClosureState(state: string): boolean {
  if (state.includes('->')) return true;
  return state.split(/[^\w.]+/).some((word) => closureAliases.has(word.split('.').pop() ?? ''));
}

/** The state types of generic locks in Swift source (`OSAllocatedUnfairLock<State>`, `Mutex<State>`, `Atomic<…>`). */
function lockStates(code: string): string[] {
  return [...code.matchAll(/(?:OSAllocatedUnfairLock|Mutex|Atomic)<((?:->|[^>\n])+)>/g)].map((m) => m[1] ?? '');
}

describe('download-event listener (stack overflow fix)', () => {
  it('no generic lock in the app holds a closure as its state', () => {
    const offenders: string[] = [];
    for (const { file, text } of texts) {
      const code = text.replace(/\/\/.*$/gm, ''); // comments may name the old pattern
      for (const state of lockStates(code)) {
        if (isClosureState(state)) offenders.push(`${file}: ${state}`);
      }
    }
    expect(closureAliases.has('Sink')).toBe(true); // the scan sees CoreTransferSink's own alias
    expect(isClosureState('Sink?')).toBe(true);
    expect(isClosureState('(@Sendable () -> Void)?')).toBe(true);
    expect(isClosureState('Bool')).toBe(false);
    expect(lockStates('let a = OSAllocatedUnfairLock<(@Sendable () -> Void)?>(initialState: nil)')).toEqual(['(@Sendable () -> Void)?']);
    expect(lockStates('let b = Mutex<Sink?>(nil); let c = OSAllocatedUnfairLock<Box?>(initialState: nil)')).toEqual(['Sink?', 'Box?']);
    expect(offenders).toEqual([]);
  });

  it('the listener lives in a class box, called outside the lock', () => {
    const sink = read('ios/App/App/Native/Core/CoreTransferSink.swift');
    expect(sink).toMatch(/private final class Box: Sendable \{\n\s+let call: Sink/);
    expect(sink).toContain('OSAllocatedUnfairLock<Box?>');
    expect(sink).toMatch(/guard let target = box\.withLock\(\{ \$0 \}\) else \{ return false \}\n\s+target\.call\(event, json\)/);
    expect(sink).not.toMatch(/^import (UIKit|JavaScriptCore|Capacitor)/m); // builds alone in the swiftc check
    const events = read('ios/App/App/Native/Core/NativeHostAPI+Transfers.swift');
    expect(events).toContain('private let sink = CoreTransferSink()');
    expect(events).toContain('sink.set(next)');
    expect(events).toContain('shared.sink.send(event, json)');
    expect(events).not.toMatch(/OSAllocatedUnfairLock<Sink/);
  });

  it('CI proves it with swiftc (300,000 events, 64 KB stacks) and keeps the dSYM for crash reports', () => {
    const check = read('tests/swift/transfer-sink/main.swift');
    expect(check).toContain('let events = 300_000');
    expect(check).toContain('thread.stackSize = 64 * 1024');
    expect(check).toContain('after.depth <= firstDepth + 512');
    const script = read('ci/transfer-sink-check.sh');
    expect(script).toContain('tests/swift/transfer-sink/main.swift ios/App/App/Native/Core/CoreTransferSink.swift');
    const ci = read('.github/workflows/ios.yml');
    expect(ci).toContain('bash ci/transfer-sink-check.sh');
    expect(ci).toContain('path: build/DerivedData-device/Build/Products/Release-iphoneos/App.app.dSYM');
  });
});
