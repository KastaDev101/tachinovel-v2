/**
 * Full screen (src/ui/native/immersive.ts): static guards for the Swift side (no Mac here: CI compiles Swift, these
 * catch a missing method, registration or override first), the novel reader's v1 patch, and the ERO screens' rule
 * (src/ui/media/ero-immersive.ts) on a small fake DOM. The readers and the anime web player: tests/shell.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { immersivePatches } from '../tools/v1-immersive.ts';
import { eroWantsImmersive } from '../src/ui/media/ero-immersive.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (p: string): string => readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');

describe('native full-screen control (static Swift checks)', () => {
  const core = read('ios/App/App/Native/Shell/CorePlugin.swift');
  const main = read('ios/App/App/Native/Shell/MainViewController.swift');

  it('TachiNative.setImmersive is registered and implemented', () => {
    expect(core).toContain('CAPPluginMethod(name: "setImmersive", returnType: CAPPluginReturnPromise)');
    const body = core.slice(core.indexOf('@objc func setImmersive(_ call: CAPPluginCall)'));
    expect(body.length).toBeLessThan(core.length);
    const fn = body.slice(0, body.indexOf('\n    }\n') + 6);
    expect(fn).toContain('call.getBool("on", false)');
    // UIKit on the main thread; every path resolves.
    expect(fn).toContain('DispatchQueue.main.async');
    expect(fn).toContain('homeIndicatorHidden = on');
    expect(fn).toContain('call.resolve()');
  });

  it('MainViewController hides the home indicator on request and tells UIKit', () => {
    expect(main).toMatch(/var homeIndicatorHidden = false \{\s*didSet \{\s*guard homeIndicatorHidden != oldValue else \{ return \}\s*homeIndicatorProxy\.hidden = homeIndicatorHidden\s*setNeedsUpdateOfHomeIndicatorAutoHidden\(\)/);
    expect(main).toMatch(/override var childForHomeIndicatorAutoHidden: UIViewController\? \{\s*homeIndicatorProxy\s*\}/);
    expect(main).toMatch(/addChild\(homeIndicatorProxy\)[\s\S]*homeIndicatorProxy\.didMove\(toParent: self\)/);
    // Capacitor 8 declares prefersHomeIndicatorAutoHidden `public` (not `open`) on CAPBridgeViewController
    // (SystemBars.swift): overriding it in MainViewController fails to compile. Only the proxy may.
    const mainClass = main.slice(main.indexOf('class MainViewController'), main.indexOf('private final class HomeIndicatorProxy'));
    expect(mainClass).not.toMatch(/override (open |public )?var prefersHomeIndicatorAutoHidden/);
    expect(main).toMatch(/private final class HomeIndicatorProxy: UIViewController \{\s*var hidden = false\s*override var prefersHomeIndicatorAutoHidden: Bool \{ hidden \}/);
  });

  it('the status bar follows CAPBridgeViewController (view-controller based, StatusBar plugin linked)', () => {
    const plist = read('ios/App/App/Info.plist');
    expect(plist).toMatch(/<key>UIViewControllerBasedStatusBarAppearance<\/key>\s*<true\/>/);
    expect(read('package.json')).toContain('"@capacitor/status-bar"');
    // MainViewController must not override it (that would ignore StatusBar.hide/show).
    expect(main).not.toContain('prefersStatusBarHidden');
  });

  it('the native players keep their own full screen (status bar with the controls, home indicator hidden)', () => {
    const anime = read('ios/App/App/Native/Anime/AnimePlayerViewController.swift');
    expect(anime).toContain('override var prefersStatusBarHidden: Bool { !controlsShown }');
    expect(anime).toContain('override var prefersHomeIndicatorAutoHidden: Bool { true }');
    expect(anime).toContain('modalPresentationStyle = .fullScreen');
    // ERO native player: AVPlayerViewController hides the status bar with its controls by itself.
    const gallery = read('ios/App/App/Native/Shell/GalleryVideo.swift');
    expect(gallery).toContain('final class GalleryVideoController: AVPlayerViewController');
    expect(gallery).toContain('controller.modalPresentationStyle = .fullScreen');
  });

  it('the web side declares the same method', () => {
    expect(read('src/ui/native/prelude.ts')).toContain('setImmersive(opts: { on: boolean }): Promise<void>;');
    expect(read('src/ui/native/prelude.ts')).toContain('installImmersive(TachiNative);');
  });
});

describe('novel reader patch (tools/v1-immersive.ts)', () => {
  it('matches v1 exactly once', () => {
    const src = path.join(root, 'vendor', 'v1', 'src');
    for (const p of immersivePatches()) {
      const text = readFileSync(path.join(src, p.file), 'utf8').replace(/\r\n/g, '\n');
      expect(text.match(new RegExp(p.find.source, 'g')) ?? []).toHaveLength(1);
    }
  });
});

// ---- ERO rule on a fake DOM (the unit project runs in node) ----

interface FakeEl {
  classes: Set<string>;
  inert: boolean;
  connected: boolean;
  parent: FakeEl | null;
  bodyChild: boolean;
}

function el(cls: string, opts: Partial<FakeEl> = {}): FakeEl {
  return { classes: new Set(cls.split(' ')), inert: false, connected: true, parent: null, bodyChild: true, ...opts };
}

function fakeDoc(els: FakeEl[]): Document {
  const wrap = (e: FakeEl): unknown => ({
    classList: { contains: (c: string) => e.classes.has(c) },
    get isConnected() {
      return e.connected;
    },
    closest: (sel: string) => {
      if (sel !== '[inert]') throw new Error(sel);
      for (let x: FakeEl | null = e; x; x = x.parent) if (x.inert) return {};
      return null;
    },
  });
  const match = (e: FakeEl, sel: string): boolean => {
    const body = sel.startsWith('body > ');
    if (body && !e.bodyChild) return false;
    return sel
      .replace('body > ', '')
      .split('.')
      .filter(Boolean)
      .every((c) => e.classes.has(c));
  };
  return {
    querySelector: (sel: string) => {
      const e = els.find((x) => match(x, sel));
      return e ? wrap(e) : null;
    },
    querySelectorAll: (sel: string) => els.filter((x) => match(x, sel)).map(wrap),
  } as unknown as Document;
}

describe('ERO full screen (eroWantsImmersive)', () => {
  it('normal screens keep the status bar', () => {
    expect(eroWantsImmersive(fakeDoc([]))).toBe(false);
    expect(eroWantsImmersive(fakeDoc([el('tn-v is-open')]))).toBe(false);
    // A post's inline player (not full screen).
    expect(eroWantsImmersive(fakeDoc([el('tn-v is-open'), el('tn-m-player is-bare', { bodyChild: false })]))).toBe(false);
  });

  it('full-screen player: hidden the whole time (controls up or not), back when it leaves full screen', () => {
    expect(eroWantsImmersive(fakeDoc([el('tn-m-player is-full is-bare', { bodyChild: false })]))).toBe(true);
    expect(eroWantsImmersive(fakeDoc([el('tn-m-player is-full', { bodyChild: false })]))).toBe(true);
    expect(eroWantsImmersive(fakeDoc([el('tn-m-player is-bare', { bodyChild: false })]))).toBe(false);
  });

  it('photo viewer: hidden while its bar is', () => {
    expect(eroWantsImmersive(fakeDoc([el('tn-m-viewer is-open chrome-off')]))).toBe(true);
    expect(eroWantsImmersive(fakeDoc([el('tn-m-viewer is-open')]))).toBe(false);
    // Closing: is-open goes at once (the node stays 200 ms).
    expect(eroWantsImmersive(fakeDoc([el('tn-m-viewer chrome-off')]))).toBe(false);
  });

  it('Watch feed: hidden while it is the top panel, back when a panel opens over it or it closes', () => {
    expect(eroWantsImmersive(fakeDoc([el('tn-v is-open'), el('tn-v tn-m-feedv is-open')]))).toBe(true);
    expect(eroWantsImmersive(fakeDoc([el('tn-v tn-m-feedv is-open'), el('tn-v is-open')]))).toBe(false);
    // Closing (panel.ts): inert at once, is-open removed.
    expect(eroWantsImmersive(fakeDoc([el('tn-v is-open'), el('tn-v tn-m-feedv is-open', { inert: true })]))).toBe(false);
  });

  it('anything inert or removed is ignored', () => {
    const closing = el('tn-v is-open', { inert: true });
    expect(eroWantsImmersive(fakeDoc([closing, el('tn-m-player is-full is-bare', { bodyChild: false, parent: closing })]))).toBe(false);
    expect(eroWantsImmersive(fakeDoc([el('tn-m-player is-full is-bare', { bodyChild: false, connected: false })]))).toBe(false);
  });
});
