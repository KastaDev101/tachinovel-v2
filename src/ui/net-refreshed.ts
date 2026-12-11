/**
 * The core's `net.refreshed` event: a screen was answered from a saved (stale) copy, the fresh one has now loaded and
 * differs. Screens showing that call read it again (it now comes from the fresh copy at once).
 * Payload: { section: 'manga' | 'media' | 'anime', sourceId, call: 'list' | 'details' | 'chapters' | ..., args }.
 */
import { sharedClient } from './capacitor-client.ts';

export interface NetRefreshed {
  section: string;
  sourceId: string;
  call: string;
  args: unknown;
}

const subs = new Set<(e: NetRefreshed) => void>();
let wired = false;

export function onNetRefreshed(fn: (e: NetRefreshed) => void): () => void {
  if (!wired) {
    wired = true;
    try {
      const client = sharedClient() as unknown as { on?: (event: string, cb: (p: unknown) => void) => () => void };
      client.on?.('net.refreshed', (p) => {
        let e: NetRefreshed | null;
        try {
          e = (typeof p === 'string' ? JSON.parse(p) : p) as NetRefreshed | null;
        } catch {
          return;
        }
        if (!e || typeof e.sourceId !== 'string' || typeof e.call !== 'string') return;
        for (const s of [...subs]) s(e);
      });
    } catch {
      // no app client (tests, demo page)
    }
  }
  subs.add(fn);
  return () => subs.delete(fn);
}
