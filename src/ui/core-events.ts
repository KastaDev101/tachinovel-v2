/**
 * Subscribes to one of the core's events (host.emit → CorePlugin → the page), payload parsed from JSON. Quiet where
 * there is no app client (tests, the demo page): nothing arrives then.
 */
import { sharedClient } from './capacitor-client.ts';

export function onCoreEvent(event: string, fn: (payload: Record<string, unknown>) => void): () => void {
  try {
    const client = sharedClient() as unknown as { on?: (event: string, cb: (p: unknown) => void) => (() => void) | void };
    const off = client.on?.(event, (raw) => {
      let p: unknown;
      try {
        p = typeof raw === 'string' ? JSON.parse(raw) : raw;
      } catch {
        return;
      }
      if (p && typeof p === 'object' && !Array.isArray(p)) fn(p as Record<string, unknown>);
    });
    return typeof off === 'function' ? off : () => undefined;
  } catch {
    return () => undefined;
  }
}
