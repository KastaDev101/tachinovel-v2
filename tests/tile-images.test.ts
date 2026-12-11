/**
 * Cover tiles at their own pixel size (perf round 4, 2026-12-11). Grid covers on the phone load through the native
 * image relay with &t=<w>x<h> (src/ui/tile-image.ts → MangaImageProxy.swift + TileImageScaler.swift): ImageIO decodes
 * the picture just big enough to cover the tile, first frame of an animation, off the main thread, kept on disk; a
 * picture already about the tile's size passes through. Swift only compiles in CI, so these pin the PC-side mirror of
 * the size rule to the Swift text, the relay route, the wiring in every grid (v1 covers through a build-time patch,
 * ERO tiles, anime posters) and the fallbacks. The decode numbers (perf/tile_decode.py on the worst covers, private
 * repo) are in docs/perf or the perf ledger; the size cases below are those covers' pixel sizes.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }));

const { overHex, parseCssColor, probeTileImages, refreshTileBackgrounds, tileBackground, tileBox, tileImageUrl, tileImagesOn, tileLongSide, watchTileScheme } = await import('../src/ui/tile-image.ts');
const { coverTileUrl } = await import('../src/ui/tile-covers.ts');
const { tileCoverPatches } = await import('../tools/v1-tile-covers.ts');

const root = path.resolve(import.meta.dirname, '..');
const read = (p: string): string => readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
const SHELL = 'ios/App/App/Native/Shell';
const scaler = read(`${SHELL}/TileImageScaler.swift`);
const proxy = read(`${SHELL}/MangaImageProxy.swift`);

/** An iPhone 16 Pro: 440 pt wide at 3x. */
const PHONE = { css: 440, dpr: 3 };
const mb = (w: number, h: number): number => Math.round(((w * h * 4) / 2 ** 20) * 10) / 10;

describe('tile size', () => {
  it('is the column share of the screen in device pixels, rounded up to 48 px steps and clamped like TileBox.parse', () => {
    expect(tileBox(3, 1.5, PHONE.css, PHONE.dpr)).toEqual({ w: 480, h: 672 });
    expect(tileBox(2, 4 / 3, PHONE.css, PHONE.dpr)).toEqual({ w: 672, h: 912 });
    expect(tileBox(1, 9 / 16, PHONE.css, PHONE.dpr)).toEqual({ w: 1344, h: 768 });
    expect(tileBox(1, 3, 2000, 3)).toEqual({ w: 2048, h: 2048 });
    expect(tileBox(50, 1, 100, 1)).toEqual({ w: 48, h: 48 });
    expect(scaler).toContain('(16...2048).contains(w), (16...2048).contains(h)');
  });

  it('decodes the worst covers measured to the size that covers the tile, and passes small ones through', () => {
    const manga = tileBox(3, 1.5, PHONE.css, PHONE.dpr);
    const gallery = tileBox(2, 4 / 3, PHONE.css, PHONE.dpr);
    // A 2667 x 4000 poster: 40.7 MB of bitmap for a 480 px tile → 480 x 720.
    expect(tileLongSide(manga, 2667, 4000)).toBe(720);
    expect(mb(2667, 4000)).toBe(40.7);
    expect(mb(480, 720)).toBe(1.3);
    // A landscape 2400 x 1600 photo in a portrait 3:4 tile: the height decides (object-fit: cover).
    expect(tileLongSide(gallery, 2400, 1600)).toBe(1368);
    // An 1024 x 1536 cover: 6 MB → 1.3 MB.
    expect(tileLongSide(manga, 1024, 1536)).toBe(720);
    // Already about the tile's size (within 25 %): untouched, no re-encode.
    expect(tileLongSide(manga, 500, 700)).toBeNull();
    expect(tileLongSide(manga, 320, 448)).toBeNull();
    // Never upscaled.
    expect(tileLongSide(gallery, 300, 400)).toBeNull();
    expect(tileLongSide(manga, 0, 100)).toBeNull();
  });

  it('mirrors TileBox.longSide in TileImageScaler.swift', () => {
    expect(scaler).toContain('func longSide(width: Int, height: Int, slack: Double = 1.25) -> Int?');
    expect(scaler).toContain('let scale = max(Double(self.width) / Double(width), Double(self.height) / Double(height))');
    expect(scaler).toContain('guard scale * slack < 1 else { return nil }');
    expect(scaler).toContain('return Int((Double(max(width, height)) * scale).rounded(.up))');
    expect(read('src/ui/tile-image.ts')).toContain('const scale = Math.max(box.w / width, box.h / height);');
  });
});

describe('relay address', () => {
  it('is tnimg://i?u=&t=[&h=] on the phone, null elsewhere or for non-http pictures', () => {
    const box = { w: 480, h: 672 };
    expect(tileImageUrl('https://img.example/c.jpg', box, undefined, false)).toBeNull();
    expect(tileImageUrl('covers/local.webp', box, undefined, true)).toBeNull();
    expect(tileImageUrl(undefined, box, undefined, true)).toBeNull();
    expect(tileImageUrl('https://img.example/c.jpg?x=1&y=2', box, undefined, true)).toBe('tnimg://i?u=https%3A%2F%2Fimg.example%2Fc.jpg%3Fx%3D1%26y%3D2&t=480x672');
    const withHeaders = tileImageUrl('https://img.example/c.jpg', box, { Referer: 'https://site.example/' }, true);
    const h = new URL(withHeaders!.replace('tnimg://', 'http://')).searchParams.get('h');
    expect(JSON.parse(atob(h!))).toEqual({ Referer: 'https://site.example/' });
    // A header value btoa can't encode: the caller keeps the plain address.
    expect(tileImageUrl('https://img.example/c.jpg', box, { Referer: 'https://例え.example/' }, true)).toBeNull();
  });

  it('carries the colour behind the tile (b=, rrggbb only) so a faint badge is drawn over what the screen shows', () => {
    const box = { w: 480, h: 672 };
    expect(tileImageUrl('https://img.example/c.jpg', box, undefined, true, 'efefef')).toBe('tnimg://i?u=https%3A%2F%2Fimg.example%2Fc.jpg&t=480x672&b=efefef');
    expect(tileImageUrl('https://img.example/c.jpg', box, undefined, true, 'red')).toBe('tnimg://i?u=https%3A%2F%2Fimg.example%2Fc.jpg&t=480x672');
  });

  it('gives v1 covers a third of the screen, the series page cover half of it', () => {
    const grid = coverTileUrl('https://img.example/c.jpg', 'cover', true)!;
    const hero = coverTileUrl('https://img.example/c.jpg', 'hero-cover', true)!;
    const t = (u: string): number => Number(/&t=(\d+)x/.exec(u)![1]);
    expect(t(hero)).toBeGreaterThan(t(grid));
    expect(coverTileUrl('https://img.example/c.jpg', 'cover', false)).toBeNull();
  });
});

describe('the colour behind a tile, per colour scheme', () => {
  it('reads WebKit computed colours and composites a translucent tile background over the page', () => {
    expect(parseCssColor('rgb(228, 226, 234)')).toEqual([228, 226, 234, 1]);
    expect(parseCssColor('rgba(255, 255, 255, 0.085)')).toEqual([255, 255, 255, 0.085]);
    expect(parseCssColor('rgb(27 27 31 / 7%)')).toEqual([27, 27, 31, 0.07]);
    expect(parseCssColor('color(display-p3 1 0 0)')).toBeNull();
    // Measured in the app build (WebKit): ERO tile = --fill-3 over the page, light ffffff -> efefef, dark 000 -> 161616.
    expect(overHex([27, 27, 31, 0.07], [255, 255, 255, 1])).toBe('efefef');
    expect(overHex([255, 255, 255, 0.085], [0, 0, 0, 1])).toBe('161616');
  });

  it("probes the tile's own classes over the page colour, once per scheme; a scheme change measures again", () => {
    let dark = false;
    const styles: Record<string, string> = { body: 'rgb(255, 255, 255)', root: 'rgba(0, 0, 0, 0)', 'tn-m-tile': 'rgba(27, 27, 31, 0.07)' };
    let probes = 0;
    const doc = {
      documentElement: { tag: 'root', getAttribute: () => null },
      body: { tag: 'body', appendChild: () => void probes++ },
      createElement: () => ({ className: '', style: {} as Record<string, string>, setAttribute: () => {}, remove: () => {} }),
    };
    vi.stubGlobal('document', doc);
    vi.stubGlobal('matchMedia', () => ({ matches: dark }));
    vi.stubGlobal('getComputedStyle', (el: { tag?: string; className?: string }) => ({ backgroundColor: el.tag === 'body' ? styles['body'] : el.tag === 'root' ? styles['root'] : (styles[el.className ?? ''] ?? 'rgba(0, 0, 0, 0)') }));
    try {
      expect(tileBackground('tn-m-tile')).toBe('efefef');
      expect(tileBackground('tn-m-tile')).toBe('efefef');
      expect(probes).toBe(1);
      dark = true;
      styles['body'] = 'rgb(0, 0, 0)';
      styles['tn-m-tile'] = 'rgba(255, 255, 255, 0.085)';
      expect(tileBackground('tn-m-tile')).toBe('161616');
      expect(probes).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('every tile kind passes its own background: v1 covers, ERO tiles, anime posters', () => {
    expect(read('src/ui/tile-covers.ts')).toContain('tileImageUrl(url, box, undefined, native, native ? tileBackground(kind) : undefined)');
    expect(read('src/ui/media/media-ui.ts')).toContain("tileImageUrl(url, tileBox(2, 4 / 3), source?.imageHeaders, true, tileBackground('tn-m-tile'))");
    expect(read('src/ui/anime/common.tsx')).toContain("tileBackground(`an-poster ${cls ?? ''}`.trim())");
  });
});

describe('a scheme or Appearance change re-points the tiles already on screen', () => {
  /** A fake page: an ERO tile, a v1 cover and a reader page, each img inside its own background element. */
  function page() {
    const theme = { dark: false, appearance: null as string | null };
    const bg = (light: string, dark: string) => () => (theme.appearance === 'dark' || (theme.appearance !== 'light' && theme.dark) ? dark : light);
    const screen = { bg: bg('rgb(255, 255, 255)', 'rgb(0, 0, 0)'), parentElement: null };
    const tile = { bg: bg('rgba(27, 27, 31, 0.07)', 'rgba(255, 255, 255, 0.085)'), parentElement: screen };
    const cover = { bg: bg('rgb(228, 226, 234)', 'rgb(31, 31, 35)'), parentElement: screen };
    const img = (parent: unknown, src: string) => {
      const el = { src, parentElement: parent, getAttribute: () => el.src, setAttribute: (_: string, v: string) => void (el.src = v) };
      return el;
    };
    const ero = img(tile, 'tnimg://i?u=https%3A%2F%2Fa.example%2F1.jpg&t=672x912&b=efefef');
    const cov = img(cover, 'tnimg://i?u=https%3A%2F%2Fa.example%2F2.jpg&t=480x720&b=e4e2ea');
    const reader = img(screen, 'tnimg://i?u=https%3A%2F%2Fa.example%2Fp1.jpg&h=e30%3D');
    let onMedia: (() => void) | undefined;
    let onAttr: (() => void) | undefined;
    let observed: unknown;
    const doc = {
      documentElement: { getAttribute: () => theme.appearance },
      querySelectorAll: () => [ero, cov, reader],
    };
    vi.stubGlobal('getComputedStyle', (el: { bg?: () => string }) => ({ backgroundColor: el.bg?.() ?? 'rgba(0, 0, 0, 0)' }));
    vi.stubGlobal('matchMedia', () => ({ matches: theme.dark, addEventListener: (_: string, f: () => void) => void (onMedia = f), removeEventListener: () => {} }));
    vi.stubGlobal(
      'MutationObserver',
      class {
        constructor(f: () => void) {
          onAttr = f;
        }
        observe(_: unknown, o: unknown) {
          observed = o;
        }
        disconnect() {}
      },
    );
    return { theme, doc: doc as unknown as Document, ero, cov, reader, fire: { media: () => onMedia?.(), attr: () => onAttr?.() }, observed: () => observed };
  }

  it('the system going dark switches every tile to its dark colour; reader pages stay as they are', () => {
    const p = page();
    try {
      expect(refreshTileBackgrounds(p.doc)).toBe(0);
      p.theme.dark = true;
      expect(refreshTileBackgrounds(p.doc)).toBe(2);
      expect(p.ero.src).toContain('&b=161616');
      expect(p.cov.src).toContain('&b=1f1f23');
      expect(p.reader.src).toBe('tnimg://i?u=https%3A%2F%2Fa.example%2Fp1.jpg&h=e30%3D');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('listens to prefers-color-scheme and the Appearance attribute, and refreshes after each', async () => {
    vi.useFakeTimers();
    const p = page();
    try {
      const stop = watchTileScheme(p.doc);
      expect(p.observed()).toEqual({ attributes: true, attributeFilter: ['data-appearance'] });
      // Settings › Appearance › Dark on a light phone.
      p.theme.appearance = 'dark';
      p.fire.attr();
      await vi.advanceTimersByTimeAsync(60);
      expect(p.ero.src).toContain('&b=161616');
      // Back to System, then the phone itself goes dark: same colours; then light again.
      p.theme.appearance = null;
      p.fire.attr();
      await vi.advanceTimersByTimeAsync(60);
      expect(p.ero.src).toContain('&b=efefef');
      p.theme.dark = true;
      p.fire.media();
      await vi.advanceTimersByTimeAsync(60);
      expect(p.cov.src).toContain('&b=1f1f23');
      stop();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('is started once at launch on the phone, for every tile kind', () => {
    expect(read('src/ui/tile-covers.ts')).toMatch(/void probeTileImages\(\);\n[^\n]*\n\s+watchTileScheme\(\);/);
  });
});

describe('older app builds (Live Reload of a newer UI)', () => {
  it('a 1 x 1 probe picture decides: loaded = tile sizes on, failed = plain addresses', async () => {
    const made: { src: string; onload: (() => void) | null; onerror: (() => void) | null; naturalWidth: number }[] = [];
    vi.stubGlobal(
      'Image',
      class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        naturalWidth = 0;
        set src(v: string) {
          made.push(this);
          (this as unknown as { s: string }).s = v;
          // An older relay: tnimg://i without u= fails (MangaImageProxy.upstream returns nil → badURL).
          queueMicrotask(() => this.onerror?.());
        }
      },
    );
    // The store flavor has no tnimg: relay (and no CSP entry for it): never probes.
    expect(await probeTileImages(true, false)).toBe(false);
    expect(made).toHaveLength(0);
    expect(await probeTileImages(true, true)).toBe(false);
    expect(made).toHaveLength(1);
    expect((made[0] as unknown as { s: string }).s).toBe('tnimg://i?probe=tile');
    expect(tileImagesOn()).toBe(false);
    // Asked again: the same answer, one probe per launch.
    expect(await probeTileImages(true, true)).toBe(false);
    expect(made).toHaveLength(1);
    vi.unstubAllGlobals();
    // The PC shell: never.
    expect(await probeTileImages(false)).toBe(false);
  });

  it('this build answers the probe with a 1 x 1 PNG before parsing an address', () => {
    expect(scaler).toContain('static let probePNG = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=")');
    expect(proxy).toContain('return items.contains { $0.name == "probe" && $0.value == "tile" }');
    expect(proxy.indexOf('Self.isTileProbe(urlSchemeTask.request)')).toBeLessThan(proxy.indexOf('guard let request = Self.upstream(urlSchemeTask.request)'));
    expect(read('src/ui/tile-covers.ts')).toContain('void probeTileImages();');
    expect(read('src/ui/tile-image.ts')).toContain('native = tileImagesOn()');
  });
});

describe('native relay (Swift, compiled by CI)', () => {
  it('decodes with an ImageIO thumbnail at the needed size, first frame only, honouring EXIF rotation', () => {
    expect(scaler).toContain('CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)');
    expect(scaler).toContain('kCGImageSourceThumbnailMaxPixelSize: long');
    expect(scaler).toContain('kCGImageSourceCreateThumbnailWithTransform: true');
    expect(scaler).toContain('kCGImageSourceCreateThumbnailFromImageAlways: true');
    expect(scaler).toContain('[kCGImageSourceShouldCache: false]');
    // Animations are always reduced to their first frame, even when already small.
    expect(scaler).toContain('box.longSide(width: width, height: height) ?? (animated ? max(width, height) : nil)');
    expect(scaler).toContain('(5...8).contains(orientation) { swap(&width, &height) }');
  });

  it('works off the main thread, JPEG unless transparency would show (by the pixels, not the site), LRU on disk', () => {
    expect(scaler).toContain('queue.maxConcurrentOperationCount = 2');
    expect(scaler).toContain('queue.qualityOfService = .utility');
    // Faint alpha: JPEG over the colour behind the tile (b=); without it the tile keeps its alpha (PNG).
    expect(scaler).toContain('let faintOver = alpha == .faint ? background.flatMap { flattened(image, over: $0) } : nil');
    expect(scaler).toContain('let photo = alpha == .opaque || faintOver != nil');
    expect(scaler).toContain('return encode(image, over: box.background)');
    expect(scaler).toContain('context.setFillColor(CGColor(srgbRed: channel(16), green: channel(8), blue: channel(0), alpha: 1))');
    // One disk copy per colour (a scheme change never shows the other scheme's flattening).
    expect(scaler).toContain('Data("v2|\\(box.width)x\\(box.height)|\\(back)|\\(url)".utf8)');
    expect(scaler).toContain('let color = background.flatMap { $0.count == 6 ? UInt32($0, radix: 16) : nil }');
    expect(proxy).toContain('background: items.first(where: { $0.name == "b" })?.value)');
    expect(scaler).toContain('static let visibleShare = 0.01');
    expect(scaler).toContain('static let holeAlpha: UInt8 = 128');
    expect(scaler).toContain('if value < holeAlpha { return .visible }');
    expect(scaler).toContain('bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue');
    // Never chosen by site or host: the scaler is never told which one a picture came from.
    expect(scaler).not.toMatch(/sourceId|siteId|\.host\b/);
    expect(scaler).toContain('appendingPathComponent("tnthumb", isDirectory: true)');
    expect(scaler).toContain('static let diskCap = 200 * 1024 * 1024');
    expect(scaler).toContain('try? FileManager.default.setAttributes([.modificationDate: Date()]');
    expect(scaler).toContain('SHA256.hash(');
    expect(scaler).not.toMatch(/DispatchQueue\.main\.sync/);
  });

  it('the relay reads t=, answers from disk first, scales a fetched tile before answering, other pages unchanged', () => {
    expect(proxy).toContain('TileBox.parse(items.first(where: { $0.name == "t" })?.value, background:');
    expect(proxy).toContain('TileImageScaler.shared.cached(raw, box: tile)');
    expect(proxy).toContain('TileImageScaler.shared.scale(body, url: raw, box: tile)');
    expect(proxy).toContain('if let data { self.answerCached(key, data) } else { self.enqueue(job) }');
    // Reader pages (no t=) keep 3 per host; tiles get a browser's 6.
    expect(proxy).toContain('nonisolated static let perHost = 3');
    expect(proxy).toContain('(waiting[host]?.first?.tile != nil ? Self.perHostTiles : Self.perHost)');
    expect(proxy).toContain('nonisolated static let perHostTiles = 6');
    // Answers still go to WebKit on the main thread.
    expect(proxy).toContain('private nonisolated func deliver(');
    expect(proxy.slice(proxy.indexOf('private nonisolated func deliver('))).toMatch(/^\s+DispatchQueue\.main\.async \{\n\s+MainActor\.assumeIsolated \{/m);
  });

  it("SwiftLint's mandatory trailing comma: every multi-line collection literal in the new Swift ends with a comma", () => {
    for (const src of [scaler, proxy]) {
      const lines = src.split('\n');
      lines.forEach((line, i) => {
        if (!/[=(:,]\s*\[$/.test(line)) return;
        let j = i + 1;
        let depth = 1;
        while (j < lines.length && depth > 0) {
          for (const ch of lines[j] ?? '') depth += ch === '[' ? 1 : ch === ']' ? -1 : 0;
          if (depth > 0) j++;
        }
        const last = lines.slice(i + 1, j).filter((l) => l.trim() && !l.trim().startsWith('//')).pop() ?? '';
        expect(last.trimEnd(), `${line.trim()} (line ${i + 1})`).toMatch(/,$/);
      });
    }
  });

  it('is registered in the Xcode project', () => {
    expect(read('ios/App/App.xcodeproj/project.pbxproj')).toContain('path = "Shell/TileImageScaler.swift"');
  });
});

describe('wiring', () => {
  it("the personal page's CSP lets <img> load tnimg: (else WebKit refuses the probe, tile covers and relayed manga pages)", () => {
    const personal = read('tools/build.ts').match(/opts\.flavor === 'personal' \? "(img-src [^"]+)"/)?.[1] ?? '';
    expect(personal.split(/\s+/)).toContain('tnimg:');
  });
  it("v1's cover component: every patch matches once; tile first, its own path on failure", () => {
    let src = read('vendor/v1/src/ui/components/cover.tsx');
    for (const p of tileCoverPatches()) {
      expect(src.match(new RegExp(p.find.source, 'g')), p.why).toHaveLength(1);
      src = src.replace(p.find, p.replace);
    }
    expect(src).toContain("globalThis.__TN_TILE__?.(url, kind)");
    expect(src).toContain("if (state.phase === 'tile' && url) {\n      setState(initialState(url));");
    expect(src).toContain("useCoverSrc(props.src, props.pluginId, box, props.class ?? 'cover')");
    expect(src).toContain("useCoverSrc(props.src, props.pluginId, box, 'backdrop')");
    // Only a cover that would load directly (not one v1 proxies through covers.fetch).
    expect(src).toContain('kind !== undefined && init.src === url');
    expect(read('tools/build.ts')).toContain('...tileCoverPatches()');
    const main = read('src/ui/main.ts');
    expect(main.indexOf("import './tile-covers.ts'")).toBeGreaterThan(0);
    expect(main.indexOf("import './tile-covers.ts'")).toBeLessThan(main.indexOf("import '@v1/ui/main.ts'"));
  });

  it('ERO tiles: tile-sized with the source headers, then the plain address or the core relay', () => {
    const ui = read('src/ui/media/media-ui.ts');
    expect(ui).toContain('${tileImg(p.cover, source, relay)}');
    expect(ui).toContain('tileImageUrl(url, tileBox(2, 4 / 3), source?.imageHeaders, true');
    expect(ui).toContain('data-core-fallback=');
    expect(ui).toContain('setImage(img, viaCore, img.dataset.sid);');
  });

  it('anime posters: tile-sized, then the plain address, then the placeholder', () => {
    const ui = read('src/ui/anime/common.tsx');
    expect(ui).toContain('const tile = plain === props.src ? null : posterTile(props.src, props.class);');
    expect(ui).toContain('onError={() => (tile ? setPlain(props.src) : setFailed(true))}');
  });
});
