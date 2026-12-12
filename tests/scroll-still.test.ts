// scroll-still.ts: layout fixes that write scrollTop wait while the scroller is flung (iOS stops a fling on any
// scrollTop write; Kasta 2026-12-12 "makes me scroll multiple times while it formats").
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = () => void;
class FakeScroller {
  listeners = new Map<string, Listener[]>();
  top = 100;
  addEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  fire(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }
  getBoundingClientRect(): { top: number; bottom: number } {
    return { top: this.top, bottom: this.top + 800 };
  }
}
const at = (top: number, bottom: number) => ({ getBoundingClientRect: () => ({ top, bottom }) }) as unknown as Element;

describe('scroll-still', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    vi.setSystemTime(0);
    (globalThis as { window?: unknown }).window = globalThis;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
  });

  it('applies at once when the scroller is still, or the element is on or below the screen', async () => {
    const { whenStill, trackStill } = await import('../src/ui/scroll-still.ts');
    const sc = new FakeScroller();
    trackStill(sc as unknown as HTMLElement);
    vi.advanceTimersByTime(500);
    const fn = vi.fn();
    whenStill(sc as unknown as HTMLElement, at(-900, -100), fn); // above, but still
    expect(fn).toHaveBeenCalledTimes(1);
    sc.fire('scroll');
    const below = vi.fn();
    whenStill(sc as unknown as HTMLElement, at(50, 400), below); // reaches onto the screen: no position write needed
    expect(below).toHaveBeenCalledTimes(1);
  });

  it('waits through a fling (scroll events) and a held finger, then runs in order', async () => {
    const { whenStill, trackStill, STILL_MS } = await import('../src/ui/scroll-still.ts');
    const sc = new FakeScroller();
    const el = sc as unknown as HTMLElement;
    trackStill(el);
    sc.fire('scroll');
    const order: string[] = [];
    whenStill(el, at(-900, -100), () => order.push('a'));
    whenStill(el, null, () => order.push('drop'));
    // A fling: scroll events every 16 ms for 2 s.
    for (let t = 0; t < 2000; t += 16) {
      vi.advanceTimersByTime(16);
      sc.fire('scroll');
    }
    expect(order).toEqual([]);
    // Finger down and held without moving: still waits.
    sc.fire('touchstart');
    vi.advanceTimersByTime(1000);
    expect(order).toEqual([]);
    sc.fire('touchend');
    vi.advanceTimersByTime(STILL_MS - 20);
    expect(order).toEqual([]);
    vi.advanceTimersByTime(40);
    expect(order).toEqual(['a', 'drop']);
  });
});
