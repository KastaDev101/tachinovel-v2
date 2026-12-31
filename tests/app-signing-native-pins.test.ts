/**
 * App signing: the host API names the core calls are pinned against the Swift that answers them (static reads: no Mac
 * here, CI compiles the Swift and runs tests/swift/app-signing). A rename on either side fails here, not on the phone.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string): string => readFileSync(path.join(root, rel), 'utf8');
const CORE = 'ios/App/App/Native/Core';

describe('app signing host API: the core and the Swift agree', () => {
  it('the contract declares both members as optional (older builds lack them) and the core feature-detects them', () => {
    const api = read('src/core/native-api.ts');
    expect(api).toMatch(/\n {2}appSigning\?\(\): string;/);
    expect(api).toMatch(/\n {2}signingReminder\?\(json: string\): void;/);
    const core = read('src/core/signing.ts');
    expect(core).toMatch(/typeof d\.host\.appSigning === 'function'/);
    expect(core).toMatch(/typeof d\.host\.signingReminder === 'function'/);
    expect(core).toContain("d.host.ui.openUrl('altstore://')");
  });

  it('NativeHostAPI sets both on __native with the contract’s arities, and openUrl lets exactly altstore:// through', () => {
    const host = read(`${CORE}/NativeHostAPI.swift`);
    const make = host.slice(host.indexOf('func makeObject('), host.indexOf('private func browserRenderFunction'));
    expect(make).toContain('set(obj, "appSigning", appSigningFunction())');
    expect(make).toContain('set(obj, "signingReminder", signingReminderFunction())');
    expect(host).toMatch(/url\.scheme == "https" \|\| url\.scheme == "http" \|\| s == "altstore:\/\/" else \{ return \}/);
    const ext = read(`${CORE}/NativeHostAPI+Signing.swift`);
    expect(ext).toMatch(/let read: @convention\(block\) \(\) -> String = \{ AppSigning\.current\(\) \?\? "" \}/);
    expect(ext).toMatch(/let remind: @convention\(block\) \(String\) -> Void = \{ json in AppSigningReminder\.set\(json\) \}/);
  });

  it('the reminder uses the existing notification permission only (never a prompt) and replaces its one request', () => {
    const ext = read(`${CORE}/NativeHostAPI+Signing.swift`);
    expect(ext).not.toMatch(/requestAuthorization/);
    expect(ext).toMatch(/authorizationStatus == \.authorized \|\| settings\.authorizationStatus == \.provisional/);
    expect(ext).toMatch(/removePendingNotificationRequests\(withIdentifiers: \[id\]\)/);
    // The core's JSON keys are the ones Swift reads.
    for (const k of ['at', 'title', 'body']) expect(ext).toContain(`o["${k}"]`);
    expect(read('src/core/signing.ts')).toMatch(/JSON\.stringify\(\{ at, title: .*, body: /);
  });

  it('AppSigning reads the profile’s plist and the dates the core parses, with Foundation only', () => {
    const swift = read(`${CORE}/AppSigning.swift`);
    expect([...swift.matchAll(/^import (\w+)/gm)].map((m) => m[1])).toEqual(['Foundation']);
    expect(swift).toContain('Data("<?xml".utf8)');
    expect(swift).toContain('Data("</plist>".utf8)');
    expect(swift).toContain('PropertyListSerialization.propertyList(from: xml');
    expect(swift).toContain('p["ExpirationDate"] as? Date');
    expect(swift).toContain('appendingPathComponent("embedded.mobileprovision")');
    expect(swift).toMatch(/\["expiresAt": /);
    expect(read('src/core/signing.ts')).toMatch(/\{ expiresAt\?: unknown \}/);
  });

  it('both files are in the Xcode project, and CI compiles and runs the parse checks', () => {
    const pbx = read('ios/App/App.xcodeproj/project.pbxproj');
    expect(pbx).toContain('AppSigning.swift in Sources');
    expect(pbx).toContain('NativeHostAPI+Signing.swift in Sources');
    expect(read('ci/app-signing-check.sh')).toContain('swiftc -O -o build/app-signing-check tests/swift/app-signing/main.swift ios/App/App/Native/Core/AppSigning.swift');
    expect(read('.github/workflows/ios.yml')).toContain('bash ci/app-signing-check.sh');
    const check = read('tests/swift/app-signing/main.swift');
    expect(check).toContain('<key>ExpirationDate</key>');
    expect(check).toContain('AppSigning.current(appFolder: folder)');
  });

  it('the core wires the calls with the home server’s status, and the UI is in the personal flavor only', () => {
    expect(read('src/core/core.ts')).toContain('createSigningCalls({ host, server: vault ? () => vault.altserverStatus() : null');
    expect(read('src/core/vault/shim.ts')).toContain("s.client.call<unknown>('GET', '/v1/altserver/status', { fast: true })");
    expect(read('tools/build.ts')).toMatch(/opts\.flavor === 'personal' \? \[[^\]]*\.\.\.signingPatches\(\)/);
    expect(read('src/ui/main.ts')).toMatch(/if \(__FLAVOR__ === 'personal'\) \{[^}]*installSigningUi\(\)/);
  });
});
