/**
 * Stress galleries for the gallery stress harness (tools/gallery-stress.ts), personal flavor, demo mode only:
 * invented sources on https://gallery.example.test/ (fake-gallery.ts serves the pictures and the test video)
 * with extreme data, to find what breaks or slows down at scale. Nothing here is a real site.
 *
 * One adapter covers every extreme, picked by the list being asked for:
 *   - latest(): `mode` 'big' (3,000 posts per page), 'dupes' (each page repeats half of the one before),
 *     'loop' (the same page forever with hasNext), 'slow' (5 s per page), 'flaky' (every other page throws),
 *     'normal' (60 per page);
 *   - search(q): 'loop' / 'slow' / 'fail' / 'dupes' / 'big' act like those modes; anything else matches titles;
 *   - groups('genre'): 15,000 genres (1,000 a page, 15 pages; spellings that merge, e.g. "Big-Tits" / "BIG TITS
 *     VIDEOS"), groups('person'): 5,000 people (100 a page), both searchable;
 *   - posts: 200-character titles, emoji / RTL / CJK / markup-looking titles, empty titles, missing covers,
 *     broken cover URLs (404), lengths of 0 s and 10 h, unknown lengths, 240p..2160p, 500-photo sets;
 *   - post('p-photos500') = 500 photos, post('p-videos300') = 300 videos, every post's id is shared by every
 *     stress source (ids collide across sources, like sites with numeric ids);
 *   - search('specials') = the two special posts above;
 *   - stats(): search('__stats') returns one post whose title is the adapter's call counters (JSON).
 */
import { MEDIA_FORMAT } from '../../src/core/media/contract.ts';
import { GALLERY_SITE } from './fake-gallery.ts';

export interface StressConfig {
  mode?: 'normal' | 'big' | 'dupes' | 'loop' | 'slow' | 'flaky';
  /** Genres the source lists (default 15,000) and how many a page. */
  genres?: number;
  genrePage?: number;
  /** People the source lists (default 5,000), 100 a page. */
  people?: number;
  /** Posts in the source (default 6,000). */
  total?: number;
  /** Latency added to every post() call (ms; ctx.sleep), e.g. 300 for a site-like post page. */
  postMs?: number;
  /** Latency added to every list page (ms). 'slow' mode uses 5,000. */
  listMs?: number;
  /** Lists show no lengths (the app looks them up per tile). */
  noLengths?: boolean;
  /** Offset for genre names, so two sources overlap only partly (default 0). */
  genreShift?: number;
}

/** CommonJS adapter source (what media.add installs). */
export function stressAdapter(id: string, name: string, cfg: StressConfig = {}): string {
  return `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
  const SITE = '${GALLERY_SITE}';
  const CFG = ${JSON.stringify(cfg)};
  const MODE = CFG.mode || 'normal';
  const TOTAL = CFG.total || 6000;
  const NG = CFG.genres === undefined ? 15000 : CFG.genres;
  const GPAGE = CFG.genrePage || 1000;
  const NP = CFG.people === undefined ? 5000 : CFG.people;
  const SHIFT = CFG.genreShift || 0;
  const stats = { latest: 0, search: 0, groups: 0, groupPosts: 0, post: 0, resolveVideo: 0, feed: 0, bookmark: 0 };
  const wait = (ms) => (ms > 0 && ctx.sleep ? ctx.sleep(ms) : Promise.resolve());
  const LONG = 'A very long title that goes on and on about the shoot, the place, the light, the outfit, the camera, the edit and everything else the uploader wanted to say before the site cut it off at two hundred chars';
  const ODD = ['🔥🔥 Beach day 🌊🏖️ part 2 💦', 'عرض الأزياء على الشاطئ عند الغروب', '夏の撮影会 コスプレ 写真集', '<b>"Quotes" & <tags></b> \\' it\\'s fine', '', '   ', 'Cos night 🎭 cosplay set', LONG];
  const WORDS = ['big', 'tits', 'ass', 'amateur', 'asian', 'latina', 'ebony', 'blonde', 'brunette', 'redhead', 'milf', 'teen', 'outdoor', 'beach', 'studio', 'cosplay', 'anime', 'pov', 'hd', 'vr', 'solo', 'couple', 'lesbian', 'massage', 'yoga', 'fitness', 'lingerie', 'stockings', 'heels', 'office', 'nurse', 'maid', 'school', 'gym', 'shower', 'pool', 'night', 'party', 'dance', 'tattoo', 'piercing', 'natural', 'curvy', 'petite', 'tall', 'skinny', 'chubby', 'mature', 'granny', 'japanese', 'korean', 'chinese', 'thai', 'indian', 'arab', 'russian', 'german', 'french', 'italian', 'british', 'american', 'canadian', 'brazilian', 'colombian'];
  const STYLES = [(s) => s.replace(/\\b\\w/g, (c) => c.toUpperCase()), (s) => s.replace(/ /g, '-'), (s) => s.toUpperCase() + ' VIDEOS', (s) => s + ' porn', (s) => s];
  const genreName = (n) => {
    const k = n + SHIFT;
    const a = WORDS[k % WORDS.length];
    const b = WORDS[Math.floor(k / WORDS.length) % WORDS.length];
    const c = Math.floor(k / (WORDS.length * WORDS.length));
    const base = c ? a + ' ' + b + ' ' + c : (a === b ? a : a + ' ' + b);
    return STYLES[k % STYLES.length](base);
  };
  const personName = (n) => ['Ari', 'Bea', 'Cy', 'Dee', 'Eli', 'Fen', 'Gia', 'Hal', 'Ivy', 'Jo'][n % 10] + ' ' + ['Vale', 'Lorne', 'Marsh', 'Hollow', 'Strand', 'Rowe', 'Holt', 'Quill'][Math.floor(n / 10) % 8] + (n >= 80 ? ' ' + n : '');
  const DAY = 86400000;
  const NOW = Date.UTC(2026, 9, 6, 12);
  const mk = (i) => {
    const video = i % 4 !== 0;
    const title = i % 7 === 0 ? ODD[(i / 7) % ODD.length] : (i % 11 === 0 ? LONG.slice(0, 200) : 'Stress post ' + i + ' ' + genreName(i % 300));
    const coverKind = i % 13 === 0 ? 'none' : i % 17 === 0 ? 'broken' : 'ok';
    const p = { id: 'p' + i, title, hasVideo: video, date: new Date(NOW - i * DAY / 3).toISOString(), views: ((i * 7919) % 99991) * 13, rating: 40 + ((i * 37) % 60),
      groups: [{ kind: 'person', id: 'a' + (i % NP || 0), name: personName(i % (NP || 1)) }, { kind: 'genre', id: 'g' + (i % 300), name: genreName(i % 300) }] };
    if (coverKind === 'ok') p.cover = SITE + '/c/' + (i % 3000) + '.png';
    if (coverKind === 'broken') p.cover = SITE + '/broken/' + i + '.png';
    if (video) {
      if (!CFG.noLengths) p.durationSec = i % 29 === 0 ? 0 : i % 31 === 0 ? 36000 : i % 5 === 1 ? undefined : 30 + ((i * 53) % 3000);
      p.height = [240, 360, 720, 1080, 2160, undefined][i % 6];
      if (i % 9 === 0) p.photoCount = 500;
    } else p.photoCount = i % 9 === 0 ? 500 : 3 + (i % 40);
    return p;
  };
  const cache = new Map();
  const at = (i) => { let p = cache.get(i); if (!p) { p = mk(i); if (cache.size < 20000) cache.set(i, p); } return p; };
  const range = (from, n) => { const out = []; for (let k = 0; k < n; k++) { const i = from + k; if (i >= 1 && i <= TOTAL) out.push(at(i)); } return out; };
  const byKind = (list, f) => list.filter((p) => f === 'video' ? p.hasVideo : f === 'photo' ? !p.hasVideo : true);
  async function listPage(mode, page, filter) {
    if (CFG.listMs) await wait(CFG.listMs);
    if (mode === 'slow') await wait(5000);
    if (mode === 'flaky' && page % 2 === 0) throw new Error('Stress: page ' + page + ' failed (every other page does)');
    if (mode === 'big') return { items: byKind(range((page - 1) * 3000 + 1, 3000), filter), hasNext: page * 3000 < TOTAL };
    if (mode === 'loop') return { items: byKind(range(1, 30), filter), hasNext: true };
    if (mode === 'dupes') return { items: byKind(range((page - 1) * 30 + 1, 60), filter), hasNext: page < 100 };
    return { items: byKind(range((page - 1) * 60 + 1, 60), filter), hasNext: page * 60 < TOTAL };
  }
  return { id: '${id}', name: '${name}', site: SITE, version: '1.0.0', icon: SITE + '/i/1.png',
    kinds: ['person', 'genre'], groupLabels: { person: 'People', genre: 'Genres' },
    filters: { sorts: ['newest', 'views', 'rating', 'longest'], duration: true, quality: true, type: true },
    async latest(page, filter) { stats.latest++; return listPage(MODE, page, filter); },
    async search(q, page) {
      stats.search++;
      const t = String(q);
      if (t === '__stats') return { items: [{ id: 'stats', title: JSON.stringify(stats), hasVideo: false }], hasNext: false };
      if (t === 'specials') return { items: [{ id: 'p-photos500', title: '500 photos', hasVideo: false, photoCount: 500, cover: SITE + '/c/1.png' }, { id: 'p-videos300', title: '300 videos', hasVideo: true, photoCount: 2, durationSec: 31, cover: SITE + '/c/2.png' }], hasNext: false };
      if (['loop', 'slow', 'fail', 'dupes', 'big', 'flaky'].includes(t)) {
        if (t === 'fail') throw new Error('Stress: search failed');
        return listPage(t, page, 'all');
      }
      const low = t.toLowerCase();
      const hits = [];
      for (let i = 1; i <= TOTAL && hits.length < page * 60; i++) { const p = at(i); if (p.title.toLowerCase().includes(low)) hits.push(p); }
      return { items: hits.slice((page - 1) * 60, page * 60), hasNext: hits.length >= page * 60 };
    },
    async groups(kind, page, query) {
      stats.groups++;
      const qq = query ? String(query).toLowerCase() : '';
      if (kind === 'genre') {
        if (!qq) {
          const items = [];
          for (let n = (page - 1) * GPAGE; n < Math.min(NG, page * GPAGE); n++) items.push({ kind: 'genre', id: 'g' + n, name: genreName(n), count: 1 + ((n * 7) % 5000) });
          return { items, hasNext: page * GPAGE < NG };
        }
        const all = [];
        for (let n = 0; n < NG; n++) { const nm = genreName(n); if (nm.toLowerCase().includes(qq)) all.push({ kind: 'genre', id: 'g' + n, name: nm, count: 1 + ((n * 7) % 5000) }); }
        return { items: all.slice((page - 1) * 100, page * 100), hasNext: page * 100 < all.length };
      }
      const people = [];
      for (let n = 0; n < NP; n++) { const nm = personName(n); if (!qq || nm.toLowerCase().includes(qq)) people.push(n); }
      const slice = people.slice((page - 1) * 100, page * 100).map((n) => ({ kind: 'person', id: 'a' + n, name: personName(n), count: 1 + (n % 90), ...(n % 3 ? {} : { cover: SITE + '/c/' + (n % 3000) + '.png' }) }));
      return { items: slice, hasNext: page * 100 < people.length };
    },
    async groupPosts(g, page, filter) {
      stats.groupPosts++;
      if (CFG.listMs) await wait(CFG.listMs);
      const n = Number(String(g.id).slice(1)) || 0;
      const items = byKind(range((page - 1) * 60 + 1 + (n % 50), 60), filter);
      return { items, hasNext: page < 20 };
    },
    async post(pid) {
      stats.post++;
      if (CFG.postMs) await wait(CFG.postMs);
      if (pid === 'p-photos500') return { id: pid, title: '500 photos', hasVideo: false, groups: [], videos: [], photos: Array.from({ length: 500 }, (_, k) => ({ url: SITE + '/p/' + k + '.png', width: 180, height: 270 })) };
      if (pid === 'p-videos300') return { id: pid, title: '300 videos', hasVideo: true, photoCount: 2, groups: [], photos: [{ url: SITE + '/p/1.png', width: 180, height: 270 }, { url: SITE + '/p/2.png', width: 180, height: 270 }], videos: Array.from({ length: 300 }, (_, k) => ({ ref: 'v' + k + '-' + k, title: 'Clip ' + (k + 1), durationSec: k === 0 ? 0 : 30 + k })) };
      const i = Number(String(pid).slice(1));
      if (!Number.isFinite(i) || i < 1 || i > TOTAL) throw new Error('No such post');
      const p = at(i);
      const nPh = p.photoCount || 0;
      const photos = Array.from({ length: nPh }, (_, k) => ({ url: k % 50 === 7 ? SITE + '/broken/p' + k + '.png' : SITE + '/p/' + ((i * 10 + k) % 4000) + '.png', ...(k % 3 ? { width: 180, height: 270 } : {}) }));
      const videos = p.hasVideo ? Array.from({ length: 1 + (i % 3) }, (_, k) => ({ ref: 'v' + i + '-' + k, title: 'Clip ' + (k + 1), durationSec: p.durationSec })) : [];
      return { ...p, photos, videos, url: SITE + '/post/' + pid };
    },
    async resolveVideo(ref) { stats.resolveVideo++; return { url: SITE + '/v/' + (Number(String(ref).slice(1).split('-')[0]) % 3) + '.mp4', type: 'mp4' }; },
  }; } };`;
}

/** An adapter whose create() throws (installed by writing its file directly, as a site change would break it). */
export function throwingAdapter(id: string, name: string): string {
  return `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) { throw new Error('Stress: ${name} broke while loading'); } };`;
}

/** The tile fields Saved/History/Downloads keep for a stress post (same data as the adapter's mk()). */
export function stressTile(i: number): { id: string; title: string; hasVideo: boolean; cover?: string; durationSec?: number; height?: number; photoCount?: number } {
  const video = i % 4 !== 0;
  const t: { id: string; title: string; hasVideo: boolean; cover?: string; durationSec?: number; height?: number; photoCount?: number } = { id: `p${i}`, title: `Saved stress post ${i} ${'x'.repeat(i % 7 === 0 ? 180 : 0)}`, hasVideo: video };
  if (i % 13 !== 0) t.cover = `${GALLERY_SITE}/c/${i % 3000}.png`;
  if (video) {
    if (i % 5 !== 1) t.durationSec = 30 + ((i * 53) % 3000);
    t.height = [240, 360, 720, 1080, 2160][i % 5];
  } else t.photoCount = 3 + (i % 40);
  return t;
}
