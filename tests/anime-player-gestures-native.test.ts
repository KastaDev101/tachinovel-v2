/**
 * Static guards for the anime player's gestures and Picture in Picture setting on the Swift side (no Mac here: CI
 * compiles Swift; these catch a slip before a cloud build does), plus the app-wide no-share rule for the Anime code.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const DIR = 'ios/App/App/Native/Anime';
const read = (name: string): string => readFileSync(`${DIR}/${name}`, 'utf8');
const lines = (text: string): string[] => text.replace(/\n$/, '').split('\n');

describe('anime player gestures (Swift)', () => {
  const gestures = read('AnimePlayerGestures.swift');
  const vc = read('AnimePlayerViewController.swift');
  const models = read('AnimePlayerModels.swift');
  const controls = read('AnimePlayerControls.swift');

  it('every Anime Swift file fits SwiftLint (600 lines, 160 columns) and the new file is in the project', () => {
    for (const f of readdirSync(DIR).filter((n) => n.endsWith('.swift'))) {
      const l = lines(read(f));
      expect(l.length, f).toBeLessThanOrEqual(600);
      const long = l.findIndex((x) => x.length > 160);
      expect(long, `${f}:${long + 1}`).toBe(-1);
    }
    expect(readFileSync('ios/App/App.xcodeproj/project.pbxproj', 'utf8')).toContain('AnimePlayerGestures.swift');
  });

  it('brightness through the window scene’s screen (no deprecated UIScreen.main), put back on close and when the app is left', () => {
    expect(gestures).toContain('window?.windowScene?.screen');
    expect(gestures).not.toMatch(/UIScreen\.main/);
    expect(gestures).toContain('func restoreBrightness()');
    expect(gestures).toContain('UIApplication.willResignActiveNotification');
    expect(vc).toMatch(/touch\?\.stop\(\)/);
  });

  it('volume through a hidden MPVolumeView slider (no public setter), hardware buttons shown by our HUD via KVO', () => {
    expect(gestures).toContain('import MediaPlayer');
    expect(gestures).toContain('MPVolumeView(');
    expect(gestures).toMatch(/as\? UISlider/);
    expect(gestures).toContain('observe(\\.outputVolume');
    // KVO calls back on any thread: built nonisolated, hops to the main actor.
    expect(gestures).toMatch(/nonisolated private static func watchVolume/);
  });

  it('one-finger pans only (pinch keeps Fill / Fit), system edges left alone, seek applied on release', () => {
    expect(gestures).toContain('maximumNumberOfTouches = 1');
    expect(gestures).toContain('other is UIPinchGestureRecognizer');
    expect(gestures).toMatch(/y > 28 && y < view\.bounds\.height - 28/);
    expect(gestures).toMatch(/case \.ended:\s*\n\s*if mode == \.seek \{ host\.seek\(to: seekTo\) \}/);
  });

  it('the lock: a shield over everything, unlocked by a press and hold; controls stay hidden while locked', () => {
    expect(gestures).toContain('UILongPressGestureRecognizer');
    expect(gestures).toContain('minimumPressDuration = 0.8');
    expect(controls).toContain('let lockButton');
    expect(vc).toContain('c.lockButton.addAction');
    expect(vc).toMatch(/guard touch\?\.isLocked != true else \{ return \}/);
    expect(vc).toMatch(/\n {4}func hideControls\(\)/); // the touch layer calls it
  });

  it('double-tap and the back / forward buttons use the configured step; symbols exist only for 5/10/15/30', () => {
    expect(models).toContain('AnimeJS.double(o, "seekStep")');
    expect(models).toMatch(/\[5\.0, 10, 15, 30\]\.contains\(value\)/);
    expect(controls).toContain('"gobackward.\\(step)"');
    expect(vc).toContain('let step = config.seekStep');
    expect(vc).not.toMatch(/currentTime - 10\)|currentTime \+ 10\)/);
  });

  it('Picture in Picture starts automatically only when the setting allows', () => {
    expect(models).toContain('AnimeJS.bool(o, "autoPip", true)');
    expect(vc).toContain('pip?.canStartPictureInPictureAutomaticallyFromInline = newConfig.autoPip');
  });
});

describe('no share button anywhere in Anime', () => {
  it('Swift and the page code have no share sheet or share symbol', () => {
    const swift = readdirSync(DIR)
      .filter((n) => n.endsWith('.swift'))
      .map(read)
      .join('\n');
    expect(swift).not.toMatch(/UIActivityViewController|square\.and\.arrow\.up|ShareLink/);
    const ui = readdirSync('src/ui/anime')
      .filter((n) => /\.tsx?$/.test(n))
      .map((n) => readFileSync(`src/ui/anime/${n}`, 'utf8'))
      .join('\n');
    expect(ui).not.toMatch(/navigator\.share|square\.and\.arrow\.up|aria-label="Share/);
  });
});
