/**
 * A stand-in video decoder for the PC shell (this desktop WebKit build decodes no video, and the page may not fetch
 * the fake galleries' files): every <video> whose address is on the fake gallery site (or the relay) "plays" with a
 * size picked by its address, on a fixed timeline, so the app's own player code runs as on the phone:
 *   - src set → `loadedmetadata` after `metaMs` (videoWidth/Height known), `loadeddata`/`canplay` `frameMs` later;
 *   - play() → `play`, then `playing` once the first frame is there; currentTime advances with `timeupdate`;
 *   - buffered = the whole file once the first frame is there (the reel's warm-up gate passes);
 *   - removeAttribute('src') + load() frees it.
 * Sizes: /v/0.mp4 portrait 1080×1920, /v/1.mp4 landscape 1920×1080, /v/2.mp4 4:5 1080×1350, /v2/N.mp4 (the slow
 * source) landscape 1920×1080, /v2/Np.mp4 portrait, everything else portrait. Used by tests/shell/reels.shell.ts and tools/bench-reels.ts.
 */
import type { Page } from 'playwright-core';
import { GALLERY_SITE } from './fake-gallery.ts';

export interface SimOptions {
  /** ms from src to metadata (size known). */
  metaMs?: number;
  /** ms from metadata to the first frame. */
  frameMs?: number;
}

export async function installVideoSim(page: Page, opts: SimOptions = {}): Promise<void> {
  await page.evaluate(
    ({ site, metaMs, frameMs }) => {
      const w = window as unknown as { __tnVideoSim?: boolean; __simLog: { t: number; ev: string; url: string }[]; __tnVideoRelay?: (u: string, r: boolean) => string };
      if (w.__tnVideoSim) return;
      w.__tnVideoSim = true;
      w.__simLog = [];
      type Sim = { url: string; rs: number; playing: boolean; want: boolean; t: number; dur: number; w: number; h: number; tick: number; gen: number };
      const sims = new WeakMap<HTMLMediaElement, Sim>();
      const P = HTMLMediaElement.prototype;
      const d = (k: string, proto: object = P): PropertyDescriptor => Object.getOwnPropertyDescriptor(proto, k) as PropertyDescriptor;
      const base = { src: d('src'), rs: d('readyState'), er: d('error'), paused: d('paused'), cur: d('currentSrc'), ct: d('currentTime'), dur: d('duration'), buf: d('buffered'), vw: d('videoWidth', HTMLVideoElement.prototype), vh: d('videoHeight', HTMLVideoElement.prototype) };
      const ours = (u: string): boolean => u.startsWith(site + '/') || u.startsWith('tnvid:') || u.startsWith('tnfile:');
      const sizeOf = (u: string): [number, number] => {
        if (/\/v2\/\d+p\./.test(u)) return [1080, 1920];
        if (/\/v2\//.test(u)) return [1920, 1080];
        const m = /\/v\/(\d+)\.mp4/.exec(u);
        if (m) return ([[1080, 1920], [1920, 1080], [1080, 1350]] as [number, number][])[Number(m[1]) % 3] as [number, number];
        return [1080, 1920];
      };
      const frames = new Map<string, string>();
      const frameOf = (fw: number, fh: number): string => {
        const k = `${fw}x${fh}`;
        let u = frames.get(k);
        if (u) return u;
        const c = document.createElement('canvas');
        c.width = Math.round(fw / 6);
        c.height = Math.round(fh / 6);
        const g = c.getContext('2d') as CanvasRenderingContext2D;
        const gr = g.createLinearGradient(0, 0, c.width, c.height);
        gr.addColorStop(0, '#1f6f78');
        gr.addColorStop(1, '#5b2a86');
        g.fillStyle = gr;
        g.fillRect(0, 0, c.width, c.height);
        g.strokeStyle = 'rgba(255,255,255,.8)';
        g.lineWidth = 4;
        g.strokeRect(2, 2, c.width - 4, c.height - 4);
        g.fillStyle = '#fff';
        g.font = `bold ${Math.round(Math.min(c.width, c.height) / 8)}px sans-serif`;
        g.textAlign = 'center';
        g.fillText(`video ${fw}×${fh}`, c.width / 2, c.height / 2);
        u = c.toDataURL('image/png');
        frames.set(k, u);
        return u;
      };
      const fire = (el: HTMLMediaElement, t: string): void => {
        w.__simLog.push({ t: performance.now(), ev: t, url: sims.get(el)?.url ?? '' });
        el.dispatchEvent(new Event(t));
      };
      const startTick = (el: HTMLMediaElement, st: Sim): void => {
        clearInterval(st.tick);
        st.tick = window.setInterval(() => {
          if (sims.get(el) !== st || !st.playing) return clearInterval(st.tick);
          st.t += 0.25;
          if (st.t >= st.dur) {
            st.t = st.dur;
            st.playing = false;
            clearInterval(st.tick);
            fire(el, 'timeupdate');
            fire(el, 'pause');
            fire(el, 'ended');
            return;
          }
          fire(el, 'timeupdate');
        }, 250);
      };
      const goPlaying = (el: HTMLMediaElement, st: Sim): void => {
        if (st.playing || !st.want || st.rs < 2) return;
        st.playing = true;
        fire(el, 'play');
        fire(el, 'playing');
        startTick(el, st);
      };
      const run = (el: HTMLMediaElement, st: Sim): void => {
        st.gen++;
        const g = st.gen;
        st.rs = 0;
        window.setTimeout(() => {
          if (sims.get(el) !== st || st.gen !== g) return;
          st.rs = 1;
          [st.w, st.h] = sizeOf(st.url);
          fire(el, 'loadedmetadata');
          fire(el, 'durationchange');
          window.setTimeout(() => {
            if (sims.get(el) !== st || st.gen !== g) return;
            st.rs = 4;
            // A "frame" for screenshots: WebKit draws a video with no decoded frame as its poster, so the poster
            // becomes a picture of the video's own shape (contained like a real frame).
            if (el instanceof HTMLVideoElement) el.poster = frameOf(st.w, st.h);
            for (const t of ['loadeddata', 'canplay', 'canplaythrough']) fire(el, t);
            goPlaying(el, st);
          }, frameMs);
        }, metaMs);
      };
      Object.defineProperty(P, 'src', {
        configurable: true,
        get(this: HTMLMediaElement) {
          return sims.get(this)?.url ?? (base.src.get as () => string).call(this);
        },
        set(this: HTMLMediaElement, u: string) {
          const url = String(u);
          if (!ours(url)) {
            sims.delete(this);
            (base.src.set as (v: string) => void).call(this, url);
            return;
          }
          const st: Sim = { url, rs: 0, playing: false, want: this.autoplay, t: 0, dur: 120, w: 0, h: 0, tick: 0, gen: 0 };
          sims.set(this, st);
          run(this, st);
        },
      });
      const getter = (k: string, b: PropertyDescriptor, f: (st: Sim) => unknown, proto: object = P): void => {
        Object.defineProperty(proto, k, {
          configurable: true,
          get(this: HTMLMediaElement) {
            const st = sims.get(this);
            return st ? f(st) : (b.get as () => unknown).call(this);
          },
          ...(b.set ? { set(this: HTMLMediaElement, v: unknown) { (b.set as (x: unknown) => void).call(this, v); } } : {}),
        });
      };
      getter('readyState', base.rs, (st) => st.rs);
      getter('error', base.er, () => null);
      getter('paused', base.paused, (st) => !st.playing);
      getter('currentSrc', base.cur, (st) => st.url);
      getter('duration', base.dur, (st) => (st.rs ? st.dur : NaN));
      getter('buffered', base.buf, (st) => ({ length: st.rs >= 2 ? 1 : 0, start: () => 0, end: () => st.dur }));
      getter('videoWidth', base.vw, (st) => (st.rs ? st.w : 0), HTMLVideoElement.prototype);
      getter('videoHeight', base.vh, (st) => (st.rs ? st.h : 0), HTMLVideoElement.prototype);
      Object.defineProperty(P, 'currentTime', {
        configurable: true,
        get(this: HTMLMediaElement) {
          const st = sims.get(this);
          return st ? st.t : (base.ct.get as () => number).call(this);
        },
        set(this: HTMLMediaElement, v: number) {
          const st = sims.get(this);
          if (!st) return void (base.ct.set as (x: number) => void).call(this, v);
          st.t = Math.max(0, Math.min(st.dur, Number(v)));
          window.setTimeout(() => {
            fire(this, 'seeked');
            fire(this, 'timeupdate');
          }, 0);
        },
      });
      P.fastSeek = function (this: HTMLMediaElement, t: number) {
        this.currentTime = t;
      };
      const { load, play, pause } = Object.getOwnPropertyDescriptors(P) as unknown as Record<'load' | 'play' | 'pause', { value: (this: HTMLMediaElement) => unknown }>;
      P.load = function (this: HTMLMediaElement) {
        const st = sims.get(this);
        if (st) run(this, st);
        else load.value.call(this);
      };
      P.play = function (this: HTMLMediaElement) {
        const st = sims.get(this);
        if (!st) return play.value.call(this) as Promise<void>;
        st.want = true;
        if (st.rs >= 2) window.setTimeout(() => goPlaying(this, st), 0);
        return Promise.resolve();
      };
      P.pause = function (this: HTMLMediaElement) {
        const st = sims.get(this);
        if (!st) return void pause.value.call(this);
        st.want = false;
        if (st.playing) {
          st.playing = false;
          clearInterval(st.tick);
          fire(this, 'pause');
        }
      };
      const rm = (Object.getOwnPropertyDescriptor(Element.prototype, 'removeAttribute') as { value: (this: Element, n: string) => void }).value;
      Element.prototype.removeAttribute = function (this: Element, name: string) {
        if (name === 'src' && this instanceof HTMLMediaElement) {
          const st = sims.get(this);
          if (st) clearInterval(st.tick);
          sims.delete(this);
        }
        rm.call(this, name);
      };
      w.__tnVideoRelay ??= (u, r) => `${site}/relay?u=${encodeURIComponent(u)}${r ? '&r=1' : ''}`;
    },
    { site: GALLERY_SITE, metaMs: opts.metaMs ?? 120, frameMs: opts.frameMs ?? 80 },
  );
}
