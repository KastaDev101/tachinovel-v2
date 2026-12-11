/**
 * Static guards for the Swift side of the 2026-12-10 audit fixes (no Mac here: CI compiles Swift, these catch a
 * regression before a cloud build does).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const NATIVE = 'ios/App/App/Native';
const read = (rel: string): string => readFileSync(`${NATIVE}/${rel}`, 'utf8');
const lines = (text: string): number => text.split('\n').length - (text.endsWith('\n') ? 1 : 0);

describe('audit 2026-12-10: native fixes', () => {
  it('H1/H2: the HLS files fit SwiftLint (600 lines) and topQuality is computed, not a stored non-Sendable static', () => {
    for (const f of ['Shell/GalleryHLS.swift', 'Shell/GalleryHLSPlaylist.swift', 'Shell/GalleryHLSFallback.swift', 'Core/RenderHostGuard.swift', 'Shell/VideoOverlay.swift']) {
      expect(lines(read(f)), f).toBeLessThanOrEqual(600);
    }
    const fallback = read('Shell/GalleryHLSFallback.swift');
    expect(fallback).toMatch(/static var topQuality: \[String: Any\] \{/);
    expect(fallback).not.toMatch(/static let topQuality/);
    const project = readFileSync('ios/App/App.xcodeproj/project.pbxproj', 'utf8');
    for (const f of ['GalleryHLSPlaylist.swift', 'RenderHostGuard.swift']) expect(project, f).toContain(f);
  });

  it('M2/L1/M6: anime downloads track tasks by id, wait for adoption, report a full disk as NO_SPACE, and prune', () => {
    const dl = read('Anime/AnimeAssetDownloads.swift');
    expect(dl).toContain('superseded');
    expect(dl).toContain('func whenAdopted() async');
    expect(dl).toContain('"NO_SPACE"');
    expect(read('Anime/AnimeDownloadsPlugin.swift')).toContain('CAPPluginMethod(name: "prune"');
    expect(read('Anime/AnimeDownloadStore.swift')).toContain('static func prune(keep: Set<String>');
  });

  it('L4: the render route is https only and refuses local hosts (also after redirects)', () => {
    const fetcher = read('Core/BrowserFetcher.swift');
    expect(fetcher).toContain('PublicHost.isLocalName(host)');
    expect(fetcher).toContain('parts.scheme = "https"');
    expect(fetcher).toContain('web.navigationDelegate = navigationGuard');
    expect(fetcher).toContain('await PublicHost.check(host)');
  });

  it('L5: Smooth Motion steps aside for HDR video (and says why)', () => {
    const overlay = read('Shell/VideoOverlay.swift');
    expect(overlay).toContain('enum VideoHDR');
    expect(overlay).toContain('the video is HDR');
    expect(overlay).toMatch(/guard checked else \{ return \}/);
  });
});
