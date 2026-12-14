/**
 * Steps a download needs the app on screen for: a page the site's own script builds (browserRender) or a page loaded
 * in the hidden browser (browserFetch). iOS freezes web views while the app is in the background, so such a call
 * there would hang until its timeout and cost the item a try. While the app is in the background and a download queue
 * has work, they are refused at once (code FOREGROUND_ONLY); the queues see the refusal (`refusedSince`) and keep the
 * item waiting, without using up a try, until the app comes back to the front.
 *
 * Refused steps (listed for the owner): gallery post pages and video addresses of sites behind a bot check, Manhwa
 * chapters whose pages are read through a rendered page (e.g. site 28) or behind a check, Anime episodes whose
 * streams need a rendered or checked page. Plain HTTP steps and the native downloads themselves never wait.
 */
import { FOREGROUND_ONLY, FOREGROUND_ONLY_MESSAGE } from '../download-codes.ts';

export interface ForegroundGuard {
  /** A mark to compare against later (`refusedSince`). */
  mark(): number;
  /** A step was refused after `mark`. */
  refusedSince(mark: number): boolean;
  /** `fn` refused while the app is in the background and downloads have work. */
  wrap<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R>;
}

export function createForegroundGuard(o: { inForeground(): boolean; downloadsBusy(): boolean }): ForegroundGuard {
  let refusals = 0;
  return {
    mark: () => refusals,
    refusedSince: (mark) => refusals > mark,
    wrap:
      (fn) =>
      (...args) => {
        if (!o.inForeground() && o.downloadsBusy()) {
          refusals++;
          return Promise.reject(Object.assign(new Error(FOREGROUND_ONLY_MESSAGE), { code: FOREGROUND_ONLY }));
        }
        return fn(...args);
      },
  };
}
