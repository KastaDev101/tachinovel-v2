// Shared pieces for the direction mockups: icons, status bar, demo data, helpers.
(function () {
  const S = (inner, extra = '') => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" ${extra}>${inner}</svg>`;
  const st = (d, w = 2) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  const fl = (d) => `<path d="${d}" fill="currentColor"/>`;
  let mk = 0;
  const masked = (shape, cut) => { const id = 'm' + (mk++); return S(`<defs><mask id="${id}"><rect width="24" height="24" fill="#fff"/>${cut}</mask></defs><g mask="url(#${id})">${shape}</g>`); };
  const I = {
    back: () => S(st('M15 4.5 7.5 12l7.5 7.5', 2.5)),
    chevR: () => S(st('M9.5 5.5 16 12l-6.5 6.5', 2.2)),
    chevD: () => S(st('M6.5 9.5 12 15l5.5-5.5', 2.3)),
    search: () => S(`<circle cx="10.5" cy="10.5" r="6.4" fill="none" stroke="currentColor" stroke-width="2.2"/>` + st('M15.4 15.4 20.3 20.3', 2.5)),
    filter: () => S(st('M4 7h16M7 12h10M10 17h4', 2.2)),
    sort: () => S(st('M8 4v15M4.5 15.5 8 19l3.5-3.5M16 20V5M12.5 8.5 16 5l3.5 3.5', 2)),
    check: () => S(`<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/>` + st('M8 12.3l2.7 2.7L16.2 9.5', 2.2)),
    dots: () => S(`<circle cx="5.5" cy="12" r="1.9" fill="currentColor"/><circle cx="12" cy="12" r="1.9" fill="currentColor"/><circle cx="18.5" cy="12" r="1.9" fill="currentColor"/>`),
    library: () => S(fl('M3.5 4.5c0-.6.4-1 1-1h2.6c.6 0 1 .4 1 1v15c0 .6-.4 1-1 1H4.5c-.6 0-1-.4-1-1zM9.2 4.5c0-.6.4-1 1-1h2.6c.6 0 1 .4 1 1v15c0 .6-.4 1-1 1h-2.6c-.6 0-1-.4-1-1zM14.6 5.9c-.1-.5.2-1.1.7-1.2l2.5-.7c.5-.1 1.1.2 1.2.7l3.9 14.4c.1.5-.2 1.1-.7 1.2l-2.5.7c-.5.1-1.1-.2-1.2-.7z')),
    compass: () => masked(`<circle cx="12" cy="12" r="10" fill="currentColor"/>`, `<path d="M16.6 7.4 13.9 13.9 7.4 16.6 10.1 10.1z" fill="#000"/><circle cx="12" cy="12" r="1.3" fill="#fff"/>`),
    dl: () => masked(`<circle cx="12" cy="12" r="10" fill="currentColor"/>`, st('M12 6.8v9.4M7.9 12.4l4.1 4.1 4.1-4.1', 2.2).replace(/currentColor/g, '#000')),
    clock: () => masked(`<circle cx="12" cy="12" r="10" fill="currentColor"/>`, st('M12 6.5V12l3.6 2.4', 2.2).replace(/currentColor/g, '#000')),
    more: () => masked(`<circle cx="12" cy="12" r="10" fill="currentColor"/>`, `<circle cx="7.4" cy="12" r="1.6" fill="#000"/><circle cx="12" cy="12" r="1.6" fill="#000"/><circle cx="16.6" cy="12" r="1.6" fill="#000"/>`),
    grid: () => S(fl('M3 5.3C3 4 4 3 5.3 3h3.4C10 3 11 4 11 5.3v3.4C11 10 10 11 8.7 11H5.3C4 11 3 10 3 8.7zM13 5.3C13 4 14 3 15.3 3h3.4C20 3 21 4 21 5.3v3.4C21 10 20 11 18.7 11h-3.4C14 11 13 10 13 8.7zM3 15.3C3 14 4 13 5.3 13h3.4c1.3 0 2.3 1 2.3 2.3v3.4C11 20 10 21 8.7 21H5.3C4 21 3 20 3 18.7zM13 15.3c0-1.3 1-2.3 2.3-2.3h3.4c1.3 0 2.3 1 2.3 2.3v3.4c0 1.3-1 2.3-2.3 2.3h-3.4c-1.3 0-2.3-1-2.3-2.3z')),
    play: () => S(fl('M7 4.9v14.2c0 .8.9 1.3 1.6.9l11.2-7.1c.6-.4.6-1.4 0-1.8L8.6 4C7.9 3.6 7 4.1 7 4.9z')),
    plus: () => S(st('M12 5v14M5 12h14', 2.4)),
    heart: () => S(fl('M12 20.6s-7.6-4.6-9.4-9.3C1.3 8 3.3 4.6 6.8 4.6c2.1 0 3.7 1.2 5.2 3 1.5-1.8 3.1-3 5.2-3 3.5 0 5.5 3.4 4.2 6.7-1.8 4.7-9.4 9.3-9.4 9.3z')),
    bookmark: () => S(st('M7 3.8h10c.6 0 1 .4 1 1v15.4l-6-3.9-6 3.9V4.8c0-.6.4-1 1-1z', 2)),
    download: () => S(`<circle cx="12" cy="12" r="9.2" fill="none" stroke="currentColor" stroke-width="1.7"/>` + st('M12 7.6v8M8.7 12.6l3.3 3.3 3.3-3.3', 1.9)),
    dlDone: () => masked(`<circle cx="12" cy="12" r="9.6" fill="currentColor"/>`, st('M8 12.4l2.7 2.7 5.3-5.5', 2.2).replace(/currentColor/g, '#000')),
    prev: () => S(fl('M5 5.5h2.4v13H5zM19.4 6.4v11.2c0 .8-.9 1.3-1.6.8L9.4 13c-.6-.4-.6-1.4 0-1.8l8.4-5.6c.7-.5 1.6 0 1.6.8z')),
    next: () => S(fl('M19 5.5h-2.4v13H19zM4.6 6.4v11.2c0 .8.9 1.3 1.6.8l8.4-5.4c.6-.4.6-1.4 0-1.8L6.2 5.6c-.7-.5-1.6 0-1.6.8z')),
    aa: () => S(`<text x="1" y="19" font-family="InterV, sans-serif" font-size="17" font-weight="600" fill="currentColor">A</text><text x="12.5" y="19" font-family="InterV, sans-serif" font-size="12" font-weight="600" fill="currentColor">a</text>`),
    webtoon: () => S(`<rect x="6.5" y="2.8" width="11" height="18.4" rx="2.4" fill="none" stroke="currentColor" stroke-width="2"/>` + st('M12 8v8M9.5 13.5 12 16l2.5-2.5', 1.8)),
    autoscroll: () => S(st('M12 3.5v13M7 11.5l5 5 5-5M6 20.5h12', 2.1)),
    comment: () => S(st('M4 6.2c0-1.2 1-2.2 2.2-2.2h11.6c1.2 0 2.2 1 2.2 2.2v8.6c0 1.2-1 2.2-2.2 2.2H10l-4.4 3.3V17H6.2C5 17 4 16 4 14.8z', 1.9)),
    share: () => S(st('M12 3.5v11M8.2 7.2 12 3.4l3.8 3.8M7 10.5H6c-1 0-1.6.7-1.6 1.6v7c0 .9.7 1.6 1.6 1.6h12c.9 0 1.6-.7 1.6-1.6v-7c0-.9-.7-1.6-1.6-1.6h-1', 1.9)),
    tv: () => S(`<rect x="2.8" y="4.5" width="18.4" height="12.4" rx="2.4" fill="none" stroke="currentColor" stroke-width="2"/>` + st('M8.5 20h7', 2)),
    bell: () => S(st('M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.8h-15zM10 20.5a2 2 0 0 0 4 0', 1.9)),
    star: () => S(fl('M12 3.3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.7l-5.2 2.7 1-5.8L3.5 9.5l5.9-.9z')),
    lock: () => S(`<rect x="5.5" y="10.5" width="13" height="10" rx="2.2" fill="currentColor"/>` + st('M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5', 2)),
    list: () => S(`<circle cx="5" cy="6.5" r="1.4" fill="currentColor"/><circle cx="5" cy="12" r="1.4" fill="currentColor"/><circle cx="5" cy="17.5" r="1.4" fill="currentColor"/>` + st('M9 6.5h11M9 12h11M9 17.5h11', 2)),
    globe: () => S(`<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/>` + st('M3 12h18M12 3c2.6 2.6 3.6 5.6 3.6 9s-1 6.4-3.6 9c-2.6-2.6-3.6-5.6-3.6-9S9.4 5.6 12 3z', 1.6)),
    crop: () => S(st('M6.5 3v14.5H21M3 6.5h14.5V21', 2)),
    rotate: () => S(st('M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9M4.5 4.5V9H9', 2)),
    gear: () => S(`<circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="2"/>` + st('M12 2.8v2.6M12 18.6v2.6M2.8 12h2.6M18.6 12h2.6M5.5 5.5l1.9 1.9M16.6 16.6l1.9 1.9M5.5 18.5l1.9-1.9M16.6 7.4l1.9-1.9', 2)),
    flame: () => S(fl('M12.6 2.5c.4 3.1 4.9 5.5 4.9 10.3 0 3.8-2.6 6.7-5.6 6.7s-5.4-2.4-5.4-5.6c0-2.6 1.4-4.2 2.4-5.3.2 1.3.9 2.4 2 2.9-.3-3.3.4-6.4 1.7-9z')),
    calendar: () => S(`<rect x="3.5" y="5" width="17" height="15.5" rx="2.6" fill="none" stroke="currentColor" stroke-width="1.9"/>` + st('M3.5 10h17M8 3v4M16 3v4', 1.9)),
    tracking: () => S(st('M4 17l5-5 4 4 7-8', 2.1) + st('M15 8h5v5', 2.1)),
    webview: () => S(`<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/>` + st('M15.8 8.2 13.3 13.3 8.2 15.8 10.7 10.7z', 1.8)),
    sparkle: () => S(fl('M12 2.8c.6 4.7 2.6 7.6 8.2 9.2-5.6 1.6-7.6 4.5-8.2 9.2-.6-4.7-2.6-7.6-8.2-9.2 5.6-1.6 7.6-4.5 8.2-9.2z')),
    pause: () => S(fl('M7 4.5h3.4v15H7zM13.6 4.5H17v15h-3.4z')),
  };
  // Status bar + dynamic island + home indicator (iPhone 16 Pro Max frame, 440x956 pt).
  function chrome(light) {
    const c = light ? '#000' : '#fff';
    return `<div class="statusbar" style="color:${c}"><span class="sb-time">9:41</span>
      <span class="sb-right">
        <svg width="19" height="12" viewBox="0 0 19 12"><rect x="0" y="8" width="3.2" height="4" rx=".9" fill="${c}"/><rect x="5" y="5.5" width="3.2" height="6.5" rx=".9" fill="${c}"/><rect x="10" y="3" width="3.2" height="9" rx=".9" fill="${c}"/><rect x="15" y="0" width="3.2" height="12" rx=".9" fill="${c}"/></svg>
        <svg width="17" height="12" viewBox="0 0 17 12"><path d="M8.5 2.3c2.4 0 4.6.9 6.3 2.5l1.3-1.3C14.1 1.5 11.4.4 8.5.4S2.9 1.5.9 3.5l1.3 1.3c1.7-1.6 3.9-2.5 6.3-2.5zm0 3.8c1.4 0 2.7.5 3.7 1.4l1.3-1.3C12.2 5 10.4 4.2 8.5 4.2S4.8 5 3.5 6.2l1.3 1.3c1-.9 2.3-1.4 3.7-1.4zm0 3.7c.5 0 .9.2 1.2.5L8.5 11.6 7.3 10.3c.3-.3.7-.5 1.2-.5z" fill="${c}"/></svg>
        <svg width="28" height="13" viewBox="0 0 28 13"><rect x=".6" y=".6" width="23.4" height="11.8" rx="3.6" fill="none" stroke="${c}" stroke-opacity=".38" stroke-width="1.1"/><rect x="2.4" y="2.4" width="19.8" height="8.2" rx="2.1" fill="${c}"/><path d="M25.6 4.4v4.2c.8-.3 1.4-1.1 1.4-2.1s-.6-1.8-1.4-2.1z" fill="${c}" fill-opacity=".4"/></svg>
      </span></div><div class="island"></div><div class="homeind" style="background:${c}"></div>`;
  }
  const T = [
    ['The Last Blacksmith', 'Kael Moran', ['Action', 'Fantasy'], 0], ['Solo Assassin', 'Mira Sol', ['Action', 'Thriller'], 1],
    ['Iron Duke', 'Author M.', ['Drama', 'System'], 4], ['Reborn Duke II', 'Author U.', ['Regression', 'Fantasy'], 6],
    ['Silent Demon King', 'Han Ro', ['Dark Fantasy'], 9], ['Necromancer’s Return', 'Lee Ash', ['Regression', 'Action'], 2],
    ['Heavenly Sword Sect', 'Mo Yun', ['Martial Arts'], 12], ['Tower of Ash', 'Rin Vale', ['Dungeon', 'Action'], 3],
    ['The Glass Regent', 'Ivy Kade', ['Drama', 'Court'], 7], ['Frost Lantern', 'Su Wen', ['Fantasy'], 8],
    ['Moonlit Blade Academy', 'Kim Dae', ['Academy', 'Action'], 10], ['Ember Road', 'Oren Pike', ['Adventure'], 13],
    ['Abyss Academy Ranker', 'Jae Hwan', ['Academy', 'System'], 14], ['Starfall Academy', 'Ari Noor', ['Academy', 'Fantasy'], 15],
    ['Thousand Floor Tower', 'Pak Seo', ['Dungeon', 'Leveling'], 16], ['Midnight Relay', 'Tess Quill', ['Thriller'], 17],
    ['Hollow Crown', 'Lune Ardent', ['Dark Fantasy', 'Court'], 18], ['Iron Lantern', 'Yuki Hara', ['Mystery'], 19],
    ['Ninth Life Hunter', 'Dex Arlo', ['Action', 'Leveling'], 20], ['The Quiet Vanguard', 'Seo Jin', ['War', 'Drama'], 21],
    ['Saint of the Ash Gate', 'Nia Corr', ['Fantasy'], 22], ['Last Light Guild', 'Bo Ren', ['Guild', 'Action'], 23],
    ['Crimson Archive', 'Ula Penn', ['Mystery', 'Fantasy'], 24], ['Twelfth Heir', 'Cai Lun', ['Regression', 'Court'], 25],
  ].map(([t, a, g, seed], i) => ({ t, a, g, seed: seed * 3 + 1, i }));
  const cv = (seed, cls = '', w = 200, h = 300) => `<div class="cv ${cls}">${window.ART.cover(seed, w, h)}</div>`;
  window.MK = { I, chrome, T, cv };
})();
