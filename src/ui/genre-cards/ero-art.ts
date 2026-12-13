/**
 * ERO genre cards (ero-card.ts draws them): each card's colour (the genre's tone, as in every section) and, once it
 * nears the screen, a picture of the genre's newest post (media.groupCover on the genre's own group, cached by the
 * core): at most 3 lookups at a time, one per genre group per app run; a card flung past before its turn is skipped
 * and asked for again when it comes back.
 */
import type { MediaGroupRef } from '../../core/media/contract.ts';
import { callCore } from '../capacitor-client.ts';
import { genreTone } from '../discover/genre-tones.ts';

export type Paint = (host: HTMLElement, cover: string, sourceId: string) => void;
const covers = new Map<string, string | null>();
const near = new Set<HTMLElement>();
const watched = new Set<HTMLElement>();
const waiting: HTMLElement[] = [];
let active = 0;
let io: IntersectionObserver | null = null;
let paint: Paint = () => undefined;

const sourceOf = (key: string): string => (JSON.parse(key) as { s: string }).s;

function pump(): void {
  while (active < 3 && waiting.length) {
    const el = waiting.shift() as HTMLElement;
    if (!near.has(el) || !el.isConnected || !watched.has(el)) continue;
    const key = el.dataset.gart ?? '';
    let ref: { s: string; g: MediaGroupRef };
    try {
      ref = JSON.parse(key) as { s: string; g: MediaGroupRef };
    } catch {
      continue;
    }
    active++;
    void callCore<{ cover: string | null }>('media.groupCover', { sourceId: ref.s, group: ref.g })
      .then((r) => {
        covers.set(key, r.cover);
        // Every card waiting on the same genre group (a genre on two screens) gets it at once.
        for (const same of [...watched].filter((x) => x.dataset.gart === key)) {
          if (r.cover && same.isConnected && !same.firstChild) paint(same, r.cover, ref.s);
          io?.unobserve(same);
          watched.delete(same);
          near.delete(same);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        active--;
        pump();
      });
  }
}

/** Colours and pictures for every card under `root` (call after drawing cards). */
export function watchGenreArt(root: ParentNode, painter: Paint): void {
  paint = painter;
  for (const card of root.querySelectorAll<HTMLElement>('[data-genre-card]:not([style])')) card.style.backgroundColor = genreTone(card.dataset.genreName ?? '');
  io ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const el = e.target as HTMLElement;
        if (e.isIntersecting) {
          if (!near.has(el)) waiting.push(el);
          near.add(el);
        } else near.delete(el);
      }
      pump();
    },
    { rootMargin: '200px' },
  );
  // Cards of closed screens stop being watched.
  for (const el of watched) {
    if (el.isConnected) continue;
    io.unobserve(el);
    watched.delete(el);
    near.delete(el);
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-gart]')) {
    if (watched.has(el) || el.firstChild) continue;
    const key = el.dataset.gart ?? '';
    if (covers.has(key)) {
      const c = covers.get(key);
      if (c) paint(el, c, sourceOf(key));
      continue;
    }
    watched.add(el);
    io.observe(el);
  }
}
