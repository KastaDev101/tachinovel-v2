/**
 * The gallery post player's loading / error message (`.msg`, src/ui/media/media-ui.ts) covers the whole video box.
 * It used to catch every tap, so while a video was still loading (or never loaded) its own Sound, Save, Bookmark and
 * Full screen buttons could not be tapped (found by the whole-app crawler, docs/qa/2026-12-11/BUTTONS.md: "tap
 * blocked: <div class="msg">"). Taps now pass through it; only its own buttons (Try Again, Play, Verify) take them.
 * The crawler's ERO run checks the real taps; this pins the rule.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(path.resolve(import.meta.dirname, '../src/ui/media/media-ui.ts'), 'utf8').replace(/\r\n/g, '\n');

describe('gallery player loading message', () => {
  it('lets taps through to the player controls, but keeps its own buttons tappable', () => {
    const rule = /^\.tn-m-player \.msg\{([^}]*)\}$/m.exec(src)?.[1] ?? '';
    expect(rule).toContain('inset:0');
    expect(rule).toContain('pointer-events:none');
    expect(src).toMatch(/^\.tn-m-player \.msg :is\(button,a\)\{pointer-events:auto\}$/m);
  });

  it('its buttons are real buttons (Try Again, Play)', () => {
    expect(src).toContain('<button type="button" class="btn alt" style="width:auto;margin:0" data-again>Try Again</button>');
    expect(src).toContain('data-native-play>');
  });
});
