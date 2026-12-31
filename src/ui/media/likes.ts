/**
 * ERO › Likes, UI side (main bundle, kept small): the hearts' state (the app's own copy of which posts are liked,
 * filled per screen with media.likedHas), the optimistic toggle every heart uses, and the like count that turns on
 * For You, the For You sort and the Watch feed's lean (3+ likes; core media/taste.ts). Screens draw their own hearts
 * and listen with onLikes; the Your Taste screen (ero-taste chunk) calls likesChanged after Reset.
 */
import type { MediaPost } from '../../core/media/contract.ts';
import { callCore } from '../capacitor-client.ts';
import { icon, toast } from '../native/panel.ts';
import { onBackupRestored } from '../shell/backup-restored.ts';

/** Likes needed before For You shows picks (core taste.ts READY_LIKES). */
export const READY_LIKES = 3;
const liked = new Set<string>();
const asked = new Set<string>();
let count = -1;
/**
 * A watcher gets the post's key when one post changed (undefined: anything may have) and `learned` = true when nothing
 * changed in the likes themselves, the app only learned more of them (checkLiked, a post page saying it is liked):
 * hearts on screen redraw, but For You, Your Taste and the Liked grid need not ask the core again.
 */
type LikeWatcher = (key?: string, learned?: boolean) => void;
const watchers = new Set<LikeWatcher>();

export const likeKey = (sourceId: string, postId: string): string => `${sourceId}|${postId}`;
export const isLiked = (key: string): boolean => liked.has(key);
/** Known like count (-1 until read once). */
export const likeCount = (): number => count;
export const tasteReady = (): boolean => count >= READY_LIKES;

export function onLikes(fn: LikeWatcher): () => void {
  watchers.add(fn);
  return () => watchers.delete(fn);
}

/** A heart's look: filled when liked, its label and pressed state for VoiceOver. */
export function drawHeart(b: Element, on: boolean, size: number): void {
  if (b.getAttribute('aria-pressed') === String(on) && b.firstElementChild) return;
  b.innerHTML = icon(on ? 'heart.fill' : 'heart', size);
  b.classList.toggle('liked', on);
  // iOS's like red, inline: every bar (post header glass pill, player bar, Watch rail) has its own button colour rule.
  if (b instanceof HTMLElement) b.style.color = on ? '#ff375f' : '';
  b.setAttribute('aria-label', on ? 'Unlike' : 'Like');
  b.setAttribute('aria-pressed', String(on));
}

/** Everything changed (a restore, Reset Taste): the copy and the count are read again. */
export function likesChanged(): void {
  liked.clear();
  asked.clear();
  count = -1;
  void loadLikeCount().then(() => {
    for (const w of watchers) w();
  });
}

export async function loadLikeCount(): Promise<number> {
  if (count >= 0) return count;
  const r = await callCore<{ total: number }>('media.liked', { offset: 0, limit: 0 }).catch(() => null);
  if (r && count < 0) count = r.total;
  return count;
}

/** Which of these posts are liked (asked once per key; the toggles keep the copy current afterwards). */
export async function checkLiked(keys: string[]): Promise<void> {
  const want = [...new Set(keys)].filter((k) => k && !asked.has(k)).slice(0, 2000);
  if (!want.length) return;
  for (const k of want) asked.add(k);
  const have = await callCore<string[]>('media.likedHas', { keys: want }).catch(() => {
    for (const k of want) asked.delete(k);
    return [] as string[];
  });
  if (!have.length) return;
  for (const k of have) liked.add(k);
  for (const w of watchers) w(undefined, true);
}

/** The core said whether a post is liked (its post page): the copy follows. */
export function noteLiked(key: string, on: boolean): void {
  asked.add(key);
  if (liked.has(key) === on) return;
  if (on) liked.add(key);
  else liked.delete(key);
  for (const w of watchers) w(key, true);
}

/** ♥ toggle: shown at once, undone with an error toast when the core refuses. Returns the new state. */
export function toggleLike(sourceId: string, post: MediaPost): boolean {
  const key = likeKey(sourceId, post.id);
  const on = !liked.has(key);
  const set = (v: boolean): void => {
    if (v) liked.add(key);
    else liked.delete(key);
    asked.add(key);
    for (const w of watchers) w(key);
  };
  set(on);
  void callCore<{ liked: boolean; count: number }>('media.like', { sourceId, post, on })
    .then((r) => {
      const was = count;
      count = r.count;
      for (const w of watchers) w(key);
      // The third like turns For You on: say where it is (once).
      if (on && was >= 0 && was < READY_LIKES && r.count >= READY_LIKES) toast('For You is ready on Spicy Home');
    })
    .catch((err: unknown) => {
      set(!on);
      toast(err instanceof Error ? err.message : 'Couldn’t update the like', true);
    });
  return on;
}

/**
 * The Watch feed's lean: with 3+ likes, a batch of the queue comes back ~75 % best matches / 25 % exploration
 * (core media.tasteLean; nothing dropped). Fewer likes or an error: the batch as it was.
 */
export async function leanFeed<T extends MediaPost>(items: T[], sourceOf: (x: T) => string): Promise<T[]> {
  if (items.length < 2 || (await loadLikeCount()) < READY_LIKES) return items;
  const send = items.map((x) => ({ sourceId: sourceOf(x), post: { id: x.id, title: x.title, hasVideo: x.hasVideo, durationSec: x.durationSec, height: x.height, photoCount: x.photoCount, groups: x.groups } }));
  const r = await callCore<{ ready: boolean; order: number[] }>('media.tasteLean', { items: send }).catch(() => null);
  if (!r?.ready || r.order.length !== items.length) return items;
  return r.order.map((i) => items[i] as T);
}

// A restored backup brings its own likes: the copy and the count are read again.
onBackupRestored(likesChanged);
