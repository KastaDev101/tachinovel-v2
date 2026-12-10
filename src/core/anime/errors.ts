/**
 * An adapter's error prefix as an app error (NEEDS_BROWSER: <url> | LOGIN: | NOT_FOUND: | REMOVED: <reason>).
 * REMOVED = the site took the title down: shown as removed, never routed around. Its own file so the service (also
 * compiled into the UI's demo) doesn't pull in the adapter host.
 */
export class AnimeSourceError extends Error {
  readonly kind: 'NEEDS_BROWSER' | 'LOGIN' | 'NOT_FOUND' | 'REMOVED';
  readonly url?: string;
  constructor(kind: AnimeSourceError['kind'], message: string, url?: string) {
    super(message);
    this.name = 'AnimeSourceError';
    this.kind = kind;
    if (url) this.url = url;
  }
}

/** By shape, not instanceof (the adapters run in the lazy bundle, which may have its own copy of the class). */
export function isAnimeSourceError(e: unknown): e is AnimeSourceError {
  return e instanceof Error && e.name === 'AnimeSourceError' && typeof (e as { kind?: unknown }).kind === 'string';
}
