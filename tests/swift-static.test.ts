/**
 * PC-side guards for CI-only Swift failures (tools/swift-static.ts), and for the simulator UI test's navigation:
 *   - SwiftLint type_body_length (build 421: NativeHostAPI grew to 405 lines and failed the ios-compile job);
 *   - "sending 'self' risks causing data races" in Capacitor plugins (build 421: LiveReloadPlugin's two
 *     MainActor.assumeIsolated blocks used `bridge`, i.e. self.bridge);
 *   - AppUITests reaching Library only through toLibrary (builds 417-421: after the Settings step the app is in the
 *     Settings section, whose tab bar has no Library tab; the test waited 20 s for one).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { enforcedSwiftFiles, longTypes, maskSwift, pluginSelfSends, typeBodies, TYPE_BODY_LIMIT } from '../tools/swift-static.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (p: string): string => readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');

describe('the Swift scanner', () => {
  it('blanks comments and string contents, keeps interpolations as code and newlines in place', () => {
    const src = 'let a = "{ \\(f("}")) }" // {\n/* { /* } */ } */ let b = 1\nlet c = """\n{\n"""\n';
    const masked = maskSwift(src);
    expect(masked.split('\n').length).toBe(src.split('\n').length);
    expect(masked).not.toContain('//');
    expect(masked.replace(/[^{}]/g, '')).toBe('');
    expect(masked).toContain('f(');
    expect(masked).toContain('let b = 1');
    // A multi-line string's lines still count as code (SwiftLint counts them).
    expect(masked.split('\n')[3]!.trim()).toBe('x');
  });

  it('counts a type body like SwiftLint: no blank or comment-only lines, nested types inside, extensions not', () => {
    const body = (n: number): string => Array.from({ length: n }, (_, i) => `    let v${i} = ${i} // note\n\n    // only a comment`).join('\n');
    const src = `/// Doc\nfinal class Big: NSObject, Proto {\n${body(5)}\n    struct Inner {\n        let x = "}"\n    }\n    class func make() -> Big { Big() }\n}\nextension Big {\n${body(50)}\n}\n`;
    const types = typeBodies(src);
    expect(types.map((t) => `${t.kind} ${t.name} ${t.line} ${t.lines}`)).toEqual(['class Big 2 9', 'struct Inner 18 1']);
    expect(longTypes(src, 8).map((t) => t.name)).toEqual(['Big']);
    expect(longTypes(`// swiftlint:disable:next type_body_length\n${src}`, 8)).toEqual([]);
  });

  it('finds a plugin sending self into the main actor, and accepts a captured bridge', () => {
    const plugin = (inner: string, before = ''): string =>
      `public class P: CAPPlugin, CAPBridgedPlugin {\n    @objc private func f() {\n${before}        MainActor.assumeIsolated {\n${inner}\n        }\n    }\n}\n`;
    expect(pluginSelfSends(plugin('            guard let v = bridge?.viewController?.view else { return }'))).toHaveLength(1);
    expect(pluginSelfSends(plugin('            self.load()'))).toHaveLength(1);
    expect(pluginSelfSends(plugin('            guard let v = bridge?.viewController?.view else { return }', '        let bridge = self.bridge\n'))).toEqual([]);
    expect(pluginSelfSends(plugin('            PrivacyCover.shared.enabled = on // self'))).toEqual([]);
    // A main-actor class may use self there.
    expect(pluginSelfSends(`@MainActor\n${plugin('            self.load()')}`.replace('@MainActor\npublic', '@MainActor public'))).toEqual([]);
  });
});

describe('the app\'s Swift (what CI enforces)', () => {
  const files = enforcedSwiftFiles();

  it('covers the app target and the UI tests, not the report-only voice code', () => {
    expect(files).toContain('ios/App/App/Native/Core/NativeHostAPI.swift');
    expect(files).toContain('ios/App/AppUITests/AppUITests.swift');
    expect(files.some((f) => f.includes('/Narration/') || f.includes('/Voice/'))).toBe(false);
  });

  it(`no class, struct, enum or actor body is over ${TYPE_BODY_LIMIT} lines (SwiftLint type_body_length)`, () => {
    const long = files.flatMap((f) => longTypes(read(f)).map((t) => `${f}:${t.line} ${t.kind} ${t.name}: ${t.lines} lines`));
    expect(long, 'move a cohesive group into an extension (its own file: node tools/ios-project.ts)').toEqual([]);
  });

  it('no Capacitor plugin sends self into MainActor.assumeIsolated (Swift 6 data-race error)', () => {
    const sends = files.flatMap((f) => pluginSelfSends(read(f)).map((s) => `${f}:${s.line} ${s.reason}`));
    expect(sends).toEqual([]);
  });

  it('the split-out NativeHostAPI+Bundle.swift is registered in the Xcode project', () => {
    expect(read('ios/App/App.xcodeproj/project.pbxproj')).toContain('path = "Core/NativeHostAPI+Bundle.swift"');
  });
});

describe('simulator UI test navigation (ios/App/AppUITests/AppUITests.swift)', () => {
  const test = read('ios/App/AppUITests/AppUITests.swift');

  it('reaches Library only through toLibrary, which switches to Web Novels first', () => {
    // Library is a Web Novels tab: from the Settings section (where the restore and Settings steps end, and where
    // the app reopens if it was closed there) it isn't in the tab bar.
    const direct = [...test.matchAll(/tapTab\("Library"/g)].map((m) => test.lastIndexOf('private func ', m.index));
    const toLibrary = test.indexOf('private func toLibrary(');
    expect(toLibrary).toBeGreaterThan(0);
    expect(direct.every((start) => start === toLibrary)).toBe(true);
    const toLib = test.slice(toLibrary, test.indexOf('\n    }\n', toLibrary));
    expect(toLib).toContain('tapSection("Web Novels", until: element(label: "Library"))');
  });

  it('the labels it navigates by exist in the UI', () => {
    expect(read('src/ui/shell/section-bar.tsx')).toContain('aria-label={`Sections (now ${');
    expect(test).toContain('element(beginning: "Sections (now")');
    expect(read('src/ui/shell/back-label.ts')).toContain('`Back to ${t}`');
    expect(read('src/ui/shell/sections.ts')).toMatch(/SECTION_DEFAULT_TAB = \{ novels: 'library'/);
  });
});
