// A tachinovel-anime/1 adapter for a FAKE site (tests/anime-franchise.test.ts answers https://franchise.test from
// catalogue.json in memory). It hands the engine list items, season lists and related lists in the shape anime site 1's
// adapter does (cluster, ids.tvdb, relation), so the season grouping is tested end to end without any real site.
module.exports = {
  format: 'tachinovel-anime/1',
  create(ctx) {
    const SITE = 'https://franchise.test';
    const api = async (path) => (await ctx.http.json(SITE + path)).data;
    return {
      id: 'fr-site',
      name: 'Franchise Site',
      site: SITE,
      version: '1.0.0',
      lang: 'en',
      adult: false,
      rate: { maxConcurrent: 4, minGapMs: 0 },
      filters: [{ id: 'genres', name: 'Genres', kind: 'multi', verified: true, options: [{ id: 'Action', name: 'Action' }, { id: 'Drama', name: 'Drama' }] }],
      async catalogue(next, filters) {
        return api('/list?' + new URLSearchParams({ cursor: next || '0', f: JSON.stringify(filters || {}) }).toString());
      },
      async search(query, next) {
        return api('/list?' + new URLSearchParams({ cursor: next || '0', q: query }).toString());
      },
      async details(key) {
        return api('/show/' + encodeURIComponent(key));
      },
      async episodes(key) {
        return (await api('/show/' + encodeURIComponent(key) + '/episodes')).items;
      },
      async sources(key, ep) {
        return { number: ep, variants: [{ audio: 'sub', subs: 'none', provider: 'P', servers: [{ name: 'A', streams: [{ url: 'https://cdn.franchise.test/' + key + '/' + ep + '.m3u8' }] }], subtitles: [] }], skips: [] };
      },
    };
  },
};
