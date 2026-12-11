// Tile resolution (owner 2026-12-11): MediaPost.height is the shorter side; an adapter that knows both sides passes
// width + height and the core keeps min(width, height), so a vertical 1080x1920 reel is "1080p", never "1440p".
import { describe, expect, it } from 'vitest';
import { cleanPost, shortSide } from '../src/core/media/service.ts';
import { qualityLabel } from '../src/ui/media/media-filters.ts';

describe('resolution as the shorter side', () => {
  it('keeps min(width, height) when both are known, and drops width', () => {
    const reel = cleanPost({ id: '1', hasVideo: true, width: 1080, height: 1920 });
    expect(reel?.height).toBe(1080);
    expect(reel).not.toHaveProperty('width');
    expect(qualityLabel(reel?.height)).toBe('1080p');
    expect(cleanPost({ id: '2', hasVideo: true, width: 1920, height: 1080 })?.height).toBe(1080);
    expect(cleanPost({ id: '3', hasVideo: true, width: 405, height: 720 })?.height).toBe(405);
    expect(cleanPost({ id: '4', hasVideo: true, width: 2160, height: 3840 })?.height).toBe(2160);
    expect(qualityLabel(cleanPost({ id: '4', hasVideo: true, width: 2160, height: 3840 })?.height)).toBe('4K');
  });
  it('takes a lone height as already the shorter side; ignores junk widths', () => {
    expect(shortSide(undefined, 720)).toBe(720);
    expect(shortSide('wide', 1080)).toBe(1080);
    expect(shortSide(0, 1080)).toBe(1080);
    expect(shortSide(1280, undefined)).toBeUndefined();
    expect(shortSide(1280, 50)).toBeUndefined();
    expect(cleanPost({ id: '5', hasVideo: true, width: 1920 })).not.toHaveProperty('height');
  });
});
