// Direction A: Refined Native.
(function () {
  const { I, T, cv } = window.MK;
  const sp = (h) => `<div style="height:${h}px"></div>`;
  const tabbar = (on, sec = 'grid') => {
    const tabs = [['library', 'Library'], ['compass', 'Browse'], ['dl', 'Downloads'], ['clock', 'History'], ['more', 'More']];
    return `<div class="tabwrap"><div class="tsec glass">${I[sec]()}</div><div class="tabs glass">${tabs
      .map(([ic, l]) => `<div class="tab ${l === on ? 'on' : ''}">${I[ic]()}<b>${l}</b></div>`).join('')}</div></div>`;
  };
  const tile = (x, cap, badge, prog) => `<div class="tile"><div class="cv">${window.ART.cover(x.seed)}${badge ? `<span class="badge">${badge}</span>` : ''}${prog ? `<span class="prog"><i style="width:${prog}%"></i></span>` : ''}</div><div class="t clamp2">${x.t}</div><div class="c ellipsis">${cap}</div></div>`;

  function library(light) {
    const caps = ['Ch. 46 of 120', 'Ch. 12 of 88', 'Ch. 7 of 147', 'Up to date', 'Ch. 201 of 230', 'Ch. 3 of 41', 'Ch. 64 of 64', 'Ch. 9 of 112', 'Ch. 30 of 51', 'Ch. 18 of 77', 'Ch. 2 of 19', 'Ch. 140 of 160'];
    const badges = [3, 0, 12, 0, 1, 0, 0, 5, 0, 2, 0, 0];
    const prog = [38, 14, 5, 100, 87, 7, 100, 8, 59, 23, 10, 88];
    const items = T.slice(0, 12).map((x, i) => tile(x, caps[i], badges[i], prog[i])).join('');
    return `<div class="scroll">${sp(110)}
      <div class="ltitle">Library</div><div class="sub">Manhwa · 47 series · 23 new chapters</div>${sp(14)}
      <div class="pills"><div class="pill on">Reading <span class="n">12</span></div><div class="pill">Plan to Read <span class="n">8</span></div><div class="pill">Completed <span class="n">27</span></div></div>${sp(20)}
      <div class="grid">${items}</div></div>
      <div class="edge-top"></div><div class="edge-bot"></div>
      <div class="navrow"><div></div><div class="gcap glass"><span>${I.check()}</span><span>${I.search()}</span><span>${I.filter()}</span></div></div>
      ${tabbar('Library')}`;
  }

  function browse() {
    const pop = T.slice(4, 10).map((x, i) => tile(x, ['Site 3', 'Site 12', 'Site 3', 'Site 7', 'Site 12', 'Site 3'][i])).join('');
    const lat = T.slice(12, 18).map((x, i) => tile(x, ['Ch. 88 · 2h ago', 'Ch. 41 · 5h ago', 'Ch. 130 · 6h ago', 'Ch. 9 · 1d ago', 'Ch. 77 · 1d', 'Ch. 12 · 2d'][i])).join('');
    return `<div class="scroll">${sp(110)}
      <div class="ltitle">Browse</div>${sp(12)}
      <div class="search">${I.search()}<span>Search manhwa</span></div>${sp(14)}
      <div class="pills"><div class="pill on">General</div><div class="pill">Romance</div><div class="pill">Manga</div><div class="pill">ERO <span class="age">18+</span></div></div>${sp(20)}
      <div class="hero"><div class="cv">${window.ART.cover(T[3].seed, 400, 248, { tag: 'h', motif: 'figure', pal: 0 })}</div><div class="in">
        <div class="eyebrow">Featured in General</div><h2>Reborn Duke II</h2><div class="m">Regression · Fantasy · Ongoing · Site 3</div>
        <div class="hbtns"><div class="wbtn">${I.play()}Read Chapter 1</div><div class="gbtn">${I.plus()}</div></div></div></div>
      <div class="dotsrow"><i class="on"></i><i></i><i></i><i></i><i></i></div>${sp(22)}
      <div class="sh">Popular ${I.chevR()}</div>${sp(10)}<div class="row">${pop}</div>${sp(26)}
      <div class="sh">Latest Updates ${I.chevR()}</div>${sp(10)}<div class="row">${lat}</div></div>
      <div class="edge-top"></div><div class="edge-bot"></div>
      <div class="navrow"><div></div><div class="gbtn glass">${I.list()}</div></div>
      ${tabbar('Browse')}`;
  }

  function series() {
    const x = T[2];
    const rows = [
      ['Chapter 147', 'Yesterday · Site 3', 'new'], ['Chapter 146', '5 days ago · Site 3', 'new'], ['Chapter 145', 'Dec 2 · Site 3', ''],
      ['Chapter 144', 'Nov 28 · Site 3', ''], ['Chapter 143', 'Nov 24 · Site 3', ''], ['Chapter 142', 'Nov 20 · Site 3', ''],
    ].map(([a, b, n]) => `<div class="crow"><div class="tx"><div class="a">${a}${n ? '<span class="new"></span>' : ''}</div><div class="b">${b}</div></div>${I.download()}</div>`).join('');
    return `<div class="amb">${cv(x.seed, '', 200, 300)}</div><div class="ambfade"></div>
      <div class="scroll">${sp(118)}
      <div class="shead">${cv(x.seed)}<div style="flex:1;min-width:0;padding-bottom:4px">
        <h1>${x.t}</h1><div class="meta">${x.a} · Studio E</div>
        <div class="stat"><span class="dot"></span>Ongoing · Site 3</div><div class="stat">147 chapters · Updated yesterday</div></div></div>${sp(22)}
      <div class="primary">${I.play()}Continue <small>Chapter 7 · 40%</small></div>${sp(10)}
      <div class="acts"><div class="act">${I.heart()}In Library</div><div class="act">${I.download()}Download</div><div class="act">${I.tracking()}Track</div></div>${sp(18)}
      <div class="desc clamp3" style="display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden">A disgraced duke wakes in his own past with the ledger of every betrayal still in his head. This time he raises the iron guard early, buys the northern mines, and keeps the crown prince close… <b>more</b></div>${sp(14)}
      <div class="chips"><div class="chip">Drama</div><div class="chip">System</div><div class="chip">Regression</div><div class="chip">Politics</div></div>${sp(28)}
      <div class="lhead"><h3>147 Chapters</h3>${I.download()}${I.sort()}</div>${sp(6)}
      ${rows}</div>
      <div class="edge-bot" style="height:60px"></div>
      <div class="navrow"><div class="gbtn glass">${I.back()}</div><div style="display:flex;gap:10px"><div class="gbtn glass">${I.share()}</div><div class="gbtn glass">${I.dots()}</div></div></div>`;
  }

  function reader() {
    const panels = [[51, 380, []], [52, 300, ['You came back.']], [53, 420, ['Then let’s begin.']]];
    return `<div class="strip">${panels.map(([s, h, l]) => `<div class="p" style="height:${h}px">${window.ART.panel(s, 440, h, l)}</div>`).join('')}</div>
      <div class="rtop"><div class="gbtn glass" style="color:#fff">${I.back()}</div><div class="rtitle glass"><b>Iron Duke</b><span>Chapter 7 · The Iron Oath</span></div><div class="gbtn glass" style="color:#fff">${I.dots()}</div></div>
      <div class="rbot"><div class="rslider glass"><div class="gbtn">${I.prev()}</div><span class="pg">13</span><div class="track"><i></i><u></u></div><span class="pg">38</span><div class="gbtn">${I.next()}</div></div>
      <div class="rtools glass"><span class="on">${I.webtoon()}</span><span>${I.autoscroll()}</span><span>${I.bookmark()}</span><span>${I.comment()}</span><span>${I.aa()}</span></div></div>`;
  }

  function anime() {
    const cw = [[30, 'Starfall Academy', 'E5 · 12 min left', 62], [31, 'Ember Road', 'Movie · 48 min left', 30], [32, 'Hollow Crown', 'E2 · 3 min left', 92]];
    const wide = cw.map(([s, t, c, p]) => `<div class="wide"><div class="cv">${window.ART.cover(s, 320, 180)}<span class="playc">${I.play()}</span><span class="eprog"><i style="width:${p}%"></i></span></div><div class="t ellipsis">${t}</div><div class="c">${c}</div></div>`).join('');
    const tr = T.slice(14, 20).map((x, i) => tile({ ...x, seed: x.seed + 5 }, ['TV · 12 eps', 'TV · 24 eps', 'Movie', 'TV · 12 eps', 'ONA · 8 eps', 'TV · 13 eps'][i])).join('');
    return `<div class="scroll">${sp(110)}
      <div class="ltitle">Browse</div>${sp(12)}
      <div class="search">${I.search()}<span>Shows, movies and specials</span></div>${sp(18)}
      <div class="hero" style="height:236px"><div class="cv">${window.ART.cover(44, 400, 236, { tag: 'h', pal: 3 })}</div><div class="in">
        <div class="eyebrow">New Season</div><h2>Thousand Floor Tower</h2><div class="m">TV · 2026 · Action, Dungeon · 7 of 12 eps</div>
        <div class="hbtns"><div class="wbtn">${I.play()}Watch E1</div><div class="gbtn">${I.plus()}</div></div></div></div>
      <div class="dotsrow"><i class="on"></i><i></i><i></i><i></i></div>${sp(22)}
      <div class="sh">Continue Watching ${I.chevR()}</div>${sp(10)}<div class="row">${wide}</div>${sp(24)}
      <div class="sh">Trending Now ${I.chevR()}</div>${sp(10)}<div class="row">${tr}</div></div>
      <div class="edge-top"></div><div class="edge-bot"></div>
      <div class="navrow"><div></div><div class="gbtn glass">${I.calendar()}</div></div>
      ${tabbar('Browse', 'tv')}`;
  }

  window.DIR_A = { library, browse, series, reader, anime, lightChrome: [] };
})();
