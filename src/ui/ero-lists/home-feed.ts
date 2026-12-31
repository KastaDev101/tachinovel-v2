/**
 * Settings › ERO › Home Feed (owner, 2026-12-11): what each gallery source adds to ERO › Home's endless merged grid
 * (New Today / Earlier), as a Videos and a Photos toggle pill per source (one row each, so the whole list fits one
 * screen; a grouped section with two iOS switches per source was rendered too and took three rows per source).
 * Both on = every post (the default), one on = only that kind (a post with a video and photos shows when either is on: core/media/home.ts homeKindShown), both off = the
 * source is out of the grid. A source turned off stays everywhere else (its page, Search, Following, Saved, the feeds).
 *
 * Core: media.setHomeFeed (prefs home, by source id: holds through updates, reinstalls and backups, and over an
 * adapter's own homeFeed default); the source list carries the result (homeFeed), so the Home redraws its grid as soon
 * as the list is read again. Opened from Settings › ERO and from the Home's "all hidden" note. A gallery panel (slides
 * in, edge-swipe back), panel.ts's grouped list: a row per source (icon, name, what it adds), then its two pills.
 */
import { esc, icon, toast } from '../native/panel.ts';
import { callCore } from '../capacitor-client.ts';
import { fadeIn, galleryPanel, gallerySources, MEDIA_SOURCES_CHANGED, refreshMediaSources } from '../media/media-ui.ts';

const STYLE = `
.tn-v .tn-eh-hf .row{gap:8px;min-height:58px;padding-top:7px;padding-bottom:7px;padding-right:10px}
.tn-v .tn-eh-hf .ic{position:relative;flex:none;width:30px;height:30px;border-radius:8px;overflow:hidden;background:var(--fill,rgba(120,120,128,.24));display:grid;place-items:center;color:var(--label-2)}
.tn-v .tn-eh-hf .ic img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .25s}
.tn-v .tn-eh-hf .ic img.is-in{opacity:1}
.tn-v .tn-eh-hf .main{margin-left:4px}
.tn-v .tn-eh-hf .main b{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tn-v .tn-eh-hf .main .sub{white-space:nowrap}
.tn-v .tn-eh-hfp{flex:none;height:44px;display:grid;place-items:center}
.tn-v .tn-eh-hfp>span{height:32px;padding:0 12px 0 10px;border-radius:16px;display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-subhead,15px);font-weight:600;background:var(--fill,rgba(120,120,128,.24));color:var(--label-2);transition:background .15s,color .15s}
.tn-v .tn-eh-hfp>span i{display:inline-flex;width:14px;justify-content:center;font-style:normal}
.tn-v .tn-eh-hfp[aria-pressed=true]>span{background:var(--tint);color:var(--on-tint,#fff)}
.tn-v .tn-eh-hfp:active>span{opacity:.7}
`;
let styled = false;

export const HOME_FEED_FOOTER = 'Sources turned off still show in Search, their own page, Following and Saved.';

/** The Home Feed screen (Settings › ERO › Home Feed). */
export function openHomeFeed(): ReturnType<typeof galleryPanel> {
  if (!styled) {
    styled = true;
    const s = document.createElement('style');
    s.textContent = STYLE;
    document.head.append(s);
  }
  const p = galleryPanel('Home Feed', 'media-home-feed');
  const draw = (): void => {
    const list = gallerySources();
    if (list === null) {
      void refreshMediaSources();
      return;
    }
    if (!list.length) {
      p.body.innerHTML = `<p class="note" style="padding-top:24px;text-align:center" data-testid="home-feed-empty">No gallery sources yet. Add one on the Spicy Home.</p>`;
      return;
    }
    const pill = (id: string, name: string, kind: 'videos' | 'photos', on: boolean): string => {
      const label = kind === 'videos' ? 'Videos' : 'Photos';
      return `<button type="button" class="tn-eh-hfp tap" aria-pressed="${on}" data-hf="${esc(id)}" data-hfkind="${kind}" data-testid="home-feed-${esc(id)}-${kind}" aria-label="${esc(name)}: ${label} in the Home Feed"><span><i aria-hidden="true">${on ? icon('checkmark', 12) : icon('plus', 12)}</i>${label}</span></button>`;
    };
    p.body.innerHTML = `<p class="note" style="padding-top:12px">What each source adds to New Today and Earlier on the Spicy Home.</p><div class="card tn-eh-hf" style="margin-top:18px" data-testid="home-feed-list">${list
      .map((s) => {
        const k = s.homeFeed ?? { videos: true, photos: true };
        const state = k.videos && k.photos ? 'Everything' : k.videos ? 'Videos only' : k.photos ? 'Photos only' : 'Off';
        const ic = `<span class="ic" aria-hidden="true">${icon('photo.on.rectangle', 16)}${s.icon ? `<img src="${esc(s.icon)}" alt="" referrerpolicy="no-referrer" data-fade>` : ''}</span>`;
        return `<div class="row" data-hfsrc="${esc(s.id)}">${ic}<span class="main"><b>${esc(s.name)}</b><span class="sub" data-hfstate>${state}</span></span>${pill(s.id, s.name, 'videos', k.videos)}${pill(s.id, s.name, 'photos', k.photos)}</div>`;
      })
      .join('')}</div><p class="note" style="padding-top:10px" data-testid="home-feed-footer">${esc(HOME_FEED_FOOTER)}</p>`;
    fadeIn(p.body);
  };
  p.body.addEventListener('click', (ev) => {
    const b = (ev.target as Element).closest<HTMLElement>('[data-hf]');
    const sourceId = b?.dataset.hf;
    const kind = b?.dataset.hfkind;
    if (!b || !sourceId || (kind !== 'videos' && kind !== 'photos')) return;
    const want = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(want)); // at once; the redraw after the source list is read again confirms it
    void callCore('media.setHomeFeed', { sourceId, [kind]: want })
      .then(() => refreshMediaSources())
      .catch(() => {
        b.setAttribute('aria-pressed', String(!want));
        toast('Couldn’t change the Home Feed', true);
      });
  });
  // The source list read again (this screen's own switches, a source added or removed): redraw.
  window.addEventListener(MEDIA_SOURCES_CHANGED, draw);
  p.onClose(() => window.removeEventListener(MEDIA_SOURCES_CHANGED, draw));
  draw();
  // Read the list again so the screen shows what the core holds now (an adapter's default, a restored backup).
  void refreshMediaSources();
  return p;
}
