// ERO Home redesign, one take per direction (top of the screen + scrolled). Abstract placeholder art only:
// no real content, no real sites; sources are "Site N", people are "Creator NN".
(function () {
  const { I } = window.MK;
  const A = window.ART;
  const S = (inner) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
  const st = (d, w = 2) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  const fl = (d) => `<path d="${d}" fill="currentColor"/>`;
  const X = {
    home: () => S(fl('M10.6 3.5a2.2 2.2 0 0 1 2.8 0l6.9 5.7c.5.4.7 1 .7 1.6v8.4c0 1.1-.9 2-2 2h-3.6c-.6 0-1-.4-1-1v-4.4h-4.8v4.4c0 .6-.4 1-1 1H5c-1.1 0-2-.9-2-2v-8.4c0-.6.3-1.2.7-1.6z')),
    stack: () => S(st('M7 7.5h11.5v11.5H7z', 2) + st('M4.5 15.5V5h10.5', 2)),
    shuffle: () => S(st('M3.5 7h3.2c2 0 3.2 1 4.3 2.8l2 3.4c1.1 1.8 2.3 2.8 4.3 2.8h3.2M17.6 13.1l2.9 2.9-2.9 2.9M3.5 17h3.2c1.3 0 2.2-.4 3-1.2M14.2 8.2c.8-.8 1.7-1.2 3-1.2h3.3M17.6 4.1 20.5 7l-2.9 2.9', 2)),
    person: () => S(fl('M12 12.2a4.4 4.4 0 1 0 0-8.8 4.4 4.4 0 0 0 0 8.8zM4 20.2c0-3.7 3.6-6 8-6s8 2.3 8 6c0 .5-.4.8-.8.8H4.8c-.4 0-.8-.3-.8-.8z')),
    bmF: () => S(fl('M7 3.8h10c.6 0 1 .4 1 1v15.4l-6-3.9-6 3.9V4.8c0-.6.4-1 1-1z')),
    bm: () => S(st('M7 3.8h10c.6 0 1 .4 1 1v15.4l-6-3.9-6 3.9V4.8c0-.6.4-1 1-1z', 2)),
  };
  const sp = (h) => `<div style="height:${h}px"></div>`;
  const art = (seed, w, h, pal) => `<div class="e-art">${A.abstract(seed, w, h, pal === undefined ? {} : { pal })}</div>`;
  /** A post tile. kind 'v' = video (duration), 'p' = photo set (count). */
  const tile = (kind, seed, o = {}) => `<div class="e-t ${o.cls || ''}" style="${o.style || ''}">${art(seed, o.w || 120, o.h || 160, o.pal)}`
    + (o.src ? `<span class="e-src">${o.src}</span>` : '')
    + (o.saved !== undefined ? `<span class="e-sv ${o.saved ? 'on' : ''}">${o.saved ? X.bmF() : X.bm()}</span>` : '')
    + (o.prog ? `<span class="e-prog"><i style="width:${o.prog}%"></i></span>` : '')
    + (o.noBadge ? '' : kind === 'v' ? `<span class="e-dur">${o.dur || '12:48'}</span>` : `<span class="e-cnt">${X.stack()}${o.cnt || 24}</span>`)
    + `</div>`;
  const av = (seed, letter) => `<div class="e-av">${art(seed, 80, 80)}<b>${letter}</b></div>`;
  const people = [[201, 'A', 'Creator 01', '3 new', 1], [202, 'B', 'Creator 02', '12 new', 1], [203, 'C', 'Creator 03', 'Up to date', 0], [204, 'D', 'Creator 04', '1 new', 1], [205, 'E', 'Creator 05', 'Up to date', 0], [206, 'F', 'Creator 06', '', 0]];
  const genres = [[301, 'Cosplay', '2.4k'], [302, 'Studio', '1.1k'], [303, 'Outdoor', '860'], [304, 'Fitness', '540'], [305, 'Vintage', '310'], [306, 'Solo', '2.9k']];
  const sources = [[401, 'Site 1', 32], [402, 'Site 2', 18], [403, 'Site 3', 0], [404, 'Site 4', 36]];
  // the mixed grid: video / photo set alternating like a real feed
  const feed = [['v', '8:12', 1], ['p', 36, 0], ['v', '0:48', 0], ['v', '21:05', 0], ['p', 12, 1], ['v', '3:30', 0], ['p', 60, 0], ['v', '14:22', 0], ['v', '1:02', 0]];
  const fTile = (i, o = {}) => { const [k, v, s] = feed[i % feed.length]; return tile(k, 501 + i, { dur: k === 'v' ? v : '', cnt: k === 'p' ? v : 0, saved: s ? true : undefined, ...o }); };
  const eroTabs = [['home', 'Home'], ['bmF', 'Saved'], ['dl', 'Downloads'], ['clock', 'Recent'], ['play', 'Watch']];
  const icon = (k) => (X[k] || I[k])();
  const glassTabs = (on) => `<div class="tabwrap"><div class="tsec glass">${I.grid()}</div><div class="tabs glass">${eroTabs
    .map(([ic, l]) => `<div class="tab ${l === on ? 'on' : ''}">${icon(ic)}<b>${l}</b></div>`).join('')}</div></div>`;

  // ---------------- A: Refined Native ----------------
  function aTop() {
    const cw = [[110, 'Clip 0412 · Site 1', '6 min left', 64], [111, 'Set 7781 · Site 4', '21 min left', 22], [112, 'Clip 0098', '1 min left', 92]]
      .map(([s, t, c, p]) => `<div class="e-cw">${tile('v', s, { w: 220, h: 124, prog: p, noBadge: true })}<div class="t ellipsis">${t}</div><div class="c">${c}</div></div>`).join('');
    const ppl = people.slice(0, 5).map(([s, l, n, sub, nw]) => `<div class="e-p ${nw ? 'new' : ''}">${av(s, l)}<div class="n ellipsis">${n}</div><div class="s">${sub}</div></div>`).join('');
    return `<div class="scroll">${sp(110)}
      <div class="ltitle">ERO</div><div class="sub">4 sources · 86 new today</div>${sp(14)}
      <div class="pills"><div class="pill on">All</div><div class="pill">Videos</div><div class="pill">Photos</div><div class="pill">Cosplay</div></div>${sp(18)}
      <div class="e-hero">${art(120, 408, 236, 5)}
        <div class="e-deck">${tile('v', 121, { w: 96, h: 170, noBadge: true })}${tile('v', 122, { w: 96, h: 170, dur: '0:42' })}</div>
        <div class="tx"><div class="ey">Watch</div><h2>Every video,<br>one swipe</h2><div class="m">1,240 videos · newest first</div>
          <div class="bt"><div class="e-wb">${I.play()}Play</div><div class="e-gc">${X.shuffle()}</div></div></div></div>${sp(26)}
      <div class="sh">Continue Watching${I.chevR()}</div>${sp(10)}<div class="row">${cw}</div>${sp(24)}
      <div class="sh">Following${I.chevR()}</div>${sp(12)}<div class="e-ppl">${ppl}</div></div>
      <div class="edge-top"></div><div class="edge-bot"></div>
      <div class="navrow"><div></div><div class="gcap glass"><span>${I.search()}</span><span>${I.dots()}</span></div></div>
      ${glassTabs('Home')}`;
  }
  function aLow() {
    const gen = genres.slice(0, 4).map(([s, n, c]) => `<div class="e-t">${art(s, 200, 92)}<b>${n}</b><span>${c}</span></div>`).join('');
    const srcs = sources.map(([s, n, c]) => `<div class="e-sc"><div class="ico">${art(s, 40, 40)}</div><div class="n">${n}</div><div class="s">${c ? `<em>${c} new</em>` : 'Up to date'}</div></div>`).join('')
      + `<div class="e-sc add">${I.plus()}<div class="n" style="margin-top:8px">Add Source</div></div>`;
    const grid = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => fTile(i, { w: 136, h: 181 })).join('');
    return `<div class="scroll">${sp(112)}
      <div class="sh">Genres${I.chevR()}</div>${sp(12)}<div class="e-gen">${gen}</div>${sp(26)}
      <div class="sh">Sources${I.chevR()}</div>${sp(12)}<div class="e-srcs">${srcs}</div>${sp(26)}
      <div class="sh">New Today${I.chevR()}</div>${sp(12)}<div class="e-grid">${grid}</div></div>
      <div class="edge-top"></div><div class="edge-bot"></div>
      <div class="e-mini">ERO</div>
      <div class="navrow"><div></div><div class="gcap glass"><span>${I.search()}</span><span>${I.dots()}</span></div></div>
      ${glassTabs('Home')}`;
  }

  // ---------------- B: Cinematic ----------------
  function bTop() {
    const stories = people.slice(0, 5).map(([s, l, n, , nw]) => `<div class="e-st ${nw ? '' : 'seen'}"><div class="ring">${av(s, l)}</div><div class="n ellipsis">${n}</div></div>`).join('');
    const cw = [[130, 'Clip 0412', 'Site 1 · 6 min left', 64], [131, 'Set 7781', 'Site 4 · 21 min left', 22]]
      .map(([s, t, c, p]) => `<div class="wide"><div class="cv">${A.abstract(s, 320, 180)}</div><div class="ov"><b>${t}</b><span>${c}</span><div class="bar"><i style="width:${p}%"></i></div></div></div>`).join('');
    return `<div class="bleed" style="height:600px">${A.abstract(140, 440, 600, { pal: 5 }).replace('<svg', '<svg style="position:absolute;inset:0;width:100%;height:100%"')}</div>
      <div class="e-feedbar"><i class="done"></i><i class="on"><u></u></i><i></i><i></i><i></i></div>
      <div class="e-peek">${[141, 142, 143].map((s) => tile('v', s, { w: 60, h: 106, noBadge: true })).join('')}<span>Up next</span></div>
      <div class="scroll">
      <div class="htext" style="top:318px"><div class="eyebrow" style="color:rgba(255,255,255,.82)">${I.play()} Watch · 1,240 videos</div><h1>Tonight’s<br>Feed</h1>
        <div class="m">Every video from your 4 sources, newest first</div>
        <div class="btns"><div class="wbtn">${I.play()}Play</div><div class="gbtn glass">${X.shuffle()}</div><div class="gbtn glass">${X.bm()}</div></div></div>
      <div style="position:absolute;left:0;right:0;top:596px"><div class="sh"><h3>Following</h3><span>See All</span></div>${sp(12)}<div class="e-stories">${stories}</div>
        ${sp(26)}<div class="sh"><h3>Continue Watching</h3><span>See All</span></div>${sp(12)}<div class="e-cwr">${cw}</div></div></div>
      <div class="edge-bot"></div>
      <div class="navrow" style="gap:10px"><div class="e-seg4 glass"><span class="on">All</span><span>Videos</span><span>Photos</span><span>Cosplay</span></div><div class="gbtn glass">${I.search()}</div></div>
      ${glassTabs('Home')}`;
  }
  function bLow() {
    const gen = genres.slice(0, 4).map(([s, n, c]) => `<div class="e-t">${art(s, 150, 196)}<b>${n}</b><span>${c} posts</span></div>`).join('');
    const srcs = sources.slice(0, 3).map(([s, n, c]) => `<div class="e-sc glass"><div class="ico">${art(s, 40, 40)}</div>${n}${c ? `<em>${c}</em>` : ''}</div>`).join('');
    const hs = [[248, 1], [170, 0], [200, 0], [248, 1], [170, 0], [210, 0]];
    const col = (from) => [0, 2, 4].map((k) => { const i = from + k; const [h] = hs[i]; return fTile(i, { w: 196, h, style: `height:${h}px` }); }).join('');
    return `<div class="scroll">${sp(116)}
      <div class="sh"><h3>Genres</h3><span>See All</span></div>${sp(12)}<div class="e-gen">${gen}</div>${sp(24)}
      <div class="sh"><h3>Sources</h3><span>Manage</span></div>${sp(12)}<div class="e-srcs">${srcs}</div>${sp(24)}
      <div class="sh"><h3>Fresh for You</h3><span>See All</span></div>${sp(12)}<div class="e-mas"><div class="col">${col(0)}</div><div class="col">${col(1)}</div></div></div>
      <div class="edge-bot"></div>
      <div class="navrow" style="gap:10px"><div class="e-seg4 glass"><span class="on">All</span><span>Videos</span><span>Photos</span><span>Cosplay</span></div><div class="gbtn glass">${I.search()}</div></div>
      ${glassTabs('Home')}`;
  }

  // ---------------- C: Dense ----------------
  const cBar = `<div class="appbar"><div class="abrow"><div class="secbtn">${I.grid()}</div><div class="abtitle">ERO <small>4 sources</small></div><div class="abicons"><span>${I.search()}</span><span>${I.dots()}</span></div></div></div>`;
  const cTabs = (on) => `<div class="tabbar">${eroTabs.map(([ic, l]) => `<div class="tab ${l === on ? 'on' : ''}">${icon(ic)}<b>${l}</b></div>`).join('')}</div>`;
  function cTop() {
    const cw = [[150, 'Clip 0412', 'Site 1 · 6m left', 64], [151, 'Set 7781', 'Site 4 · 21m left', 22], [152, 'Clip 0098', 'Site 2 · 1m left', 92]]
      .map(([s, t, c, p]) => `<div class="e-cw">${tile('v', s, { w: 150, h: 84, prog: p, noBadge: true })}<div class="t ellipsis">${t}</div><div class="c">${c}</div></div>`).join('');
    const ppl = people.map(([s, l, n, sub, nw]) => `<div class="e-p"><div class="w">${av(s, l)}${nw ? `<span class="dot">${sub.split(' ')[0]}</span>` : ''}</div><div class="n ellipsis">${n.replace('Creator ', 'C')}</div></div>`).join('');
    const grid = [0, 1, 2, 3, 4, 5].map((i) => fTile(i, { w: 140, h: 186, src: 'S' + [1, 4, 2, 1, 4, 2][i] })).join('');
    return `${cBar}<div class="body" style="top:103px">
      <div class="chips"><div class="chip on">All</div><div class="chip">Videos</div><div class="chip">Photos</div><div class="chip">Cosplay</div></div>
      <div class="e-q"><div>${I.play()}Watch</div><div>${X.shuffle()}Shuffle</div><div>${I.grid()}Genres</div><div>${X.person()}People</div></div>
      <div class="lh">Continue watching<span>All ›</span></div>${sp(8)}<div class="e-cwr">${cw}</div>
      <div class="lh">Following<span>All ›</span></div>${sp(8)}<div class="e-ppl">${ppl}</div>
      <div class="lh">Latest · all sources<span>Filter ›</span></div>${sp(8)}<div class="e-grid">${grid}</div></div>${cTabs('Home')}`;
  }
  function cLow() {
    const rows = sources.map(([s, n, c]) => `<div class="e-sr"><div class="ico">${art(s, 40, 40)}</div><div class="tx"><div class="a">${n}</div><div class="b">Photos & videos · ${[1840, 920, 410, 2210][s - 401]} posts</div></div>${c ? `<span class="nb">${c}</span>` : ''}${I.chevR()}</div>`).join('')
      + `<div class="e-sr" style="color:var(--tint)"><div class="ico" style="display:grid;place-items:center;background:var(--tint-c);font-size:20px">${I.plus()}</div><div class="tx"><div class="a">Add Source</div></div></div>`;
    const cloud = genres.map(([, n, c]) => `<span>${n}<i>${c}</i></span>`).join('') + '<span>More…</span>';
    const grid = [6, 7, 8, 9, 10, 11].map((i) => fTile(i, { w: 140, h: 186, src: 'S' + [3, 1, 4, 2, 1, 4][i - 6] })).join('');
    return `${cBar}<div class="body" style="top:103px">
      <div class="lh">Sources<span>Manage ›</span></div>${rows}
      <div class="lh">Genres<span>All ›</span></div><div class="e-cloud">${cloud}</div>
      <div class="lh">Latest · all sources<span>Filter ›</span></div>${sp(8)}<div class="e-grid">${grid}</div></div>${cTabs('Home')}`;
  }

  Object.assign(window.DIR_A, { ero: aTop, erolow: aLow });
  Object.assign(window.DIR_B, { ero: bTop, erolow: bLow });
  Object.assign(window.DIR_C, { ero: cTop, erolow: cLow });
})();
