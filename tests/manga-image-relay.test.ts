/**
 * The Manhwa reader's page images on the phone (12-10: some sources showed lists but no pages on build 416):
 *   - page-src.ts points an http(s) page at the native relay tnimg://i?u=<url>&h=<base64 JSON headers>, and keeps
 *     the old path for the PC shell, saved pages, text and web pages;
 *   - MangaImageProxy.swift answers that scheme (registered on the web view, allowed headers only, the app's agent,
 *     shared cookie jar, image check, Access-Control-Allow-Origin * so a canvas may read the pixels);
 *   - one user agent for every web view and native request (a clearance cookie is bound to it), and the verify sheet
 *     closes by itself once a check it showed is gone.
 * Source-level checks only for the Swift side (no Mac here; CI compiles it).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { IPHONE_SAFARI_UA } from '@v1/plugin-host/net.ts';
import { pageRelayUrl, RELAY_GIVE_UP, relayFailed, relayLoaded, resetRelay } from '../src/ui/manga/page-src.ts';
import type { MangaPageImage } from '../src/ui/manga/types.ts';

const root = path.resolve(import.meta.dirname, '..');
const swift = (rel: string): string => readFileSync(path.join(root, 'ios/App/App/Native', rel), 'utf8');

function decode(relay: string): { u: string; h: Record<string, string> } {
  const q = new URL(relay.replace(/^tnimg:/, 'https:')).searchParams;
  return { u: q.get('u') ?? '', h: JSON.parse(atob(q.get('h') ?? '')) as Record<string, string> };
}

describe('page-src: the relay address', () => {
  const page: MangaPageImage = { index: 0, url: 'https://img.example.test/a/1.webp?sig=a+b&x=1', headers: { Referer: 'https://example.test/' } };

  it('carries the exact URL and headers on the phone', () => {
    const r = pageRelayUrl(page, true);
    expect(r).toMatch(/^tnimg:\/\/i\?u=/);
    expect(decode(r ?? '')).toEqual({ u: page.url, h: { Referer: 'https://example.test/' } });
  });

  it('sends an empty header object when the page has none', () => {
    expect(decode(pageRelayUrl({ index: 1, url: 'http://img.example.test/2.jpg' }, true) ?? '').h).toEqual({});
  });

  it('keeps the old path off the phone and for saved, text, web and non-http pages', () => {
    expect(pageRelayUrl(page, false)).toBeNull();
    expect(pageRelayUrl({ ...page, local: { id: 'd', name: '1.jpg' } }, true)).toBeNull();
    expect(pageRelayUrl({ index: 0, url: '', text: 'notes' }, true)).toBeNull();
    expect(pageRelayUrl({ index: 0, url: '', web: 'https://example.test/c/1' }, true)).toBeNull();
    expect(pageRelayUrl({ index: 0, url: 'data:image/png;base64,AAAA' }, true)).toBeNull();
    // home server pages (Bearer token): the relay drops Authorization, so they load through the core
    expect(pageRelayUrl({ index: 0, url: 'https://box.example.ts.net:8445/v1/file/main/manga/a/c/001.webp', headers: { Authorization: 'Bearer t' } }, true)).toBeNull();
  });

  it('falls back to the core path when a header cannot be encoded', () => {
    expect(pageRelayUrl({ ...page, headers: { Referer: 'https://exämple.test/一' } }, true)).toBeNull();
  });

  it('the reader loads relayed pages in CORS mode (canvas-readable) and falls back to the core on error', () => {
    const src = readFileSync(path.join(root, 'src/ui/manga/page-img.tsx'), 'utf8');
    expect(src).toContain('pageRelayUrl(p)');
    expect(src).toMatch(/crossOrigin=\{relayed && src === relayed \? 'anonymous' : undefined\}/);
    // (After the strip loader's own lines: a request it took back is no failure; a failed one frees its slot.)
    expect(src).toMatch(/onError=\{\(e?\) => \{\s*(?:\/\/[^\n]*\s*if \(droppedRef\.current\) return;\s*stripLoaded\([^;]*\);\s*)?(?:if \(relayed && src === relayed\) relayFailed\(\);\s*)?if \(!tried\.current && p\.url\) void viaCore\(\);/);
  });
});

describe('MangaImageProxy.swift', () => {
  const proxy = swift('Shell/MangaImageProxy.swift');

  it('is registered for the scheme page-src.ts uses', () => {
    expect(proxy).toContain('static let scheme = "tnimg"');
    expect(swift('Shell/MainViewController.swift')).toMatch(/setURLSchemeHandler\(Self\.mangaImages, forURLScheme: MangaImageProxy\.scheme\)/);
  });

  it('sends only allowed headers, the app agent and the shared cookie jar', () => {
    expect(proxy).toContain('allowedHeaders: Set<String> = ["referer", "origin", "user-agent", "accept"]');
    expect(proxy).toContain('out.setValue(pluginUserAgent, forHTTPHeaderField: "User-Agent")');
    expect(proxy).toContain('config.httpCookieStorage = .shared');
    expect(proxy).toMatch(/real\.scheme\?\.lowercased\(\) == "https"/);
  });

  it('answers images only, readable from any origin, and caps size and parallel fetches', () => {
    expect(proxy).toContain('fields["Access-Control-Allow-Origin"] = "*"');
    expect(proxy).toMatch(/mime\.hasPrefix\("image\/"\) \|\| sniffed != nil/);
    expect(proxy).toContain('maxBytes = 15 * 1024 * 1024');
    expect(proxy).toMatch(/perHost = \d/);
    // A stopped page is never answered again and its fetch is cancelled.
    expect(proxy).toContain('running.removeValue(forKey: key)?.cancel()');
    expect(proxy).toContain('guard let page = live.removeValue(forKey: job.key) else { return nil }');
  });
});

describe('one user agent, and the verify sheet', () => {
  const fetcher = swift('Core/BrowserFetcher.swift');

  it('the legacy constant is the core default that NativeHTTP swaps for the real agent', () => {
    const legacy = /let legacyUserAgent =\s*"([^"]+)"/.exec(fetcher)?.[1];
    expect(legacy).toBe(IPHONE_SAFARI_UA);
    expect(swift('Core/NativeHTTP.swift')).toContain('v == legacyUserAgent ? pluginUserAgent : v');
    // The agent follows the phone's iOS version instead of a fixed Version/18.6.
    expect(fetcher).toMatch(/let pluginUserAgent: String = \{[\s\S]*operatingSystemVersion[\s\S]*Version\/\\\(v\.majorVersion\)\.\\\(v\.minorVersion\)/);
  });

  it('closes by itself once a check it showed is gone, and Done no longer waits for a full page load', () => {
    expect(fetcher).toContain('case "ok" where self.sawCheck:');
    expect(fetcher).toContain('if self.clearLooks >= 2 { return self.answer(solved: true) }');
    const sheetJs = /private static let checkShownJS =([\s\S]*?)\n\n/.exec(fetcher)?.[1] ?? '';
    expect(sheetJs).not.toContain('readyState');
    expect(fetcher).toMatch(/private func answer\(solved: Bool\) \{\s*guard !answered else \{ return \}/);
  });
});

describe('relay on older builds and busy hosts (12-11 round 5)', () => {
  const page: MangaPageImage = { index: 0, url: 'https://img.example.test/1.jpg' };

  it('stops relaying for this launch after a few failures with no success (a build without it), never after one', () => {
    resetRelay();
    for (let i = 0; i < RELAY_GIVE_UP - 1; i++) relayFailed();
    expect(pageRelayUrl(page, true)).not.toBeNull();
    relayFailed();
    expect(pageRelayUrl(page, true)).toBeNull();
    // A relay that worked once keeps being used (a failed page then is the host, not the build).
    resetRelay();
    relayLoaded();
    for (let i = 0; i < 10; i++) relayFailed();
    expect(pageRelayUrl(page, true)).not.toBeNull();
    resetRelay();
  });

  it('the reader books each relayed load as loaded or failed (falls back to the core either way)', () => {
    const img = readFileSync(path.join(root, 'src/ui/manga/page-img.tsx'), 'utf8').replace(/\r\n/g, '\n');
    expect(img).toContain('if (relayed && src === relayed) relayLoaded();');
    expect(img).toContain('if (relayed && src === relayed) relayFailed();\n        if (!tried.current && p.url) void viaCore();');
  });

  it('a host answering 429/503 cools down: Retry-After (or 2 s doubling to 60 s), long waits fail over to the core', () => {
    const proxy = swift('Shell/MangaImageProxy.swift');
    expect(proxy).toContain('if status == 429 || status == 503 {');
    expect(proxy).toContain('let wait = min(60, retryAfter ?? 2 * pow(2, Double(min(count, 6) - 1)))');
    expect(proxy).toContain('if let until = coolUntil[host], until > Date() { return holdForCool(host, until: until) }');
    expect(proxy).toContain('nonisolated static let maxHold: TimeInterval = 10');
    expect(proxy).toContain('live.removeValue(forKey: job.key)?.didFailWithError(URLError(.resourceUnavailable))');
    expect(proxy).toContain('if (200..<300).contains(status) { strikes[job.host] = nil }');
    // State changes stay on the main thread.
    expect(proxy).toContain('DispatchQueue.main.async { MainActor.assumeIsolated { self.cool(job.host, retryAfter: wait) } }');
  });
});
