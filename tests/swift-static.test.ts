/**
 * PC-side guards for CI-only Swift failures (tools/swift-static.ts), and for the simulator UI test's navigation:
 *   - SwiftLint type_body_length (build 421: NativeHostAPI grew to 405 lines and failed the ios-compile job);
 *   - SwiftLint line_length (build 422: a 239-character line in NativeHTTP.swift failed the ios-compile job);
 *   - "sending 'self' risks causing data races" in Capacitor plugins (build 421: LiveReloadPlugin's two
 *     MainActor.assumeIsolated blocks used `bridge`, i.e. self.bridge);
 *   - AppUITests reaching Library only through toLibrary (builds 417-421: after the Settings step the app is in the
 *     Settings section, whose tab bar has no Library tab; the test waited 20 s for one).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { titleCasePatches } from '../tools/v1-design.ts';
import { enforcedSwiftFiles, lineLengthLimits, longLines, longTypes, maskSwift, pluginSelfSends, typeBodies, TYPE_BODY_LIMIT } from '../tools/swift-static.ts';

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

  it('measures lines like SwiftLint line_length: characters, URLs not counted, disable honoured', () => {
    const long = `    let s = "${'é'.repeat(200)}"`;
    expect(longLines(`let a = 1\n${long}\n`, 160)).toEqual([{ line: 2, length: [...long].length }]);
    expect(longLines(`let a = 1\n${long}\n`, 220)).toEqual([]);
    expect(longLines(`    // see https://example.com/${'a'.repeat(300)}\n`, 160)).toEqual([]);
    expect(longLines(`// swiftlint:disable:next line_length\n${long}\n`, 160)).toEqual([]);
    expect(lineLengthLimits('line_length:\n  warning: 160\n  error: 220\n  ignores_urls: true\n\nother: 1\n')).toEqual({ warning: 160, error: 220 });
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

  it('no line is longer than .swiftlint.yml line_length allows (strict: the warning limit fails CI)', () => {
    const limits = lineLengthLimits(read('.swiftlint.yml'));
    expect(limits.warning).toBeGreaterThan(0);
    expect(limits.error).toBeGreaterThanOrEqual(limits.warning);
    const long = files.flatMap((f) => longLines(read(f), limits.warning).map((l) => `${f}:${l.line} ${l.length} characters`));
    expect(long, `wrap or split lines over ${limits.warning} characters (SwiftLint line_length)`).toEqual([]);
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
    // A pushed page (Backup & Restore after the document-picker steps) has no tab bar, so no switcher: back out first
    // (CI 12-11: "Timed out after 20 s waiting for the section switcher" on Backup & Restore).
    expect(toLib.indexOf('try backToTabs()')).toBeGreaterThan(0);
    expect(toLib.indexOf('try backToTabs()')).toBeLessThan(toLib.indexOf('tapSection('));
  });

  it('no label it looks for was renamed to Title Case by the v1 design patches', () => {
    // CI 12-11: "Keep screen awake" became "Keep Screen Awake" (Look A) and the reader-settings step timed out.
    const renamed = titleCasePatches().map((p) => p.why.replace('Title Case: ', '')).filter((from) => test.includes(`"${from}"`) || test.includes(`\\"${from}\\"`));
    expect(renamed).toEqual([]);
  });

  it('the restore step requires the source back, not just the novel', () => {
    // Without the source the novel page lists no chapters and the read step fails far from the cause (CI 12-11).
    expect(test).toContain('element(containing: "Restored 1 novel and 1 source")');
    expect(read('vendor/v1/src/ui/screens/backup-restore.tsx')).toContain("`Restored ${plural(r.novels, 'novel')} and ${plural(r.sources, 'source')}`");
  });

  it('the labels it navigates by exist in the UI', () => {
    expect(read('src/ui/shell/section-bar.tsx')).toContain('aria-label={`Sections (now ${');
    expect(test).toContain('element(beginning: "Sections (now")');
    expect(read('src/ui/shell/back-label.ts')).toContain('`Back to ${t}`');
    expect(read('src/ui/shell/sections.ts')).toMatch(/SECTION_DEFAULT_TAB = \{ novels: 'library'/);
  });
});
