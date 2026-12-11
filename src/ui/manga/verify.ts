/**
 * "Open site to verify" for the Manhwa screens. When a source's site wants its own page first and the hidden browser
 * can't get past it, the core answers CLOUDFLARE (reason bot-check); every screen that loads one source's data (Browse
 * › source, the series page, the reader) offers the same in-app check sheet (manga.verify: the site's page in an in-app
 * web view, never Safari), then retries what failed. The merged Discover grids span several sources and keep Retry.
 */
import type { UiError } from '@v1/ui/bridge/client.ts';
import { mangaCall } from './data.ts';

type Call = <T>(method: string, args?: unknown) => Promise<T>;

/** True when the error is a site check a person can pass in the in-app sheet. */
export function needsVerify(error: Pick<UiError, 'code'> | null | undefined): boolean {
  return error?.code === 'CLOUDFLARE';
}

/** The in-app check sheet for `sourceId`, then `retry` once the site lets the app through. */
export function verifyThen(sourceId: string, retry: () => void, call: Call = mangaCall): () => Promise<void> {
  return async () => {
    const r = await call<{ passed: boolean }>('manga.verify', { sourceId }).catch(() => ({ passed: false }));
    if (r.passed) retry();
  };
}

/**
 * A chapter that reads only in the site's own reader: its page in the in-app web sheet (the same sheet as the check,
 * so a check on the way is passed there too). Resolves true once the sheet was shown and closed, so the reader can
 * mark the chapter read; false when it couldn't open.
 */
export async function readOnSite(sourceId: string, url: string, call: Call = mangaCall): Promise<boolean> {
  try {
    await call<{ passed: boolean }>('manga.verify', { sourceId, url });
    return true;
  } catch {
    return false;
  }
}
