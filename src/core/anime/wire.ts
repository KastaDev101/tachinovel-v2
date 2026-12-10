/**
 * anime.* errors in the bridge's vocabulary (v1 BridgeError codes + reasons), so the UI shows a plain message and the
 * right action. Tiny on purpose: core.ts imports it directly while the engine itself stays in the lazy anime-host
 * bundle. Adapter prefixes arrive as AnimeSourceError (matched by shape: the class lives in the lazy bundle).
 */
const WIRE_CODES = new Set(['NETWORK', 'TIMEOUT', 'CLOUDFLARE', 'NOT_FOUND', 'LOCKED', 'PLUGIN', 'STORAGE', 'INVALID_ARGS', 'UNKNOWN_METHOD']);

export function animeWireError(err: unknown): unknown {
  if (!(err instanceof Error)) return err;
  const kind = err.name === 'AnimeSourceError' ? (err as { kind?: unknown }).kind : undefined;
  // A takedown: shown as removed, never retried or routed around.
  if (kind === 'REMOVED') return Object.assign(err, { code: 'NOT_FOUND', reason: 'removed', retryable: false });
  if (kind === 'NOT_FOUND') return Object.assign(err, { code: 'NOT_FOUND', reason: 'not-found', retryable: false });
  if (kind === 'LOGIN') return Object.assign(err, { code: 'LOCKED', reason: 'needs-account', retryable: false });
  if (kind === 'NEEDS_BROWSER') return Object.assign(err, { code: 'CLOUDFLARE', reason: 'bot-check', retryable: true });
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && WIRE_CODES.has(code)) return err;
  if (code === 'MEDIA_ADAPTER') return Object.assign(err, { code: 'PLUGIN', reason: 'layout-changed', retryable: true });
  return Object.assign(err, { code: 'PLUGIN', retryable: code === 'TOO_MANY_REQUESTS' });
}
