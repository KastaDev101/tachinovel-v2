/**
 * ERO › Home's See All screens (Direction A §4: a section header with a chevron opens its full list):
 *  - Following: every followed person / tag across the sources (core media.home {all}: the same list and filters as
 *    the Home row, which shows the first 30), each with its real "N new" since that person was last opened
 *    (media.followNew, asked as the row comes on screen, at most FANOUT at a time); tap = the person's page;
 *  - Sources: every gallery source with the "new" count the Home already read for its card (none shown until it
 *    has), tap = the source; Add Source last.
 * Both are gallery panels (media-ui galleryPanel: slide in, edge-swipe back, privacy cover), drawn with panel.ts's
 * grouped-list markup and the Direction A ERO look (tokens-a.css §8).
 */
import { esc, icon } from '../native/panel.ts';
import type { HomeFollow } from '../ero-home/model.ts';
import {
  addSource,
  errBox,
  fadeIn,
  galleryPanel,
  gallerySources,
  img,
  MEDIA_SEEN,
  MEDIA_SOURCES_CHANGED,
  type MediaSourceInfo,
  openGroup,
  openSource,
  relayOf,
  tapOk,
} from '../media/media-ui.ts';
import { callCore } from '../capacitor-client.ts';

/** Follow counts asked at a time (ERO Home's FANOUT: ero-home/model.ts, not imported so it stays in its own script). */
const FANOUT = 4;
function limiter(n: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const queue: (() => void)[] = [];
  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const go = (): void => {
        active++;
        task()
          .then(resolve, reject)
          .finally(() => {
            active--;
            queue.shift()?.();
          });
      };
      if (active < n) go();
      else queue.push(go);
    });
}

type Panel = ReturnType<typeof galleryPanel>;

/** Following › See All. `type`: the Home pill (a person's "new" counts only posts of that kind, like the Home row). */
export function openFollowingList(type: string): Panel {
  const p = galleryPanel('Following', 'media-following');
  p.body.innerHTML = `<div class="card tn-eh-list">${'<div class="row"><span class="tn-eh-lav skel"></span><span class="main"><b class="skel" style="width:40%;height:14px"></b></span></div>'.repeat(4)}</div>`;
  let list: HomeFollow[] = [];
  let io: IntersectionObserver | null = null;
  const run = limiter(FANOUT);
  const asked = new Set<number>();
  const setNew = (row: HTMLElement, f: HomeFollow, source: string, label: string, isNew: boolean): void => {
    row.classList.toggle('is-new', isNew);
    const n = row.querySelector('[data-ehlnew]') as HTMLElement;
    n.textContent = label;
    n.hidden = label === '';
    row.setAttribute('aria-label', `${f.group.name}, ${source}${label ? `, ${label}` : ''}`);
  };
  const ask = (i: number): void => {
    const f = list[i];
    if (!f || asked.has(i)) return;
    asked.add(i);
    void run(() => callCore<{ count: number | null; more: boolean }>('media.followNew', { sourceId: f.sourceId, group: f.group, type }))
      .then((c) => {
        const row = p.body.querySelector<HTMLElement>(`[data-ehl="${i}"]`);
        if (!row || c.count === null) return;
        const name = gallerySources()?.find((s) => s.id === f.sourceId)?.name ?? '';
        setNew(row, f, name, c.count > 0 ? `${c.count}${c.more ? '+' : ''} new` : 'Up to date', c.count > 0);
      })
      .catch(() => undefined); // the person still shows; only the count is missing
  };
  const draw = async (): Promise<void> => {
    try {
      const sources = new Map((gallerySources() ?? []).map((s) => [s.id, s]));
      list = (await callCore<{ following: HomeFollow[] }>('media.home', { type, all: true })).following.filter((f) => sources.has(f.sourceId));
      asked.clear();
      io?.disconnect();
      if (!list.length) {
        p.body.innerHTML = `<div class="tn-m-empty"><b>Not Following Anyone</b>Tap Follow on a person or tag in any source to see their new posts here.</div>`;
        return;
      }
      p.body.innerHTML = `<p class="note tn-eh-lnote" data-testid="following-count">${list.length} ${list.length === 1 ? 'person or tag' : 'people and tags'}, every source</p><div class="card tn-eh-list" data-testid="following-list">${list
        .map((f, i) => {
          const s = sources.get(f.sourceId) as MediaSourceInfo;
          const initial = esc((f.group.name.trim()[0] ?? '?').toUpperCase());
          return `<button type="button" class="row" data-ehl="${i}" aria-label="${esc(f.group.name)}, ${esc(s.name)}"><span class="tn-eh-lav">${initial}${img(f.cover, '', relayOf(s))}</span><span class="main"><b>${esc(f.group.name)}</b><span class="sub">${esc(s.name)}</span></span><span class="val tn-eh-lnew" data-ehlnew hidden></span>${icon('chevron.right', 13, 'chev')}</button>`;
        })
        .join('')}</div>`;
      fadeIn(p.body);
      io = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            io?.unobserve(e.target);
            ask(Number((e.target as HTMLElement).dataset.ehl));
          }
        },
        { root: p.body, rootMargin: '300px 0px' },
      );
      for (const row of p.body.querySelectorAll<HTMLElement>('[data-ehl]')) io.observe(row);
    } catch (err) {
      p.body.innerHTML = errBox(err, '', true);
      p.body.querySelector('[data-retry]')?.addEventListener('click', () => void draw());
    }
  };
  p.body.addEventListener('click', (ev) => {
    const row = (ev.target as Element).closest<HTMLElement>('[data-ehl]');
    const f = row ? list[Number(row.dataset.ehl)] : undefined;
    const s = f && gallerySources()?.find((x) => x.id === f.sourceId);
    if (f && s && tapOk()) openGroup(s, { ...f.group, ...(f.cover ? { cover: f.cover } : {}) });
  });
  // Opening a person marks them seen (media-ui markSeen): their row is up to date from then on.
  const onSeen = (ev: Event): void => {
    const d = (ev as CustomEvent<{ sourceId: string; group?: { kind: string; id: string } }>).detail;
    if (!d.group) return;
    const i = list.findIndex((f) => f.sourceId === d.sourceId && f.group.kind === d.group?.kind && f.group.id === d.group?.id);
    const row = i < 0 ? null : p.body.querySelector<HTMLElement>(`[data-ehl="${i}"]`);
    const f = list[i];
    if (row && f) setNew(row, f, gallerySources()?.find((s) => s.id === f.sourceId)?.name ?? '', 'Up to date', false);
  };
  window.addEventListener(MEDIA_SEEN, onSeen);
  p.onClose(() => {
    window.removeEventListener(MEDIA_SEEN, onSeen);
    io?.disconnect();
  });
  void draw();
  return p;
}

/** Sources › See All. `newOf`: the Home's own reading of each source's "new" count ('' = not known, nothing shown). */
export function openSourcesList(newOf: (sourceId: string) => { label: string; isNew: boolean; failed: boolean }): Panel {
  const p = galleryPanel('Sources', 'media-sources');
  const draw = (): void => {
    const sources = gallerySources() ?? [];
    const rows = sources
      .map((s) => {
        const n = newOf(s.id);
        return `<button type="button" class="row${n.isNew ? ' is-new' : ''}" data-ehls="${esc(s.id)}" data-testid="sources-row-${esc(s.id)}" aria-label="${esc(s.name)}${n.label ? `, ${esc(n.label)}` : ''}"><span class="tn-eh-lic">${icon('photo.on.rectangle', 17)}${s.icon ? `<img src="${esc(s.icon)}" alt="" referrerpolicy="no-referrer" data-fade>` : ''}</span><span class="main"><b>${esc(s.name)}</b><span class="sub">Photos &amp; videos</span></span>${n.label ? `<span class="val tn-eh-lnew${n.failed ? ' is-err' : ''}">${esc(n.label)}</span>` : ''}${icon('chevron.right', 13, 'chev')}</button>`;
      })
      .join('');
    p.body.innerHTML = `${sources.length ? `<p class="note tn-eh-lnote" data-testid="sources-count">${sources.length} ${sources.length === 1 ? 'source' : 'sources'}</p><div class="card tn-eh-list" data-testid="sources-list">${rows}</div>` : ''}<div class="card tn-eh-list tn-eh-ladd"><button type="button" class="row" data-ehladd data-testid="sources-add"><span class="tn-eh-lic">${icon('plus', 17)}</span><span class="main"><b>Add Source</b><span class="sub">A photo &amp; video source file from Files</span></span></button></div>`;
    fadeIn(p.body);
  };
  p.body.addEventListener('click', (ev) => {
    const t = ev.target as Element;
    if (t.closest('[data-ehladd]')) return void addSource();
    const row = t.closest<HTMLElement>('[data-ehls]');
    const s = row ? gallerySources()?.find((x) => x.id === row.dataset.ehls) : undefined;
    if (s && tapOk()) openSource(s);
  });
  // A source added or removed (Add Source, Settings): the list follows.
  window.addEventListener(MEDIA_SOURCES_CHANGED, draw);
  p.onClose(() => window.removeEventListener(MEDIA_SOURCES_CHANGED, draw));
  draw();
  return p;
}
