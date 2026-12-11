/* Browse-groups mockups. Static: rebuilds the real Manhwa Browse DOM (dumped from the built app, demo mode) with
   the app's own classes. View: base.html#<opt>-<state>, opt A|B|C, state top|mid|grid|ero|eroOff. */
(function () {
  'use strict';
  const [opt, state] = (location.hash.slice(1) || 'A-top').split('-');
  const I = window.MK_ICONS;

  // ---------- small SVG icons (SF-like, drawn as masks so they tint like the app's) ----------
  const svg = (body, vb = '0 0 24 24') => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${body}</svg>`);
  const S = 'fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
  Object.assign(I, {
    filter: svg(`<path ${S} d="M4 7h16M7 12h10M10 17h4"/>`),
    chevDown: svg(`<path ${S} d="M6 9l6 6 6-6"/>`),
    chevRight: svg(`<path ${S} d="M9 6l6 6-6 6"/>`),
    up: svg(`<g fill="none" stroke="#000" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><path d="M12 16.5V8M8.2 11.6L12 7.8l3.8 3.8"/></g>`),
    gridSm: svg(`<g fill="#000"><rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2"/></g>`),
    rows: svg(`<g fill="#000"><rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="13" width="5" height="8" rx="1.5"/><rect x="9.5" y="13" width="5" height="8" rx="1.5"/><rect x="16" y="13" width="5" height="8" rx="1.5"/></g>`),
    searchBar: I.search,
    lock: svg(`<g fill="#000"><rect x="5" y="10.5" width="14" height="10.5" rx="2.5"/></g><path ${S} d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>`),
  });
  const icon = (u, size = 16, cls = '') => `<i class="icon ${cls}" aria-hidden="true" style="--icon: url(&quot;${u}&quot;); --icon-size: ${size}px;"></i>`;

  // ---------- placeholder covers (same recipe as the app's demo covers, no baked-in text) ----------
  function cover(seed, hue, wide) {
    const h2 = (hue + 50) % 360;
    const c = (hue + 180 + (seed * 37) % 60) % 360;
    const w = wide ? 450 : 300, h = wide ? 300 : 450;
    const cx = 60 + ((seed * 53) % (w - 120)), cy = 70 + ((seed * 29) % 90), r = 46 + (seed % 4) * 10;
    const base = h * 0.73;
    const p = `M0 ${base} L${w * 0.4} ${base - 80 - (seed % 3) * 20} L${w * 0.7} ${base - 20} L${w} ${base - 90} V${h} H0z`;
    const s = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="hsl(${hue},68%,56%)"/><stop offset="1" stop-color="hsl(${h2},62%,20%)"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/><circle cx="${cx}" cy="${cy}" r="${r}" fill="hsla(${c},80%,78%,.34)"/><path d="${p}" fill="rgba(0,0,0,.34)"/></svg>`;
    return 'data:image/svg+xml,' + encodeURIComponent(s);
  }

  // ---------- made-up series per group (invented names; "site N" only) ----------
  const GROUPS = {
    general: { name: 'General', hue: 200, sources: 9, titles: ['Reborn Duke II', 'Silent Demon King Origins', 'The Shadow Blacksmith II', 'Crimson Hunter', 'Moonlit Demon King II', 'Solo Assassin', 'Reborn Regressor', 'Heavenly Assassin', 'Iron Duke', 'The Shadow Tower Climber', 'Return of the Healer II', 'Crimson Necromancer', 'Solo Regressor', 'Reborn Duke Saga', 'The Last Demon King', 'Iron Hunter II', 'Heavenly Swordmaster Saga', 'Moonlit Blacksmith'] },
    romance: { name: 'Romance', hue: 330, sources: 5, titles: ['The Velmora Letters', 'Kaelith Garden Vows', 'A Duchess of Ashveil', 'Orrin and the Glass Bride', 'Seravine Contract', 'Spring at Lunhall', 'The Thessaly Proposal', 'Marrow Lane Café', 'Ivelle Under Snow', 'The Corvanne Heiress', 'Petal Clause', 'Lady of Dunmere', 'Saltwind Promise', 'The Quiet Fiancé of Elm', 'Rosamund Restarts', 'Tea at Wrenholt'] },
    manga: { name: 'Manga', hue: 25, sources: 4, titles: ['Kurogane Drift', 'Hoshizora Relay', 'Tsukimori Station', 'Amane Club Notes', 'Rokuya Arcade', 'Shirasagi Line', 'Fuyutsuki Bento', 'Kazeharu Dojo', 'Mizuchi Harbor', 'Hanabira Signal', 'Yoruno Repair Shop', 'Sorami Lab', 'Tenkai Courier', 'Natsuno Field Day', 'Ginrei Library', 'Akatsuki Diner'] },
    ero: { name: 'ERO', hue: 345, sources: 3, titles: ['Velvet Hours', 'Late Shift at Oriel', 'Neighbors of Room 9', 'After Class Ledger', 'Scarlet Lease', 'The Lounge on Vire', 'Midnight Tutor', 'Rooftop Rules', 'Silk Debt', 'Room Service Vire', 'Night Swim Club', 'Overtime Contract', 'Private Session', 'Afterglow Suite', 'Dorm Curfew', 'Warm Rain Motel'] },
  };
  const AUTH = 'ABCDEFGHKLMNRSTUW';
  const POOLS = {
    general: [['Solo', 'Reborn', 'Heavenly', 'Iron', 'Crimson', 'Silent', 'Moonlit', 'Shadow', 'Eternal', 'Abyssal', 'Frostborn', 'Ashen'], ['Assassin', 'Regressor', 'Duke', 'Hunter', 'Necromancer', 'Blacksmith', 'Swordmaster', 'Demon King', 'Healer', 'Tower Climber', 'Archmage', 'Ranker']],
    romance: [['Velmora', 'Kaelith', 'Ashveil', 'Seravine', 'Lunhall', 'Thessaly', 'Ivelle', 'Corvanne', 'Dunmere', 'Wrenholt', 'Elmsley', 'Marrowe'], ['Letters', 'Vows', 'Contract', 'Proposal', 'Heiress', 'Garden', 'Waltz', 'Promise', 'Bride', 'Season']],
    manga: [['Kurogane', 'Hoshizora', 'Tsukimori', 'Amane', 'Rokuya', 'Shirasagi', 'Fuyutsuki', 'Kazeharu', 'Mizuchi', 'Hanabira', 'Yoruno', 'Ginrei'], ['Drift', 'Relay', 'Station', 'Club', 'Arcade', 'Line', 'Dojo', 'Harbor', 'Signal', 'Diner']],
    ero: [['Velvet', 'Scarlet', 'Midnight', 'Silk', 'Rooftop', 'Afterglow', 'Late Shift', 'Warm Rain', 'Night Swim', 'Overtime', 'Room 9', 'Dorm'], ['Hours', 'Lease', 'Tutor', 'Rules', 'Debt', 'Suite', 'Contract', 'Club', 'Session', 'Curfew']],
  };
  const NAMES = {};
  for (const [g, [A, B]] of Object.entries(POOLS)) {
    const out = [], seen = new Set();
    for (let i = 0; out.length < 110 && i < A.length * B.length; i++) {
      const a = A[i % A.length], b = B[(i % A.length + Math.floor(i / A.length) * (A.length + 1)) % B.length];
      const t = (g === 'romance' ? `The ${a} ${b}` : g === 'manga' ? `${a} ${b}` : g === 'ero' ? `${a} ${b}` : (i % 3 === 0 ? `The ${a} ${b}` : `${a} ${b}`));
      if (!seen.has(t)) { seen.add(t); out.push(t); }
    }
    NAMES[g] = out;
  }
  const hash = (n) => ((n * 2654435761) >>> 0) % 1000 / 1000;
  function items(g, n, from = 0) {
    const G = GROUPS[g];
    return Array.from({ length: n }, (_, k) => {
      const i = from + k;
      const t = g === 'general' && i < G.titles.length ? G.titles[i] : NAMES[g][i];
      const hue = Math.round((G.hue + (hash(i + 7 * G.hue) - 0.5) * (g === 'general' ? 220 : 120) + 360) % 360);
      return { t, cov: cover(i + 3, hue), sub: `Author ${AUTH[i % AUTH.length]}.`, src: `site ${(i * 7) % G.sources + 1}`, lib: g === 'general' && (i === 23 || i === 31) };
    });
  }

  // ---------- real app markup ----------
  const coverHtml = (it) => `<span class="grid-cover-wrap"><div class="cover " data-cover="direct"><img class="cover-img is-loaded no-fade" src="${it.cov}" alt="" draggable="false"></div>${badges(it)}</span>`;
  const badges = (it) => (it.lib || it.adult ? `<span class="badges">${it.adult ? '<span class="badge mk-b18">18+</span>' : ''}${it.lib ? '<span class="badge badge-library">In library</span>' : ''}</span>` : '');
  const tile = (it) => `<button type="button" class="gs-item tap tap-scale">${coverHtml(it)}<span class="gs-name clamp-2">${it.t}</span>${it.ch ? `<span class="dc-tile-sub ellipsis">${it.ch}</span>` : ''}</button>`;
  const row = (title, list, o = {}) => `<section class="dc-row"><div class="dc-row-head"><h2 class="dc-row-title">${title}</h2>${o.more ? `<button type="button" class="dc-row-more tap tap-dim">${o.more}</button>` : ''}</div>${o.note ? `<p class="dc-row-note">${o.note}</p>` : ''}<div class="dc-hrow hscroll">${list.map(tile).join('')}</div></section>`;
  const grid = (list, cols = 3) => `<div class="novel-grid is-comfortable" style="--cols: ${cols};">${list.map((it) => `<div class="grid-item"><button type="button" class="grid-hit tap tap-scale">${coverHtml(it)}<span class="grid-text"><span class="grid-title clamp-2">${it.t}</span><span class="grid-subtitle ellipsis">${it.src}</span></span></button></div>`).join('')}</div>`;
  const chips = (list, sel = -1, cls = '') => `<div class="dc-chips ${cls}">${list.map((g, i) => `<button type="button" class="chip pressable dc-chip${i === sel ? ' is-selected' : ''}">${g}</button>`).join('')}</div>`;
  const segmented = (labels, i, cls = '') => `<div class="segmented ${cls}" role="tablist" style="--n: ${labels.length}; --i: ${i};"><div class="segmented-thumb"></div>${labels.map((l, k) => `<button type="button" role="tab" class="segmented-item${k === i ? ' is-selected' : ''}">${l}</button>`).join('')}</div>`;
  const GENRES = { general: ['Action', 'Fantasy', 'Regression', 'System', 'Murim', 'Academy', 'Thriller', 'Comedy', 'Drama'], romance: ['Romance Fantasy', 'Villainess', 'Office', 'Historical', 'Contract Marriage', 'School', 'Drama', 'Comedy'], manga: ['Shounen', 'Slice of Life', 'Sports', 'Mystery', 'Seinen', 'Comedy', 'Isekai', 'Josei'], ero: ['Romance', 'Office', 'Drama', 'Fantasy', 'Comedy', 'School'] };

  // ---------- the screen ----------
  const app = document.getElementById('app');
  const section = document.querySelector('[data-testid="screen-manga-browse"]');
  const navbar = section.querySelector('.navbar');
  const titleEl = navbar.querySelector('.navbar-title');
  const left = navbar.querySelector('.navbar-left');
  const right = navbar.querySelector('.navbar-right');
  const acc = navbar.querySelector('.navbar-accessory');
  const scroller = section.querySelector('.screen-scroll');
  const content = section.querySelector('.scroll-content');
  const heroProto = content.querySelector('.dc-hero');
  const tabbar = document.querySelector('nav.tabbar');
  const searchHtml = acc.innerHTML;

  // Tab bar per section: Library · Browse · Downloads · History · More (Updates goes).
  (function fixTabs() {
    const row = tabbar.querySelector('.sb-tabs');
    const upd = row.querySelector('[data-testid="manga-tab-updates"]');
    const browse = row.querySelector('[data-testid="manga-tab-browse"]');
    const tmp = document.createElement('div');
    tmp.innerHTML = window.MK_DL;
    const dl = tmp.firstElementChild;
    dl.classList.remove('is-active');
    upd.remove();
    browse.after(dl);
  })();

  function hero(g, kicker) {
    const h = heroProto.cloneNode(true);
    const list = items(g, 5, 5);
    h.querySelectorAll('.dc-slide').forEach((s, k) => {
      const it = list[k];
      s.querySelector('img').src = cover(k + 11, (GROUPS[g].hue + k * 40) % 360, true);
      s.querySelector('.dc-slide-title').textContent = it.t;
      s.querySelector('.dc-slide-meta').textContent = `${it.sub} · ${it.src}`;
      s.querySelector('.dc-kicker').textContent = kicker || 'Featured';
    });
    return h.outerHTML;
  }

  function home(g, o = {}) {
    const G = GROUPS[g];
    let h = '';
    if (g === 'ero') h += `<p class="mk-adult-note">${icon(I.lock, 13)}18+ sources only · Show 18+ Titles is on in Settings › Manhwa</p>`;
    h += hero(g, g === 'ero' ? '18+ · Featured' : g === 'general' ? 'Featured' : `Featured in ${G.name}`);
    if (g === 'general') {
      const cr = items('general', 3, 8).map((x, k) => ({ ...x, ch: `Chapter ${[7, 112, 38][k]}` }));
      h += row('Continue Reading', cr);
      h += row('Recommended for You', items('general', 8, 0), { note: 'Action fantasy, regression, academy and dark thrillers first.' });
    }
    h += row(g === 'general' ? 'Popular' : `Popular in ${G.name}`, items(g, 8, 2), { more: o.more || 'See All' });
    h += row('Latest Updates', items(g, 8, 9), { more: o.more || 'See All' });
    if (o.extraRow) h += o.extraRow;
    h += `<section class="dc-row"><div class="dc-row-head"><h2 class="dc-row-title">Genres</h2></div>${chips(GENRES[g])}</section>`;
    return h;
  }

  const setTitle = (t) => (titleEl.textContent = t);
  const backBtn = (label) => (left.innerHTML = `<button type="button" class="bar-btn bar-back tap tap-dim mk-back" aria-label="Back">${icon(I.back, 22)}<span class="mk-back-label">${label}</span></button>`);
  const barBtn = (u, size = 22, extra = '') => `<button type="button" class="bar-btn tap tap-dim ${extra}">${icon(u, size)}</button>`;
  const pushed = () => {
    tabbar.style.display = 'none';
    navbar.classList.remove('is-large');
    section.classList.remove('is-root');
  };
  function finish(scrollTo, collapse) {
    content.innerHTML = content.innerHTML; // no-op hook
    requestAnimationFrame(() => {
      section.style.setProperty('--accessory-h', `${acc.offsetHeight}px`);
      if (scrollTo === 'grid') {
        const t = content.querySelector('[data-mk-anchor]');
        scroller.scrollTop = t ? t.getBoundingClientRect().top + scroller.scrollTop - navbar.getBoundingClientRect().bottom : 0;
      } else if (typeof scrollTo === 'number') scroller.scrollTop = scrollTo;
      else if (scrollTo && scrollTo.row !== undefined) {
        const r = content.querySelectorAll('.dc-row')[scrollTo.row];
        const accH = acc.offsetHeight;
        scroller.scrollTop = r.getBoundingClientRect().top + scroller.scrollTop - navbar.getBoundingClientRect().bottom - (scrollTo.pad ?? 6);
      }
      navbar.classList.toggle('is-collapsed', collapse ?? scroller.scrollTop > 1);
      document.documentElement.dataset.mkReady = '1';
    });
  }
  // Hide the search field once scrolled (iOS pattern); a search button takes its place in the bar.
  const compactSearch = () => {
    acc.querySelector('.mg-browse-acc')?.remove();
    right.innerHTML = barBtn(I.search, 20);
  };

  // =====================================================================================
  // A: segmented control under the title; group home; "Browse All" row opens the grid.
  // =====================================================================================
  function optA() {
    const gi = { top: 0, mid: 0, grid: 0, ero: 3, eroOff: 0 }[state];
    const g = ['general', 'romance', 'manga', 'ero'][gi];
    if (state === 'grid') {
      pushed();
      setTitle('All General');
      backBtn('Browse');
      right.innerHTML = barBtn(I.filter, 22);
      acc.innerHTML = `<div class="mk-acc-pad">${chips(['Popular', 'Latest', 'A–Z', 'New Series'], 0, 'mk-nowrap')}</div>`;
      content.innerHTML = `<p class="mk-count">9 sources · merged and de-duplicated</p>` + grid(items('general', 60, 20));
      return finish(1180, true);
    }
    const labels = state === 'eroOff' ? ['General', 'Romance', 'Manga'] : ['General', 'Romance', 'Manga', `ERO <span class="mk-b18 is-inline is-seg">18+</span>`];
    acc.innerHTML = searchHtml + `<div class="mk-seg-wrap">${segmented(labels, gi, 'mk-seg')}</div>`;
    if (state === 'mid') compactSearch();
    const browseAll = `<section class="dc-row mk-all"><div class="dc-row-head"><h2 class="dc-row-title">Browse All ${GROUPS[g].name}</h2><button type="button" class="dc-row-more tap tap-dim">See All</button></div><p class="dc-row-note">Every series from the ${GROUPS[g].sources} ${GROUPS[g].name} sources, endless.</p>${grid(items(g, 6, 30))}<button type="button" class="mk-all-btn tap tap-dim">${icon(I.gridSm, 15)}Open the full grid${icon(I.chevRight, 14)}</button></section>`;
    content.innerHTML = home(g, { extraRow: browseAll });
    finish(state === 'mid' ? { row: 3 } : 0);
  }

  // =====================================================================================
  // B: group cards on top of Browse; each opens the group's own page with Home | Grid.
  // =====================================================================================
  function card(g, big) {
    const G = GROUPS[g];
    const c = items(g, 3, 4);
    return `<button type="button" class="mk-card tap tap-scale${big ? ' is-big' : ''}" style="--h:${G.hue}"><span class="mk-card-fan">${c.map((x, k) => `<img src="${x.cov}" alt="" style="--k:${k}">`).join('')}</span><span class="mk-card-text"><b>${G.name}${g === 'ero' ? ' <span class="mk-b18 is-inline">18+</span>' : ''}</b><small>${g === 'general' ? 'Main · ' : ''}${G.sources} sources</small></span></button>`;
  }
  function optB() {
    if (state === 'top' || state === 'eroOff') {
      acc.innerHTML = searchHtml;
      const groups = state === 'eroOff' ? ['general', 'romance', 'manga'] : ['general', 'romance', 'manga', 'ero'];
      const cr = items('general', 3, 8).map((x, k) => ({ ...x, ch: `Chapter ${[7, 112, 38][k]}` }));
      content.innerHTML =
        `<section class="dc-row"><div class="dc-row-head"><h2 class="dc-row-title">Collections</h2></div><div class="mk-cards n${groups.length}">${groups.map((g) => card(g)).join('')}</div></section>` +
        row('Continue Reading', cr) +
        row('Recommended for You', items('general', 8, 0), { note: 'From General. Action fantasy, regression, academy first.' }) +
        row('New This Week', items('general', 8, 9), { more: 'See All' });
      return finish(0);
    }
    pushed();
    const g = state === 'ero' ? 'ero' : 'romance';
    setTitle(GROUPS[g].name);
    backBtn('Browse');
    right.innerHTML = state === 'grid' ? barBtn(I.filter, 22) : barBtn(I.search, 20);
    const mode = state === 'grid' ? 1 : 0;
    acc.innerHTML = `<div class="mk-acc-pad">${segmented([`${icon(I.rows, 14)} Home`, `${icon(I.gridSm, 13)} Grid`], mode, 'mk-seg')}</div>`;
    if (state === 'grid') {
      acc.innerHTML += `<div class="mk-acc-pad mk-acc-2">${chips(['Popular', 'Latest', 'A–Z', 'New Series'], 0, 'mk-nowrap')}</div>`;
      content.innerHTML = grid(items(g, 60, 20));
      return finish(1180, true);
    }
    content.innerHTML = home(g) + `<button type="button" class="mk-all-btn tap tap-dim mk-b-end">${icon(I.gridSm, 15)}Everything in ${GROUPS[g].name} (Grid)${icon(I.chevRight, 14)}</button>`;
    finish(state === 'mid' ? { row: 1 } : 0);
  }

  // =====================================================================================
  // C: pill tabs pinned under the bar; the home rows flow straight into the endless grid.
  // =====================================================================================
  function optC() {
    const gi = { top: 0, mid: 0, grid: 0, ero: 3, eroOff: 0 }[state];
    const g = ['general', 'romance', 'manga', 'ero'][gi];
    const pills = state === 'eroOff' ? ['General', 'Romance', 'Manga'] : ['General', 'Romance', 'Manga', 'ERO 18+'];
    const pillBar = `<div class="mk-pills">${chips(pills, gi, 'mk-nowrap mk-pill-row')}</div>`;
    const inGrid = state === 'grid';
    acc.innerHTML = (state === 'top' || state === 'ero' || state === 'eroOff' ? searchHtml : '') + pillBar + (inGrid ? `<div class="mk-ctx"><span class="mk-ctx-t">Everything in ${GROUPS[g].name}</span><button type="button" class="mk-sort tap tap-dim">Popular${icon(I.chevDown, 13)}</button><button type="button" class="bar-btn tap tap-dim mk-ctx-f">${icon(I.filter, 20)}</button></div>` : '');
    right.innerHTML = state === 'top' || state === 'ero' || state === 'eroOff' ? barBtn(I.gridSm, 20, 'mk-jump') : inGrid ? barBtn(I.up, 24) + barBtn(I.search, 20) : barBtn(I.gridSm, 20, 'mk-jump') + barBtn(I.search, 20);
    const all = `<section class="mk-everything" data-mk-anchor><div class="dc-row-head"><h2 class="dc-row-title">Everything in ${GROUPS[g].name}</h2><button type="button" class="mk-sort tap tap-dim">Popular${icon(I.chevDown, 13)}</button></div><p class="dc-row-note">${GROUPS[g].sources} sources · keeps going as you scroll</p>${grid(items(g, 48, 20))}<div class="mg-more"><span class="spinner is-static" role="progressbar" style="width:22px;height:22px">${'<i></i>'.repeat(8)}</span></div></section>`;
    content.innerHTML = home(g, { more: 'See All' }) + all;
    content.querySelectorAll('.mg-more .spinner i').forEach((e, k) => (e.style.transform = `rotate(${k * 45}deg)`));
    finish(state === 'mid' ? { row: 3 } : inGrid ? 'grid' : 0);
    if (inGrid) requestAnimationFrame(() => requestAnimationFrame(() => (scroller.scrollTop += 900)));
  }

  ({ A: optA, B: optB, C: optC })[opt]();
})();
