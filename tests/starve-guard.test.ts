/**
 * The feed/post player's starvation guard (src/ui/media/starve-guard.ts), on a scripted video element: a video that
 * runs out of data while "playing" must end up in a clean hold (paused + spinner), never keep crawling or sit frozen
 * without one, and must play on once enough is buffered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STARVE, bufferedAhead, guardStarvation } from '../src/ui/media/starve-guard.ts';

/** Just what the guard reads from a <video>. */
class FakeVideo {
  currentTime = 0;
  duration = 60;
  paused = false;
  seeking = false;
  ended = false;
  readyState = 4;
  playbackRate = 1;
  isConnected = true;
  dataset: Record<string, string> = {};
  bufferedEnd = 30;
  hasBufferInfo = true;
  private listeners = new Map<string, (() => void)[]>();
  get buffered(): { length: number; start(i: number): number; end(i: number): number } {
    const end = this.bufferedEnd;
    return this.hasBufferInfo ? { length: 1, start: () => 0, end: () => end } : { length: 0, start: () => 0, end: () => 0 };
  }
  addEventListener(type: string, fn: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  removeEventListener(type: string, fn: () => void): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
  }
  emit(type: string): void {
    for (const f of this.listeners.get(type) ?? []) f();
  }
  pause(): void {
    this.paused = true;
    this.emit('pause');
  }
  play(): Promise<void> {
    this.paused = false;
    this.emit('play');
    return Promise.resolve();
  }
}

let clock = 0;
beforeEach(() => {
  vi.useFakeTimers();
  clock = 0;
});
afterEach(() => vi.useRealTimers());

/** Advances wall time in guard ticks; `media` says how far the media clock moves per tick. */
function run(v: FakeVideo, ms: number, media: (v: FakeVideo) => number): void {
  for (let t = 0; t < ms; t += STARVE.EVERY_MS) {
    // Ticks drift like real timers (Windows WebKit: ~260 ms for a 250 ms interval): the wall clock runs 4 % ahead.
    clock += STARVE.EVERY_MS * 1.04;
    if (!v.paused) v.currentTime += media(v) * 1.04;
    vi.advanceTimersByTime(STARVE.EVERY_MS);
  }
}
const realTime = (): number => STARVE.EVERY_MS / 1000;

describe('starvation guard', () => {
  it('reads buffered ahead, end-of-file and unknown buffers', () => {
    const v = new FakeVideo();
    v.currentTime = 10;
    expect(bufferedAhead(v as unknown as HTMLVideoElement)).toBeCloseTo(20);
    v.bufferedEnd = 60;
    expect(bufferedAhead(v as unknown as HTMLVideoElement)).toBe(Infinity);
    v.hasBufferInfo = false;
    expect(Number.isNaN(bufferedAhead(v as unknown as HTMLVideoElement))).toBe(true);
  });

  it('holds cleanly when the buffer runs dry, then plays on once 3 s are buffered', () => {
    const v = new FakeVideo();
    v.bufferedEnd = 2;
    const holds: string[] = [];
    const g = guardStarvation(v as unknown as HTMLVideoElement, { now: () => clock, onHold: () => holds.push('hold'), onResume: () => holds.push('resume') });
    v.emit('playing');
    run(v, 2000, realTime); // plays to 2 s: the buffer is gone
    expect(g.holding).toBe(true);
    expect(v.paused).toBe(true);
    expect(v.dataset.starveHold).toBe('1');
    run(v, 1000, realTime);
    v.bufferedEnd = v.currentTime + STARVE.RESUME_AHEAD_S + 0.5;
    run(v, 500, realTime);
    expect(g.holding).toBe(false);
    expect(v.paused).toBe(false);
    expect(holds).toEqual(['hold', 'resume']);
    g.stop();
  });

  it('never lets a starving clock crawl (slow motion): a slow clock with no buffer info is a hold', () => {
    const v = new FakeVideo();
    v.hasBufferInfo = false;
    const g = guardStarvation(v as unknown as HTMLVideoElement, { now: () => clock });
    v.emit('playing');
    run(v, 3000, () => realTime() * 0.5); // the picture advances at half speed
    expect(g.stats.slowHolds).toBe(1);
    expect(v.paused).toBe(true);
    g.stop();
  });

  it('a frozen picture with no "waiting" event (WebKit) becomes a hold within ~0.5 s', () => {
    const v = new FakeVideo();
    v.hasBufferInfo = false;
    const g = guardStarvation(v as unknown as HTMLVideoElement, { now: () => clock });
    v.emit('playing');
    run(v, 1000, realTime);
    v.readyState = 2;
    run(v, 600, () => 0);
    expect(g.holding).toBe(true);
    // Data again + the minimum hold: plays on.
    v.readyState = 3;
    run(v, STARVE.MIN_HOLD_MS + 300, realTime);
    expect(g.holding).toBe(false);
    expect(v.paused).toBe(false);
    g.stop();
  });

  it('leaves a healthy video, a user pause and an off-screen reel alone', () => {
    const v = new FakeVideo();
    let wanted = true;
    const g = guardStarvation(v as unknown as HTMLVideoElement, { now: () => clock, wanted: () => wanted });
    v.emit('playing');
    run(v, 5000, (x) => {
      x.bufferedEnd = Math.min(60, x.currentTime + 20);
      return realTime();
    });
    expect(g.stats.holds).toBe(0);
    v.pause(); // the user
    run(v, 2000, realTime);
    expect(g.stats.holds).toBe(0);
    void v.play();
    v.bufferedEnd = v.currentTime + 0.2;
    wanted = false; // scrolled away
    run(v, 2000, realTime);
    expect(g.stats.holds).toBe(0);
    g.stop();
  });
});
