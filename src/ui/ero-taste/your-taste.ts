/**
 * Settings › ERO › Your Taste and the Liked grid (ero-taste chunk). Your Taste lists what the app learned from my likes,
 * saves, watched-to-the-end videos, downloads and skips (core media.taste), grouped like the model (Genres, People,
 * Sources, Length, Quality, Type), each with its strength; removing one mutes it (Undo in the toast; Removed lists them
 * to restore later); Reset Taste clears every like and signal after a confirm. Liked = every liked post, newest first,
 * a page at a time (core media.liked), the same tiles as Saved.
 */
import { showToast } from '@v1/ui/state/toast.ts';
import { callCore } from '../capacitor-client.ts';
import { confirmStep, esc, icon, type Panel, toast } from '../native/panel.ts';
import type { MediaPost } from '../../core/media/contract.ts';
import { emptyHtml, errBox, errText, type FeedPost, galleryPanel, gallerySources, genreArt, genreCard, genreEntries, type GenreEntry, haptic, type MediaSourceInfo, openFeed, openPost, pager, postTile, tapOk } from '../media/media-ui.ts';
import { likesChanged, onLikes, READY_LIKES } from '../media/likes.ts';
import { ensureTasteStyle } from './style.ts';

interface Feature {
  key: string;
  label: string;
  weight: number;
  strength: number;
}
interface Taste {
  likes: number;
  signals: number;
  ready: boolean;
  groups: { type: string; items: Feature[] }[];
  muted: { key: string; label: string }[];
}
interface Liked {
  sourceId: string;
  post: MediaPost;
  at: number;
}

const GROUP_NAMES: Record<string, string> = { genre: 'Genres', person: 'People', source: 'Sources', length: 'Length', res: 'Quality', type: 'Type' };
/** Liked tiles per page. */
const PAGE = 60;

export function openYourTaste(): Panel {
  ensureTasteStyle();
  const p = galleryPanel('Your Taste', 'ero-your-taste');
  p.body.classList.add('tn-ty');
  let t: Taste | null = null;
  const draw = async (): Promise<void> => {
    let genres: GenreEntry[];
    try {
      [t, genres] = await Promise.all([callCore<Taste>('media.taste'), genreEntries().catch((): GenreEntry[] => [])]);
    } catch (err) {
      p.body.innerHTML = errBox(err, '', true);
      return;
    }
    const n = t.likes;
    const likes = `<div class="card"><button type="button" class="row tap tap-row likes" data-tyliked data-testid="taste-liked"><span class="ic" aria-hidden="true">${icon('heart.fill', 16)}</span><span class="main"><span>Liked</span><span class="sub">${n < READY_LIKES ? `${READY_LIKES - n} more ${READY_LIKES - n === 1 ? 'like turns' : 'likes turn'} on For You` : 'For You is on'}</span></span><span class="row-value" data-testid="taste-like-count">${n}</span>${icon('chevron.right', 13, 'row-chevron')}</button></div><p class="note">Likes, saves, videos watched to the end and downloads teach For You what to show. Skipping a video in Watch within a few seconds counts a little against it. Older activity counts less over time.</p>`;
    const meter = (f: Feature): string =>
      `<span class="bar" role="meter" aria-label="${esc(f.label)} strength" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(f.strength * 100)}"><i style="width:${Math.max(4, Math.round(f.strength * 100))}%"></i></span>`;
    const remove = (f: Feature, cls = 'rm tap'): string =>
      `<button type="button" class="${cls}" data-tymute="${esc(f.key)}" data-label="${esc(f.label)}" aria-label="Remove ${esc(f.label)} from your taste">${icon('minus.circle.fill', 22)}</button>`;
    // Genres as picture cards (the genre's newest post), each with its strength bar and remove button.
    const byKey = new Map(genres.map((g) => [g.key, g]));
    const groups = t.groups
      .map(
        (g) =>
          `<div class="sec" style="padding-left:0">${esc(GROUP_NAMES[g.type] ?? g.type)}</div>${
            g.type === 'genre'
              ? `<div class="tn-m-gens is-2" data-testid="taste-group-genre">${g.items
                  .map((f) => genreCard({ name: f.label, sources: byKey.get(f.key.slice(6))?.sources }, { tag: 'div', attrs: 'data-testid="taste-feature"', extra: `${meter(f)}${remove(f, 'tn-ty-gx tap')}` }))
                  .join('')}</div>`
              : `<div class="card" data-testid="taste-group-${esc(g.type)}">${g.items
                  .map((f) => `<div class="row" data-testid="taste-feature"><span class="main"><span class="ellipsis">${esc(f.label)}</span>${meter(f)}</span>${remove(f)}</div>`)
                  .join('')}</div>`
          }`,
      )
      .join('');
    const none = !t.groups.length ? `<p class="note" data-testid="taste-empty">Nothing learned yet. Like a few posts to get started.</p>` : '';
    const muted = t.muted.length
      ? `<div class="sec" style="padding-left:0">Removed</div><div class="card">${t.muted
          .map((m) => `<div class="row"><span class="main"><span class="ellipsis">${esc(m.label)}</span><span class="sub">Not used for picks</span></span><button type="button" class="link" data-tyrestore="${esc(m.key)}" data-label="${esc(m.label)}">Restore</button></div>`)
          .join('')}</div>`
      : '';
    const reset = n || t.signals || t.groups.length || t.muted.length ? `<div class="card" style="margin-top:28px"><button type="button" class="row tap tap-row reset" data-tyreset data-testid="taste-reset">Reset Taste</button></div>` : '';
    p.body.innerHTML = `${likes}${groups}${none}${muted}${reset}<div style="height:32px"></div>`;
    genreArt(p.body);
  };
  const mute = (key: string, label: string, on: boolean, undo: boolean): void => {
    void callCore('media.tasteMute', { key, on })
      .then(() => {
        void draw();
        if (undo) showToast(on ? `Removed ${label}` : `Restored ${label}`, { undo: () => mute(key, label, !on, false) });
      })
      .catch((err: unknown) => toast(errText(err), true));
  };
  p.body.addEventListener('click', (ev) => {
    const el = ev.target as Element;
    if (el.closest('[data-tyliked]')) {
      if (tapOk()) openLiked();
      return;
    }
    const rm = el.closest<HTMLElement>('[data-tymute]');
    if (rm) {
      haptic();
      rm.closest('.row, [data-genre-card]')?.remove();
      mute(rm.dataset.tymute ?? '', rm.dataset.label ?? '', true, true);
      return;
    }
    const back = el.closest<HTMLElement>('[data-tyrestore]');
    if (back) return mute(back.dataset.tyrestore ?? '', back.dataset.label ?? '', false, true);
    if (el.closest('[data-tyreset]')) {
      void confirmStep('Reset Taste?', 'Every like, what For You learned and the features you removed are cleared. Saved posts and downloads stay. This can’t be undone.', 'Reset Taste').then((ok) => {
        if (!ok) return;
        void callCore('media.tasteReset')
          .then(() => {
            likesChanged();
            toast('Taste reset');
            void draw();
          })
          .catch((err: unknown) => toast(errText(err), true));
      });
    }
  });
  p.onClose(onLikes((_k, learned) => void (learned || draw())));
  void draw();
  return p;
}

/** Every liked post, newest first, a page at a time; tap a video = the swipe feed over the liked videos loaded so far. */
export function openLiked(): Panel {
  ensureTasteStyle();
  const p = galleryPanel('Liked', 'ero-liked');
  const host = document.createElement('div');
  p.body.append(host);
  let shown: { source: MediaSourceInfo; post: MediaPost }[] = [];
  let stop: (() => void) | null = null;
  const draw = (): void => {
    stop?.();
    shown = [];
    const byId = new Map((gallerySources() ?? []).map((s) => [s.id, s]));
    stop = pager(
      p.body,
      host,
      async (page) => {
        const r = await callCore<{ items: Liked[]; total: number }>('media.liked', { offset: (page - 1) * PAGE, limit: PAGE });
        const items = r.items.flatMap((x) => {
          const source = byId.get(x.sourceId);
          return source ? [{ source, post: x.post, i: shown.push({ source, post: x.post }) - 1 }] : [];
        });
        return { items, hasNext: page * PAGE < r.total };
      },
      (items) => items.map(({ source, post, i }) => postTile(post, undefined, source).replace('data-post=', `data-lidx="${i}" data-x=`)).join(''),
      () => emptyHtml('Nothing Liked Yet', 'Tap the heart on a post or video to like it. Likes teach For You what to show and stay inside this app.'),
      'tn-m-grid',
      undefined,
      { local: true, keyOf: (x) => `${x.source.id}|${x.post.id}` },
    ).stop;
  };
  p.body.addEventListener('click', (ev) => {
    const el = ev.target as Element;
    if (el.closest('[data-tsave], [data-xsave], [data-tdl]')) return;
    const tile = el.closest<HTMLElement>('[data-lidx]');
    const hit = tile ? shown[Number(tile.dataset.lidx)] : undefined;
    if (!hit || !tapOk()) return;
    if (!hit.post.hasVideo) return void openPost(hit.source, hit.post);
    const vids: FeedPost[] = shown.filter((x) => x.post.hasVideo).map((x) => ({ ...x.post, src: x.source }));
    const index = Math.max(0, vids.findIndex((x) => x.id === hit.post.id && x.src?.id === hit.source.id));
    openFeed(hit.source, 'Liked', () => Promise.resolve({ items: [], hasNext: false }), { posts: vids, index, nextPage: 2, hasNext: false });
  });
  // A post unliked (or liked) elsewhere: the grid is read again when it changes.
  let again = 0;
  p.onClose(
    onLikes((_k, learned) => {
      if (learned) return;
      window.clearTimeout(again);
      again = window.setTimeout(draw, 300);
    }),
  );
  p.onClose(() => stop?.());
  draw();
  return p;
}
