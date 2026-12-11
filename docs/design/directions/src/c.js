// Direction C: Dense power-reader.
(function () {
  const { I, T, cv } = window.MK;
  const A = window.ART;
  const tabbar = (on) => `<div class="tabbar">${[['library', 'Library'], ['compass', 'Browse'], ['dl', 'Downloads'], ['clock', 'History'], ['more', 'More']]
    .map(([ic, l]) => `<div class="tab ${l === on ? 'on' : ''}">${I[ic]()}<b>${l}</b></div>`).join('')}</div>`;
  const appbar = (title, sec, icons, extra = '') => `<div class="appbar"><div class="abrow"><div class="secbtn">${I[sec]()}</div><div class="abtitle">${title}</div><div class="abicons">${icons.map((i) => `<span>${I[i]()}</span>`).join('')}</div></div>${extra}</div>`;

  function library() {
    const un = [3, 0, 12, 0, 1, 0, 0, 5, 0, 2, 0, 0, 7, 0, 0, 1, 0, 4, 0, 0];
    const dl = [0, 2, 0, 0, 0, 8, 0, 0, 3, 0, 0, 0, 0, 0, 12, 0, 0, 0, 0, 1];
    const items = T.slice(0, 20).map((x, i) => `<div class="ct"><div class="cv">${A.cover(x.seed)}</div>${un[i] || dl[i] ? `<span class="bdg">${un[i] ? `<b>${un[i]}</b>` : ''}${dl[i] ? `<u>${dl[i]}</u>` : ''}</span>` : ''}${i % 3 === 0 ? `<span class="cont">${I.play()}</span>` : ''}<div class="tt clamp2">${x.t}</div></div>`).join('');
    return appbar('Library <small>Manhwa</small>', 'library', ['check', 'search', 'filter'],
      `<div class="tabsrow"><span class="on">Reading <i>12</i></span><span>Plan to Read <i>8</i></span><span>Completed <i>27</i></span><span>Dropped <i>4</i></span></div>`) +
      `<div class="body" style="top:143px"><div class="g4">${items}</div></div>${tabbar('Library')}`;
  }

  function browse() {
    const nm = [4, 5, 6, 7, 8, 9, 10, 11, 12];
    const items = nm.map((k, i) => { const x = T[k]; const lib = i === 1 || i === 5; return `<div class="bt ${lib ? 'inlib' : ''}"><div class="cvw"><div class="cv">${A.cover(x.seed)}</div>${lib ? '<span class="lib">IN LIBRARY</span>' : ''}<span class="src">S${[3, 12, 3, 7, 12, 3, 9, 3, 7][i]}</span></div><div class="t clamp2">${x.t}</div><div class="c">${['Ch. 230', 'Ch. 41', 'Ch. 88', 'Ch. 120', 'Ch. 64', 'Ch. 19', 'Ch. 112', 'Ch. 51', 'Ch. 77'][i]} · ${x.g[0]}</div></div>`; }).join('');
    return appbar('Browse <small>Manhwa</small>', 'library', ['globe', 'dots']) +
      `<div class="body" style="top:103px"><div class="srch">${I.search()}Search 12 sources</div>
      <div class="chips"><div class="chip on">General</div><div class="chip">Romance</div><div class="chip">Manga</div><div class="chip">ERO<sup>18+</sup></div></div>
      <div class="seg"><span class="on">Popular</span><span>Latest</span><span>${'Filters'} <i>2</i></span></div>
      <div class="lh">12 sources · 1,240 series<span>Sources ›</span></div>
      <div class="g3">${items}</div></div>${tabbar('Browse')}`;
  }

  function series() {
    const x = T[2];
    const rows = [
      [147, 'The Duke’s Gambit', 'Dec 10 · Site 3', '', 0, 0], [146, 'Ashes Under Snow', 'Dec 5 · Site 3', '', 0, 0], [145, 'Ledger of Names', 'Dec 2 · Site 3', '', 0, 1],
      [144, 'Northern Mines', 'Nov 28 · Site 3', 'Page 13 / 38', 0, 1], [143, 'A Quiet Coup', 'Nov 24 · Site 3', '', 1, 1], [142, 'The Iron Oath', 'Nov 20 · Site 3', '', 1, 1],
      [141, 'Blood and Ink', 'Nov 16 · Site 3', '', 1, 0], [140, 'Second Winter', 'Nov 12 · Site 3', '', 1, 0],
    ].map(([n, t, b, pr, rd, dl]) => `<div class="cr ${rd ? 'read' : ''}"><div class="tx"><div class="a">${n === 145 ? I.bookmark() : ''}Ch. ${n} · ${t}</div><div class="b">${b}${pr ? ` · <span class="pr">${pr}</span>` : ''}</div></div>${dl ? I.dlDone() : I.download()}</div>`).join('');
    return `<div class="appbar"><div class="abrow"><span style="font-size:22px;color:var(--tint)">${I.back()}</span><div class="abtitle" style="font-size:17px">${x.t}</div><div class="abicons"><span>${I.download()}</span><span>${I.filter()}</span><span>${I.dots()}</span></div></div></div>
      <div class="body" style="top:103px">
      <div class="sh2">${cv(x.seed)}<div style="flex:1;min-width:0"><h1>${x.t}</h1><div class="au">${x.a} · Studio E</div>
        <dl class="kv"><dt>Status</dt><dd style="color:#4fd17c">Ongoing</dd><dt>Source</dt><dd>Site 3 · EN</dd><dt>Chapters</dt><dd>147 · 143 read · 9 downloaded</dd><dt>Updated</dt><dd>Yesterday · next ~Dec 17</dd></dl></div></div>
      <div class="acts4"><div class="on">${I.heart()}In library</div><div>${I.tracking()}Tracking</div><div>${I.bell()}Notify</div><div>${I.globe()}WebView</div></div>
      <div class="dsc clamp2">A disgraced duke wakes in his own past with the ledger of every betrayal still in his head. This time he raises the iron guard early…</div>
      <div class="tags"><div class="tag">Drama</div><div class="tag">System</div><div class="tag">Regression</div><div class="tag">Politics</div></div>
      <div class="chh">147 chapters <span>${I.sort()}${I.filter()}</span></div>${rows}</div>
      <div class="fab">${I.play()}Resume Ch. 144</div>`;
  }

  function reader() {
    const panels = [[51, 380, []], [52, 300, ['You came back.']], [53, 420, ['Then let’s begin.']]];
    return `<div class="strip">${panels.map(([s, h, l]) => `<div class="p" style="height:${h}px">${A.panel(s, 440, h, l)}</div>`).join('')}</div>
      <div class="rbar top"><div class="abrow" style="height:52px"><span style="font-size:22px">${I.back()}</span><div class="rt"><b>Iron Duke</b><span>Ch. 7 · The Iron Oath · Site 3</span></div><div class="abicons"><span style="color:var(--tint)">${I.bookmark()}</span><span style="color:#ececf1">${I.globe()}</span><span style="color:#ececf1">${I.dots()}</span></div></div></div>
      <div class="rbar bot"><div class="sl"><div class="cb">${I.prev()}</div><span class="n">13</span><div class="trk"><i></i><u></u></div><span class="n">38</span><div class="cb">${I.next()}</div></div>
        <div class="rtl"><div class="on">${I.webtoon()}Webtoon</div><div>${I.crop()}Crop</div><div>${I.autoscroll()}Auto</div><div>${I.comment()}Comments</div><div>${I.gear()}Settings</div></div></div>`;
  }

  function anime() {
    const days = [['Mon', 8], ['Tue', 9], ['Wed', 10], ['Thu', 11], ['Fri', 12], ['Sat', 13], ['Sun', 14]];
    const ep = [
      [70, 'Thousand Floor Tower', 'E8 · 21:30 · Site 2', 'out'], [71, 'Starfall Academy', 'E6 · 22:00 · Site 2', 'out'], [72, 'Hollow Crown', 'E3 · 23:15 · Site 5', 'soon'],
      [73, 'Midnight Relay', 'E11 · 23:45 · Site 2', 'soon'], [74, 'Ninth Life Hunter', 'E2 · 00:30 · Site 5', 'soon'], [75, 'Crimson Archive', 'E5 · 01:00 · Site 2', 'soon'],
    ].map(([s, t, b, st]) => `<div class="er">${A.cover(s, 160, 90).replace('<svg', '<div class="cv"><svg').replace(/<\/svg>$/, '</svg></div>')}<div class="tx"><div class="a ellipsis">${t}</div><div class="b">${b}</div><span class="st ${st}">${st === 'out' ? 'OUT NOW' : 'UPCOMING'}</span></div><span style="font-size:22px;color:var(--label3)">${I.download()}</span></div>`).join('');
    const cw = [[30, 'Starfall Academy', 'E5 · 12m left', 62], [31, 'Ember Road', '48m left', 30], [32, 'Hollow Crown', 'E2 · 3m left', 92]]
      .map(([s, t, c, p]) => `<div class="cw"><div class="cvw"><div class="cv">${A.cover(s, 160, 90)}</div><i style="width:${p}%"></i></div><div class="t ellipsis">${t}</div><div class="c">${c}</div></div>`).join('');
    return appbar('Browse <small>Anime</small>', 'tv', ['search', 'filter']) +
      `<div class="body" style="top:103px"><div class="lh" style="padding-top:12px">Continue watching<span>All ›</span></div><div class="cwr">${cw}</div>
      <div class="lh" style="padding-top:16px">Airing schedule<span>Week ›</span></div>
      <div class="days">${days.map(([d, n], i) => `<div class="day ${i === 3 ? 'on' : ''}"><b>${d}</b><span>${n}</span></div>`).join('')}</div>
      ${ep}</div>${tabbar('Browse')}`;
  }

  window.DIR_C = { library, browse, series, reader, anime, lightChrome: [] };
})();
