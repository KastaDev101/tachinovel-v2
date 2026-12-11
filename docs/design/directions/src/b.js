// Direction B: Cover-forward cinematic.
(function () {
  const { I, T, cv } = window.MK;
  const A = window.ART;
  const sp = (h) => `<div style="height:${h}px"></div>`;
  const tabbar = (on, sec = 'grid') => {
    const tabs = [['library', 'Library'], ['compass', 'Browse'], ['dl', 'Downloads'], ['clock', 'History'], ['more', 'More']];
    return `<div class="tabwrap"><div class="tsec glass">${I[sec]()}</div><div class="tabs glass">${tabs
      .map(([ic, l]) => `<div class="tab ${l === on ? 'on' : ''}">${I[ic]()}<b>${l}</b></div>`).join('')}</div></div>`;
  };
  const poster = (x, extra = '', t = true) => `<div class="poster"><div class="cv">${A.cover(x.seed)}${extra}</div>${t ? `<div class="t ellipsis">${x.t}</div>` : ''}</div>`;

  function library(light) {
    const x = T[0];
    const nb = ['', '', '12 new', '', '1 new', '', '', '5 new', '', '2 new', '', ''];
    const grid = T.slice(1, 10).map((y, i) => poster(y, nb[i + 1] ? `<span class="nb">${nb[i + 1]}</span>` : '')).join('');
    return `<div class="amb">${cv(x.seed)}</div><div class="scroll">${sp(110)}
      <div class="ltitle">Library</div>${sp(16)}
      <div class="upnext">${cv(x.seed)}<div class="tx"><div class="eyebrow">Up next</div><h2>${x.t}</h2><div class="m">Chapter 46 · 3 new since you read</div>
        <div class="bar"><i style="width:38%"></i></div><div class="wbtn">${I.play()}Resume</div></div></div>${sp(22)}
      <div class="pills"><div class="pill on">Reading <span class="n">12</span></div><div class="pill">Plan to Read <span class="n">8</span></div><div class="pill">Completed <span class="n">27</span></div></div>${sp(18)}
      <div class="grid">${grid}</div></div><div class="edge-bot"></div>
      <div class="navrow"><div></div><div style="display:flex;gap:10px"><div class="gbtn glass">${I.search()}</div><div class="gbtn glass">${I.filter()}</div></div></div>
      ${tabbar('Library')}`;
  }

  function browse() {
    const top = T.slice(4, 8).map((x, i) => `<div class="rank"><b>${i + 1}</b>${poster(x, '', false)}</div>`).join('');
    return `<div class="bleed" style="height:640px">${A.cover(T[3].seed, 440, 640, { tag: 'hb', motif: 'figure', pal: 0, fs: 0.62 }).replace('<svg', '<svg class="cvs" style="position:absolute;inset:0;width:100%;height:100%"')}</div>
      <div class="scroll">
      <div class="htext" style="top:388px"><div class="eyebrow" style="color:rgba(255,255,255,.8)">${I.flame()}#1 in General today</div><h1>Reborn<br>Duke II</h1>
        <div class="m">Regression · Fantasy · Ongoing · Site 3</div>
        <div class="btns"><div class="wbtn">${I.play()}Read Chapter 1</div><div class="gbtn glass">${I.plus()}</div><div class="gbtn glass">${I.dots()}</div></div>
        <div class="pdots"><i class="on"></i><i></i><i></i><i></i><i></i></div></div>
      <div style="position:absolute;left:0;right:0;top:642px"><div class="sh"><h3>Top 10 in General</h3><span>See All</span></div>${sp(10)}<div class="row" style="gap:6px">${top}</div></div></div>
      <div class="edge-bot"></div>
      <div class="navrow"><div class="seg glass"><span class="on">General</span><span>Romance</span><span>Manga</span><span>ERO<sup>18+</sup></span></div><div class="gbtn glass">${I.search()}</div></div>
      ${tabbar('Browse')}`;
  }

  function series() {
    const x = T[2];
    const rows = [[147, 'Yesterday · Site 3', 1], [146, '5 days ago · Site 3', 1], [145, 'Dec 2 · Site 3', 0]]
      .map(([n, b, nw], i) => `<div class="crow"><div class="cv th">${A.cover(x.seed + 40 + i, 160, 100, { motif: 'figure' })}</div><div class="tx"><div class="a">Chapter ${n}${nw ? '<span class="newb">NEW</span>' : ''}</div><div class="b">${b}</div></div>${I.download()}</div>`).join('');
    return `<div class="amb" style="height:760px;opacity:.85">${cv(x.seed)}</div>
      <div class="cv scover">${A.cover(x.seed)}</div>
      <div class="stext"><h1>${x.t}</h1><div class="m">${x.a} · Ongoing · 147 chapters · Site 3</div>
        <div class="btns"><div class="wbtn">${I.play()}Continue · Ch. 7</div><div class="gbtn glass">${I.heart()}</div><div class="gbtn glass">${I.download()}</div></div>
        <div class="sdesc clamp2">A disgraced duke wakes in his own past with the ledger of every betrayal still in his head. This time he raises the iron guard early…</div></div>
      <div class="sheet"><div class="sh"><h3>147 Chapters</h3><span style="display:flex;gap:18px;color:var(--label)"><span style="font-size:20px">${I.sort()}</span></span></div>${sp(6)}${rows}</div>
      <div class="navrow"><div class="gbtn glass">${I.back()}</div><div style="display:flex;gap:10px"><div class="gbtn glass">${I.share()}</div><div class="gbtn glass">${I.dots()}</div></div></div>`;
  }

  function reader() {
    const panels = [[51, 380, []], [52, 300, ['You came back.']], [53, 420, ['Then let’s begin.']]];
    const film = [60, 61, 62, 63, 64, 65].map((s, i) => `<div class="cv ${i === 2 ? 'on' : ''}">${A.cover(s, 120, 160, { motif: 'figure', noGrain: true })}</div>`).join('');
    return `<div class="strip">${panels.map(([s, h, l]) => `<div class="p" style="height:${h}px">${A.panel(s, 440, h, l)}</div>`).join('')}</div>
      <div class="rdimt"></div><div class="rdimb"></div>
      <div class="navrow"><div class="gbtn glass">${I.back()}</div><div class="rtitle"><b>Iron Duke</b><span>Site 3</span></div><div class="gbtn glass">${I.dots()}</div></div>
      <div class="rbot"><div class="rmeta"><b>Chapter 7 · The Iron Oath</b><span>13 / 38</span></div>
        <div class="film glass">${film}</div>
        <div class="rtools"><div class="gbtn glass">${I.prev()}</div><div class="gbtn on">${I.webtoon()}</div><div class="gbtn glass">${I.autoscroll()}</div><div class="gbtn glass">${I.comment()}</div><div class="gbtn glass">${I.aa()}</div><div class="gbtn glass">${I.next()}</div></div></div>`;
  }

  function anime() {
    const cw = [[30, 'Starfall Academy', 'E5 · 12 min left', 62], [31, 'Ember Road', 'Movie · 48 min left', 30]];
    const wide = cw.map(([s, t, c, p]) => `<div class="wide"><div class="cv">${A.cover(s, 320, 180)}</div><div class="ov"><b>${t}</b><span>${c}</span><div class="bar"><i style="width:${p}%"></i></div></div></div>`).join('');
    return `<div class="bleed" style="height:620px">${A.cover(44, 440, 620, { tag: 'ha', pal: 3, motif: 'figure', fs: 0.6 }).replace('<svg', '<svg style="position:absolute;inset:0;width:100%;height:100%"')}</div>
      <div class="scroll">
      <div class="htext" style="top:356px"><div class="eyebrow" style="color:rgba(255,255,255,.8)">New season · Episode 7 out now</div><h1 style="font-size:40px;line-height:40px;text-transform:uppercase;letter-spacing:-0.02em">Thousand<br>Floor Tower</h1>
        <div class="m">TV · 2026 · Action, Dungeon · 12 eps · Site 2</div>
        <div class="btns"><div class="wbtn">${I.play()}Play E1</div><div class="gbtn glass">${I.plus()}</div></div>
        <div class="pdots"><i class="on"></i><i></i><i></i><i></i></div></div>
      <div style="position:absolute;left:0;right:0;top:628px"><div class="sh"><h3>Continue Watching</h3><span>See All</span></div>${sp(12)}<div class="row">${wide}</div></div></div>
      <div class="edge-bot"></div>
      <div class="navrow"><div></div><div style="display:flex;gap:10px"><div class="gbtn glass">${I.calendar()}</div><div class="gbtn glass">${I.search()}</div></div></div>
      ${tabbar('Browse', 'tv')}`;
  }

  window.DIR_B = { library, browse, series, reader, anime, lightChrome: [] };
})();
