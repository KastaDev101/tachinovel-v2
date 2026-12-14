/**
 * Live Reload (Settings › Developer › Live Reload; `npm run dev:phone`): the shared rules (host allow-list, pairing
 * code, one-build check), the console QR code, the read-only firewall check, the settings screen's helpers, and static
 * guards for the Swift side (no Mac here: CI compiles Swift, these catch a broken rule or hook first).
 * The server itself: tests/live-reload-server.test.ts.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { firewallCommand, judgeFirewall, parseProfiles, parseRules } from '../tools/live-reload/firewall.ts';
import { qrMatrix, qrToText } from '../tools/live-reload/qr.ts';
import { makeSnapshot, tokenMatches } from '../tools/live-reload/server.ts';
import { lanAddresses } from '../tools/dev-phone.ts';
import { checkLiveForm, liveStatusLine, type LiveReloadState } from '../src/ui/native/live-reload.ts';
import {
  checkLiveFiles,
  displayToken,
  isAllowedPeer,
  isPrivateIPv4,
  isSafeLivePath,
  isValidToken,
  LIVE_DEFAULT_PORT,
  LIVE_MANIFEST_VERSION,
  LIVE_MAX_FILES,
  LIVE_TOKEN_ALPHABET,
  LIVE_TOKEN_HEADER,
  LIVE_TOKEN_LENGTH,
  liveLink,
  liveSwapKind,
  manifestProblems,
  normalizeToken,
  parseLiveHost,
} from '../src/ui/native/live-reload-policy.ts';

const read = (rel: string): string => readFileSync(rel, 'utf8');
const NATIVE = 'ios/App/App/Native';

describe('Live Reload: host allow-list', () => {
  it('accepts private (RFC 1918) and link-local IPv4 only', () => {
    for (const ip of ['10.0.0.5', '10.255.255.254', '172.16.0.1', '172.31.200.9', '192.168.1.23', '169.254.10.20']) expect(isPrivateIPv4(ip), ip).toBe(true);
    for (const ip of ['172.15.0.1', '172.32.0.1', '192.169.1.1', '8.8.8.8', '127.0.0.1', '0.0.0.0', '100.64.0.1', '224.0.0.251', '255.255.255.255', '1.2.3.4']) {
      expect(isPrivateIPv4(ip), ip).toBe(false);
    }
  });

  it('refuses malformed and look-alike addresses', () => {
    for (const ip of ['192.168.1', '192.168.1.1.1', '192.168.01.1', '192.168.1.256', '192.168.1.-1', ' 192.168.1.1', '192.168.1.1a', '0x0a.0.0.1', '', 'localhost', 'pc.local', '[::1]']) {
      expect(isPrivateIPv4(ip), ip).toBe(false);
    }
  });

  it('parses what is typed: default port, explicit port, a pasted http:// and trailing slash', () => {
    expect(parseLiveHost('192.168.1.23')).toEqual({ ip: '192.168.1.23', port: LIVE_DEFAULT_PORT });
    expect(parseLiveHost(' 192.168.1.23:5175 ')).toEqual({ ip: '192.168.1.23', port: 5175 });
    expect(parseLiveHost('http://10.0.0.2:8080/')).toEqual({ ip: '10.0.0.2', port: 8080 });
    for (const bad of ['192.168.1.23:0', '192.168.1.23:65536', '192.168.1.23:abc', '8.8.8.8:5174', 'example.com', '192.168.1.23:5174/x', 'https://evil.example/']) {
      expect(parseLiveHost(bad), bad).toBeNull();
    }
  });

  it('the PC server answers loopback and private peers only (IPv4-mapped IPv6 unwrapped)', () => {
    for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '::ffff:192.168.1.40', '10.1.2.3']) expect(isAllowedPeer(a), a).toBe(true);
    for (const a of ['8.8.8.8', '::ffff:8.8.8.8', '2001:db8::1', '', undefined, null]) expect(isAllowedPeer(a), String(a)).toBe(false);
  });
});

describe('Live Reload: pairing code', () => {
  it('normalizes what is typed and accepts only 8 characters of the code alphabet', () => {
    expect(normalizeToken(' abcd-efgh ')).toBe('ABCDEFGH');
    expect(isValidToken('ABCDEFGH')).toBe(true);
    expect(isValidToken('ABCDEFG')).toBe(false);
    expect(isValidToken('ABCDEFGO')).toBe(false); // O is not in the alphabet (0/O confusion)
    expect(isValidToken('ABCDEFG1')).toBe(false);
    expect(displayToken('ABCDEFGH')).toBe('ABCD-EFGH');
  });

  it('the PC compares in constant time after normalizing; empty or different codes never match', () => {
    expect(tokenMatches('ABCDEFGH', 'abcd-efgh')).toBe(true);
    expect(tokenMatches('ABCDEFGH', 'ABCDEFGJ')).toBe(false);
    expect(tokenMatches('ABCDEFGH', 'ABCDEFG')).toBe(false);
    expect(tokenMatches('ABCDEFGH', '')).toBe(false);
    expect(tokenMatches('ABCDEFGH', null)).toBe(false);
    expect(tokenMatches('', '')).toBe(false);
  });

  it('the QR link carries the address and the code', () => {
    expect(liveLink({ ip: '192.168.1.23', port: 5174 }, 'ABCDEFGH')).toBe('tachinovel://live?host=192.168.1.23:5174&code=ABCDEFGH');
  });
});

describe('Live Reload: one build, never two', () => {
  const files = new Map([
    ['index.html', Buffer.from('<html>ui</html>')],
    ['ui-manga.js', Buffer.from('manga()')],
    ['core/core.js', Buffer.from('core()')],
    ['core/lib/manga-host.js', Buffer.from('host()')],
  ]);
  const snap = makeSnapshot(files, '2026-12-10T12:00:00.000Z');
  const got = (m: typeof snap.manifest): Record<string, string> => Object.fromEntries(m.files.map((f) => [f.path, f.sha256]));

  it('a manifest lists every file with its SHA-256 and splits core from UI', () => {
    expect(manifestProblems(snap.manifest)).toEqual([]);
    expect(snap.manifest.v).toBe(LIVE_MANIFEST_VERSION);
    expect(snap.manifest.files.map((f) => f.path)).toEqual(['core/core.js', 'core/lib/manga-host.js', 'index.html', 'ui-manga.js']);
    expect(checkLiveFiles(snap.manifest, got(snap.manifest))).toEqual({ ok: true });
  });

  it('refuses a download where any file comes from another build (hash mismatch)', () => {
    const rebuilt = makeSnapshot(new Map([...files, ['core/core.js', Buffer.from('core(v2)')]]));
    const mixed = { ...got(snap.manifest), 'core/core.js': got(rebuilt.manifest)['core/core.js'] ?? '' };
    const r = checkLiveFiles(snap.manifest, mixed);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toContain('core/core.js is from another build');
  });

  it('refuses missing and unexpected files, and bad manifests', () => {
    const missing = Object.fromEntries(Object.entries(got(snap.manifest)).filter(([p]) => p !== 'index.html'));
    expect(checkLiveFiles(snap.manifest, missing)).toEqual({ ok: false, reason: 'missing index.html' });
    expect(checkLiveFiles(snap.manifest, { ...got(snap.manifest), 'evil.js': 'x' })).toEqual({ ok: false, reason: 'unexpected evil.js' });
    const noCore = makeSnapshot(new Map([['index.html', Buffer.from('x')]]));
    expect(manifestProblems(noCore.manifest)).toContain('missing core/core.js');
    expect(manifestProblems({ ...snap.manifest, v: 2 })[0]).toContain('manifest version 2');
    expect(manifestProblems({ ...snap.manifest, files: [...snap.manifest.files, { path: '../x', sha256: 'a'.repeat(64), size: 1 }] })).toContain('unsafe path "../x"');
  });

  it('a UI-only change reloads the page; a core change restarts the core', () => {
    const uiOnly = makeSnapshot(new Map([...files, ['index.html', Buffer.from('<html>ui v2</html>')]]));
    const coreToo = makeSnapshot(new Map([...files, ['core/lib/manga-host.js', Buffer.from('host(v2)')]]));
    expect(uiOnly.manifest.coreHash).toBe(snap.manifest.coreHash);
    expect(uiOnly.manifest.build).not.toBe(snap.manifest.build);
    expect(liveSwapKind(snap.manifest.coreHash, uiOnly.manifest)).toBe('page');
    expect(liveSwapKind(snap.manifest.coreHash, coreToo.manifest)).toBe('core');
    expect(liveSwapKind(null, snap.manifest)).toBe('core');
  });

  it('only plain relative paths are served', () => {
    for (const p of ['index.html', 'core/core.js', 'core/app/plugins/x-y_z.js']) expect(isSafeLivePath(p), p).toBe(true);
    for (const p of ['', '/etc/passwd', '../x', 'core/../index.html', 'core//x.js', 'a\\b', './x', 'x?y', 'core/ünï.js']) expect(isSafeLivePath(p), p).toBe(false);
  });
});

describe('Live Reload: console QR code', () => {
  it('encodes the pairing link (version 4 for a typical address) with finder patterns in three corners', () => {
    const m = qrMatrix(liveLink({ ip: '192.168.100.200', port: 5174 }, 'ABCDEFGH'));
    expect(m.length).toBe(33);
    const finder = (x0: number, y0: number): boolean[] => [0, 1, 2, 3, 4, 5, 6].map((i) => m[y0]?.[x0 + i] === true);
    expect(finder(0, 0)).toEqual([true, true, true, true, true, true, true]);
    expect(finder(m.length - 7, 0)).toEqual([true, true, true, true, true, true, true]);
    expect(finder(0, m.length - 7)).toEqual([true, true, true, true, true, true, true]);
    expect(m[8]?.[0]).toBeDefined();
    expect(qrMatrix('same')).toEqual(qrMatrix('same'));
  });

  it('prints two module rows per line with a quiet zone, and refuses text too long for version 10', () => {
    const m = qrMatrix('hi');
    const text = qrToText(m).split('\n');
    expect(text).toHaveLength(Math.ceil((m.length + 4) / 2));
    expect(text[0]).toBe('█'.repeat(m.length + 4));
    expect(() => qrMatrix('x'.repeat(300))).toThrow(/Too long/);
  });
});

describe('Live Reload: Windows Firewall check (read-only)', () => {
  const publicProfile = 'Public Profile Settings: \r\n----------------------------------------------------------------------\r\nState                                 ON\r\nFirewall Policy                       BlockInbound,AllowOutbound\r\n\r\nOk.\r\n';
  const privateProfile = publicProfile.replace('Public', 'Private');
  const rule = (name: string, profiles: string, action: string, program = 'C:\\program files\\nodejs\\node.exe', port = 'Any', protocol = 'TCP'): string =>
    `Rule Name:                            ${name}\r\n----------------------------------------------------------------------\r\nEnabled:                              Yes\r\nDirection:                            In\r\nProfiles:                             ${profiles}\r\nProtocol:                             ${protocol}\r\nLocalPort:                            ${port}\r\nProgram:                              ${program}\r\nAction:                               ${action}\r\n`;
  const opts = { port: 5174, nodePath: 'C:\\Program Files\\nodejs\\node.exe', interfaceAlias: 'Wi-Fi' };

  it('reads the profile and the rules', () => {
    expect(parseProfiles(publicProfile)).toEqual([{ profile: 'Public', on: true, blockInbound: true }]);
    const rules = parseRules([rule('Node.js JavaScript Runtime', 'Public', 'Block'), rule('Other', 'Private', 'Allow', 'Any', '5174')].join('\r\n'));
    expect(rules.map((r) => [r.name, r.profiles, r.action, r.localPort])).toEqual([
      ['Node.js JavaScript Runtime', 'Public', 'Block', 'Any'],
      ['Other', 'Private', 'Allow', '5174'],
    ]);
  });

  it('Public network with the Block rules Windows made for node.exe: blocked, fix = Private network + allow rule', () => {
    const v = judgeFirewall(parseProfiles(publicProfile), parseRules(rule('Node.js JavaScript Runtime', 'Public', 'Block')), opts);
    expect(v.state).toBe('blocked');
    expect(v.detail).toContain('Node.js JavaScript Runtime');
    expect(v.command).toBe(
      "Set-NetConnectionProfile -InterfaceAlias 'Wi-Fi' -NetworkCategory Private; New-NetFirewallRule -DisplayName 'TachiNovel Live Reload' -Direction Inbound -Protocol TCP -LocalPort 5174 -Profile Private -Action Allow",
    );
  });

  it('Private network: an allow rule for the port lets it in; none blocks with just the allow command', () => {
    const allowed = judgeFirewall(parseProfiles(privateProfile), parseRules(rule('TachiNovel Live Reload', 'Private', 'Allow', 'Any', '5174')), opts);
    expect(allowed.state).toBe('allowed');
    const blocked = judgeFirewall(parseProfiles(privateProfile), [], opts);
    expect(blocked.state).toBe('blocked');
    expect(blocked.command).toBe(firewallCommand(5174, 'Private', 'Wi-Fi'));
    expect(blocked.command).not.toContain('Set-NetConnectionProfile');
  });

  it('rules for other ports, programs, UDP or disabled rules do not count; a firewall that is off allows', () => {
    const others = [rule('Port 80', 'Private', 'Allow', 'Any', '80'), rule('Other app', 'Private', 'Allow', 'C:\\x.exe'), rule('UDP', 'Private', 'Allow', 'Any', 'Any', 'UDP')].join('\r\n');
    expect(judgeFirewall(parseProfiles(privateProfile), parseRules(others), opts).state).toBe('blocked');
    expect(judgeFirewall(parseProfiles(privateProfile.replace('State                                 ON', 'State                                 OFF')), [], opts).state).toBe('allowed');
    expect(judgeFirewall([], [], opts).state).toBe('unknown');
  });
});

describe('Live Reload: PC addresses and the settings screen', () => {
  it('picks the real home adapter before virtual ones', () => {
    const iface = (address: string) => [{ address, family: 'IPv4' as const, internal: false, netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: `${address}/24` }];
    const found = lanAddresses({ 'vEthernet (WSL)': iface('172.20.0.1'), 'Wi-Fi': iface('192.168.1.23'), Ethernet: iface('10.0.0.7'), Public: iface('8.8.8.8') });
    expect(found.map((a) => a.ip)).toEqual(['192.168.1.23', '10.0.0.7', '172.20.0.1']);
  });

  it('checks the form before sending: address, code (a saved one may stay), and says why not', () => {
    expect(checkLiveForm('192.168.1.23', 'abcd-efgh', false)).toEqual({ host: '192.168.1.23:5174', code: 'ABCDEFGH' });
    expect(checkLiveForm('192.168.1.23:6000', '', true)).toEqual({ host: '192.168.1.23:6000', code: '' });
    expect(checkLiveForm('8.8.8.8', 'ABCDEFGH', false)).toEqual({ error: expect.stringContaining('home-network') as string });
    expect(checkLiveForm('192.168.1.23', '', false)).toEqual({ error: expect.stringContaining('8 letters') as string });
  });

  it('says what runs', () => {
    const base: LiveReloadState = { available: true, on: true, host: '192.168.1.23:5174', codeSet: true, active: true, build: 'abc123abc123', builtAt: null, problem: null, reachable: true };
    expect(liveStatusLine(base)).toBe('Running PC build abc123abc123 from 192.168.1.23:5174.');
    expect(liveStatusLine({ ...base, reachable: false })).toContain('PC offline');
    expect(liveStatusLine({ ...base, active: false, problem: 'Live Reload: PC not found' })).toBe('Live Reload: PC not found');
    expect(liveStatusLine({ ...base, active: false, on: false })).toContain('Off');
  });
});

describe('Live Reload: Swift side (static)', () => {
  const live = read(`${NATIVE}/Core/LiveReload.swift`);
  const sync = read(`${NATIVE}/Core/LiveReloadSync.swift`);
  const plugin = read(`${NATIVE}/Shell/LiveReloadPlugin.swift`);

  it('keeps the same constants as the TypeScript rules', () => {
    expect(live).toContain(`static let defaultPort = ${LIVE_DEFAULT_PORT}`);
    expect(live).toContain(`static let tokenLength = ${LIVE_TOKEN_LENGTH}`);
    expect(live).toContain(`static let tokenAlphabet = "${LIVE_TOKEN_ALPHABET}"`);
    expect(live.toLowerCase()).toContain(`static let tokenheader = "${LIVE_TOKEN_HEADER}"`);
    expect(sync).toContain(`static let version = ${LIVE_MANIFEST_VERSION}`);
    expect(sync).toContain(`static let maxFiles = ${LIVE_MAX_FILES}`);
    expect(live).toContain('static let launchWait: TimeInterval = 2');
  });

  it('allows the same address ranges and checks every file against the manifest', () => {
    expect(live).toContain('n[0] == 10 || (n[0] == 172 && (16...31).contains(n[1])) || (n[0] == 192 && n[1] == 168) || (n[0] == 169 && n[1] == 254)');
    expect(live).toContain('p == "0" || !p.hasPrefix("0")');
    expect(sync).toMatch(/guard sha == file\.sha256, http\.value\(forHTTPHeaderField: "X-Live-Build"\) == build else \{\s*throw LiveReloadError\.changedDuringDownload/);
    expect(sync).toContain('for need in ["index.html", "core/core.js"] where !seen.contains(need)');
    expect(sync).toContain('catch LiveReloadError.changedDuringDownload where attempt < 3');
  });

  it('is personal-flavor only, off by default, and refuses an invalid address or code before any request', () => {
    expect(live).toMatch(/guard personal, saved\.on else \{ return \}/);
    expect(live).toContain('saved["on"] as? Bool ?? false');
    expect(live).toMatch(/guard let host = parseHost\(saved\.host\), isValidToken\(saved\.token\) else/);
    expect(plugin).toContain('guard LiveReload.personal else');
    expect(plugin).toMatch(/guard let host = parseHost\(hostText\), isValidToken\(token\) else/);
  });

  it('the UI and the core load from WebBundle.activeRoot; a new core retires the old JSContext', () => {
    expect(read(`${NATIVE}/Core/WebBundle.swift`)).toContain('static var activeRoot: URL { LiveReload.activeRoot ?? switched.bundle?.root ?? current.root }');
    expect(read(`${NATIVE}/Core/CoreHost.swift`)).toContain('let url = WebBundle.activeRoot.appendingPathComponent("core/core.js")');
    const api = read(`${NATIVE}/Core/NativeHostAPI.swift`);
    expect(read(`${NATIVE}/Core/NativeHostAPI+Bundle.swift`)).toContain('return WebBundle.activeRoot.appendingPathComponent("core", isDirectory: true)');
    expect(api).toContain('func retire()');
    expect(api).toContain('guard !api.retired else { return }');
    expect(api).toContain('guard !retired, timers.removeValue(forKey: id) != nil else { return }');
    expect(read(`${NATIVE}/Core/CoreHost.swift`)).toMatch(/private func rebootForLiveReload\(\) \{[\s\S]*?api\?\.retire\(\)[\s\S]*?boot\(launchReason: "ui"\)/);
    const main = read(`${NATIVE}/Shell/MainViewController.swift`);
    expect(main).toContain('bridge?.registerPluginInstance(LiveReloadPlugin())');
    expect(main).toContain('let root = WebBundle.activeRoot');
    expect(read('ios/App/App/SceneDelegate.swift')).toContain('if LiveReload.handles(url) { return LiveReload.openLink(url) }');
  });

  it('reloads through Capacitor (same origin, CSP untouched), back on the same screen, with a LIVE badge', () => {
    expect(plugin).toContain('WebContentRecoveryState.mark()');
    expect(plugin).toContain('controller.setServerBasePath(path: WebBundle.activeRoot.path)');
    expect(plugin).toContain('"LIVE"');
    expect(plugin).toContain('badge.isUserInteractionEnabled = false');
    expect(plugin).toContain('"Load the app from your PC?"');
  });

  it('Info.plist: local networking only (no arbitrary loads), a Local Network reason; the store flavor strips both', () => {
    const plist = read('ios/App/App/Info.plist');
    expect(plist).toMatch(/<key>NSAllowsLocalNetworking<\/key>\s*<true\/>/);
    expect(plist).toContain('<key>NSLocalNetworkUsageDescription</key>');
    expect(plist).not.toContain('NSAllowsArbitraryLoads');
    const testflight = read('ci/ios-testflight.sh');
    expect(testflight).toContain('for key in NSLocalNetworkUsageDescription NSAppTransportSecurity; do');
  });

  it('fits SwiftLint (600 lines a file, 160 a line), adds no new self captures in @Sendable closures, and is in the project', () => {
    for (const [name, text] of [
      ['LiveReload.swift', live],
      ['LiveReloadSync.swift', sync],
      ['LiveReloadPlugin.swift', plugin],
    ] as const) {
      const lines = text.split('\n');
      expect(lines.length, name).toBeLessThanOrEqual(600);
      expect(lines.filter((l) => l.length > 160), name).toEqual([]);
      expect(text, name).not.toMatch(/\.async \{ \[(weak )?self\]/);
      expect(text, name).not.toMatch(/ == ""| != ""/);
    }
    const project = read('ios/App/App.xcodeproj/project.pbxproj');
    for (const f of ['LiveReload.swift', 'LiveReloadSync.swift', 'LiveReloadPlugin.swift']) expect(project, f).toContain(f);
  });
});
