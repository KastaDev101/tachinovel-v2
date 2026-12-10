// A tachinovel-anime/1 adapter for the FAKE anime site (tests/anime-service.test.ts serves https://anime.test from
// memory). Made-up shows only; it exercises every contract corner the engine must clean up: relative and http URLs,
// odd headers, duplicate keys, a takedown (REMOVED), a page behind the site's own script (NEEDS_BROWSER), an
// account-only call (LOGIN), a provider that needs playlist rewriting, SRT served as ".vtt".
module.exports = {
  format: 'tachinovel-anime/1',
  create(ctx) {
    const SITE = 'https://anime.test';
    const api = async (path) => (await ctx.http.json(SITE + path)).data;
    return {
      id: 'demo-site',
      name: 'Demo Site',
      site: SITE,
      version: '1.2.0',
      lang: 'en',
      adult: true,
      rate: { maxConcurrent: 2, minGapMs: 0 },
      imageHeaders: { Referer: SITE + '/', Cookie: 'nope' },
      filters: [
        { id: 'sort', name: 'Sort', kind: 'sort', default: 'trending', options: [{ id: 'trending', name: 'Trending' }, { id: 'score', name: 'Score' }] },
        { id: 'genres', name: 'Genres', kind: 'multi', options: [{ id: 'Action', name: 'Action' }, { id: 'Horror', name: 'Horror' }] },
        { id: 'year', name: 'Year', kind: 'range', min: 2000, max: 2026 },
        { id: 'adult', name: 'Adult', kind: 'select', options: [{ id: 'true', name: 'Yes' }, { id: 'false', name: 'No' }] },
        { id: 'bogus', name: 'Bad kind', kind: 'wheel' },
      ],
      async home() {
        const d = await api('/home');
        return d.shelves;
      },
      async catalogue(next, filters) {
        const q = new URLSearchParams({ cursor: next || '0', f: JSON.stringify(filters || {}) });
        return api('/list?' + q.toString());
      },
      async search(query, next, filters) {
        const q = new URLSearchParams({ cursor: next || '0', q: query, f: JSON.stringify(filters || {}) });
        return api('/list?' + q.toString());
      },
      async recent() {
        return (await api('/recent')).items;
      },
      async schedule(week) {
        return (await api('/schedule?w=' + week)).items;
      },
      async details(key) {
        if (key === 'gone') throw new Error('REMOVED: taken down');
        if (key === 'gated') {
          if (!ctx.cookie(SITE + '/', 'session')) throw new Error('NEEDS_BROWSER: ' + SITE + '/watch/gated');
        }
        if (key === 'members') throw new Error('LOGIN: members only');
        return api('/show/' + key);
      },
      async episodes(key) {
        return (await api('/show/' + key + '/episodes')).items;
      },
      async sources(key, ep) {
        return api('/show/' + key + '/episodes/' + ep);
      },
    };
  },
};
