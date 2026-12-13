/**
 * ERO › Home › For You (ero-taste chunk): the best matches for my likes among posts the app listed in the last 7 days
 * (core media.forYou, taste.ts), each with why ("Because: Cosplay · 1080p"). Fewer than 3 likes: a hint card. Drawn by
 * ero-home.ts into its For You section after Continue Watching, with its own row styles from ero-home's sheet.
 */
import { callCore } from '../capacitor-client.ts';
import { esc, icon } from '../native/panel.ts';
import type { HomeType } from '../../core/media/home.ts';
import type { MediaPost } from '../../core/media/contract.ts';
import { formatDuration, qualityBadge } from '../media/media-filters.ts';
import { fadeIn, type FeedPost, img, type MediaSourceInfo, openFeed, openPost, relayOf, tapOk } from '../media/media-ui.ts';
import { READY_LIKES } from '../media/likes.ts';
import { ensureTasteStyle } from './style.ts';

type Pick = MediaPost & { sourceId: string; why: string };
interface ForYou {
  ready: boolean;
  likes: number;
  items: Pick[];
}

const picksOf = new WeakMap<HTMLElement, { picks: Pick[]; sources: Map<string, MediaSourceInfo> }>();

/** Fills `host` (a section of ERO Home) for the pill `type`; `live` false = a newer redraw took over. */
export async function drawForYou(host: HTMLElement, type: HomeType, sources: MediaSourceInfo[], live: () => boolean): Promise<void> {
  ensureTasteStyle();
  let r: ForYou;
  try {
    r = await callCore<ForYou>('media.forYou', { type, limit: 24 });
  } catch {
    return; // an extra over the merged grid: stays hidden
  }
  if (!live()) return;
  const byId = new Map(sources.map((s) => [s.id, s]));
  const picks = r.items.filter((x) => byId.has(x.sourceId));
  picksOf.set(host, { picks, sources: byId });
  const head = '<h3 class="tn-eh-sh">For You</h3>';
  host.hidden = false;
  if (!r.ready) {
    const left = Math.max(0, READY_LIKES - r.likes);
    host.innerHTML = `${head}<div class="tn-ty-hint" data-testid="ero-home-foryou-hint"><span class="ic" aria-hidden="true">${icon('heart', 22)}</span><span><b>Like a few posts and picks show up here</b><span>Tap ${icon('heart', 12)} on a post or video. ${left === 1 ? '1 more like' : `${left} more likes`} to go.</span></span></div>`;
  } else if (!picks.length) {
    host.innerHTML = `${head}<p class="tn-eh-note" data-testid="ero-home-foryou-empty">No new picks right now. Picks come from what you browse; check back after a few lists.</p>`;
  } else {
    host.innerHTML = `${head}<div class="tn-eh-row" data-testid="ero-home-foryou-row">${picks
      .map((p, i) => {
        const s = byId.get(p.sourceId) as MediaSourceInfo;
        const len = p.hasVideo && p.durationSec ? formatDuration(p.durationSec) : '';
        const q = p.hasVideo ? qualityBadge(p.height, p.soft) : null;
        const title = p.title || `Post ${p.id} · ${s.name}`;
        const why = p.why ? `Because: ${p.why}` : s.name;
        return `<button type="button" class="tn-eh-cw tn-ty-pick tap" data-tyfy="${i}" data-testid="ero-home-foryou-pick" aria-label="${esc(title)}${p.hasVideo ? ', video' : ', photos'}, ${esc(why)}"><span class="art">${img(p.cover, '', relayOf(s))}${q ? `<span class="tn-eh-q">${q}</span>` : ''}${len ? `<span class="tn-eh-dur">${len}</span>` : ''}</span><b>${esc(title)}</b><span class="why">${esc(why)}</span></button>`;
      })
      .join('')}</div>`;
  }
  fadeIn(host);
  if (host.dataset.tyWired) return;
  host.dataset.tyWired = '1';
  host.addEventListener('click', (ev) => {
    const b = (ev.target as Element).closest<HTMLElement>('[data-tyfy]');
    const st = picksOf.get(host);
    const p = b && st ? st.picks[Number(b.dataset.tyfy)] : undefined;
    const s = p && st?.sources.get(p.sourceId);
    if (!p || !s || !st || !tapOk()) return;
    if (!p.hasVideo) return void openPost(s, p);
    // Videos: one swipe feed over the video picks, starting at this one.
    const vids: FeedPost[] = st.picks.filter((x) => x.hasVideo && st.sources.has(x.sourceId)).map((x) => ({ ...x, src: st.sources.get(x.sourceId) as MediaSourceInfo }));
    const index = Math.max(0, vids.findIndex((x) => x.id === p.id && x.src?.id === p.sourceId));
    openFeed(s, 'For You', () => Promise.resolve({ items: [], hasNext: false }), { posts: vids, index, nextPage: 2, hasNext: false });
  });
}
