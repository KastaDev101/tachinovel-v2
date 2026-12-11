// Procedural placeholder art for the direction mockups (no real covers, no real sites).
// cover(seed, w, h) returns an SVG string: sky, glow, ridges, a motif and a rim-lit figure.
(function () {
  function rng(seed) {
    let a = (seed * 2654435761) >>> 0;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // sky top, sky bottom, glow, far ridge, near ridge, rim light
  const PAL = [
    ['#1a1240', '#e0662f', '#ffd27a', '#5b2a4e', '#160b22', '#ffb36b'], // dusk ember
    ['#05121f', '#1d6f86', '#9ff3ff', '#0e3b4c', '#031018', '#7fe8ff'], // abyss teal
    ['#13020a', '#9c1230', '#ff8a7a', '#4a0a1c', '#0c0206', '#ff5a6e'], // crimson
    ['#0b1026', '#3d4fb8', '#c9d2ff', '#232a66', '#070a1a', '#a9b6ff'], // night indigo
    ['#08170f', '#2f8f5b', '#d6ffb0', '#174a30', '#04100a', '#9dff9a'], // jade
    ['#1d0b26', '#b2407f', '#ffc2e2', '#5a1d4a', '#12061a', '#ff8ccc'], // rose
    ['#1c1206', '#b7791f', '#fff0b3', '#5c3a0e', '#120b03', '#ffd166'], // amber
    ['#0a0a12', '#4a4a5e', '#f4f4ff', '#22222e', '#050508', '#e6e6ff'], // ink silver
    ['#071522', '#2a7bd4', '#fff6d8', '#123d6b', '#040c16', '#ffe08a'], // sky gold
    ['#160616', '#6b2bd1', '#f0b8ff', '#331066', '#0b0412', '#d58bff'], // violet
    ['#1a0806', '#d4502a', '#ffe1a8', '#5e1e10', '#0f0403', '#ff9b54'], // flame
    ['#06141a', '#3aa6a0', '#f6ffe0', '#1a514f', '#030b0d', '#b8fff0'], // sea glass
  ];
  const MOTIFS = ['figure', 'city', 'tower', 'moon', 'figure', 'blade', 'figure', 'gate'];

  function ridge(r, w, h, base, amp, steps) {
    let d = `M0 ${h} L0 ${base}`;
    for (let i = 0; i <= steps; i++) {
      const x = (w / steps) * i;
      const y = base - r() * amp;
      d += ` L${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    return d + ` L${w} ${h} Z`;
  }

  function figure(r, cx, gy, s, fill, rim, id, lightDx) {
    // A standing, cloaked figure seen from behind, rim-lit on the glow side, blade lowered.
    const P = (pts) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${(cx + x * s).toFixed(1)} ${(gy + y * s).toFixed(1)}`).join(' ') + ' Z';
    const wind = r() > 0.5 ? 1 : -1;
    const body = P([[-3, -64], [3, -64], [5, -58], [12, -54], [14, -40], [11, -24], [9, -2], [3, 0], [1, -16], [-1, -16], [-3, 0], [-9, -2], [-11, -24], [-14, -40], [-12, -54], [-5, -58]]);
    const cloak = P([[-12, -54], [12, -54], [16 + wind * 6, -30], [22 + wind * 18, -10], [26 * wind + 8, -4], [14 * wind, -8], [6 * wind + 4, -2], [-8 + wind * 4, -6], [-16 + wind * 2, -14], [-15, -36]]);
    const head = `<circle cx="${cx}" cy="${(gy - 70 * s).toFixed(1)}" r="${(7 * s).toFixed(1)}"/>`;
    const hair = P([[-7, -72], [-2, -80], [7, -76], [9, -68], [12 * wind + 2, -62], [4, -66], [-6, -66]]);
    const dir = -wind;
    const blade = `M${cx + dir * 11 * s} ${gy - 30 * s} L${cx + dir * 34 * s} ${gy + 2 * s}`;
    const dx = (lightDx || 1) * 1.1 * s;
    const shape = `${head}<path d="${body}"/><path d="${cloak}"/><path d="${hair}"/>`;
    return `<g>
      <g fill="${rim}" opacity=".85" transform="translate(${dx.toFixed(2)} ${(-0.6 * s).toFixed(2)})">${shape}</g>
      <g fill="${fill}">${shape}</g>
      <path d="${blade}" stroke="${rim}" stroke-width="${1.8 * s}" stroke-linecap="round" filter="url(#gl${id})"/>
    </g>`;
  }

  function cover(seed, w = 200, h = 300, opt = {}) {
    const r = rng(seed + 11);
    const p = PAL[(opt.pal ?? seed) % PAL.length];
    const motif = opt.motif ?? MOTIFS[seed % MOTIFS.length];
    const id = 'c' + seed + '_' + w + '_' + h + (opt.tag || '');
    const gx = w * (0.25 + r() * 0.5), gy = h * (0.22 + r() * 0.2), gr = Math.min(w, h) * (0.22 + r() * 0.14);
    let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice">
<defs>
 <linearGradient id="sk${id}" x1="0" y1="0" x2="0.3" y2="1"><stop offset="0" stop-color="${p[0]}"/><stop offset=".78" stop-color="${p[1]}"/><stop offset="1" stop-color="${p[1]}"/></linearGradient>
 <radialGradient id="gw${id}" cx="${gx / w}" cy="${gy / h}" r="${(gr * 2.6) / Math.max(w, h)}" gradientUnits="objectBoundingBox"><stop offset="0" stop-color="${p[2]}" stop-opacity=".95"/><stop offset=".35" stop-color="${p[2]}" stop-opacity=".35"/><stop offset="1" stop-color="${p[2]}" stop-opacity="0"/></radialGradient>
 <linearGradient id="fg${id}" x1="0" y1="0" x2="0" y2="1"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".55"/></linearGradient>
 <radialGradient id="vg${id}" cx=".5" cy=".45" r=".75"><stop offset=".6" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".45"/></radialGradient>
 <filter id="gl${id}" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${Math.max(1.2, w / 120)}" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
 <filter id="gr${id}"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" seed="${seed}"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .09 0"/></filter>
</defs>
<rect width="${w}" height="${h}" fill="url(#sk${id})"/>
<rect width="${w}" height="${h}" fill="url(#gw${id})"/>`;
    // light rays from the glow
    if (r() > 0.35) {
      for (let i = 0; i < 4; i++) {
        const a = -0.6 + r() * 1.2 + Math.PI / 2, len = h * 1.4, spread = 0.05 + r() * 0.05;
        const x1 = gx + Math.cos(a - spread) * len, y1 = gy + Math.sin(a - spread) * len;
        const x2 = gx + Math.cos(a + spread) * len, y2 = gy + Math.sin(a + spread) * len;
        s += `<path d="M${gx} ${gy} L${x1.toFixed(0)} ${y1.toFixed(0)} L${x2.toFixed(0)} ${y2.toFixed(0)} Z" fill="${p[2]}" opacity="${(0.05 + r() * 0.06).toFixed(2)}"/>`;
      }
    }
    s += `<circle cx="${gx}" cy="${gy}" r="${(gr * 0.42).toFixed(1)}" fill="${p[2]}" opacity="${motif === 'moon' ? 0.95 : 0.75}"/>`;
    // stars / embers
    for (let i = 0; i < 26; i++) s += `<circle cx="${(r() * w).toFixed(1)}" cy="${(r() * h * 0.6).toFixed(1)}" r="${(0.3 + r() * 0.9).toFixed(2)}" fill="${p[5]}" opacity="${(0.2 + r() * 0.6).toFixed(2)}"/>`;
    s += `<path d="${ridge(r, w, h, h * 0.68, h * 0.16, 7)}" fill="${p[3]}" opacity=".85"/>`;
    if (motif === 'city' || motif === 'gate') {
      let x = 0;
      while (x < w) {
        const bw = w * (0.05 + r() * 0.08), bh = h * (0.12 + r() * (motif === 'gate' ? 0.15 : 0.32));
        s += `<rect x="${x.toFixed(1)}" y="${(h * 0.8 - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${(bh + h).toFixed(1)}" fill="${p[4]}"/>`;
        for (let k = 0; k < 6; k++) if (r() > 0.45) s += `<rect x="${(x + 2 + r() * (bw - 5)).toFixed(1)}" y="${(h * 0.8 - bh + 4 + r() * (bh - 6)).toFixed(1)}" width="${(w / 110).toFixed(2)}" height="${(w / 80).toFixed(2)}" fill="${p[5]}" opacity=".8"/>`;
        x += bw + w * 0.01;
      }
      if (motif === 'gate') {
        const cx = w / 2, top = h * 0.36, gw = w * 0.42;
        s += `<path d="M${cx - gw / 2} ${h * 0.86} L${cx - gw / 2} ${top + 30} Q${cx} ${top - 30} ${cx + gw / 2} ${top + 30} L${cx + gw / 2} ${h * 0.86} L${cx + gw / 2 - 14} ${h * 0.86} L${cx + gw / 2 - 14} ${top + 36} Q${cx} ${top - 12} ${cx - gw / 2 + 14} ${top + 36} L${cx - gw / 2 + 14} ${h * 0.86} Z" fill="${p[4]}" stroke="${p[5]}" stroke-width="1" stroke-opacity=".5"/>`;
        s += `<ellipse cx="${cx}" cy="${top + 70}" rx="${gw / 2 - 20}" ry="${h * 0.16}" fill="${p[2]}" opacity=".35" filter="url(#gl${id})"/>`;
      }
    } else if (motif === 'tower') {
      const tx = w * (0.3 + r() * 0.4), tw = w * 0.12;
      s += `<path d="M${tx - tw} ${h} L${tx - tw * 0.55} ${h * 0.3} L${tx} ${h * 0.12} L${tx + tw * 0.55} ${h * 0.3} L${tx + tw} ${h} Z" fill="${p[4]}"/>`;
      for (let k = 0; k < 9; k++) s += `<rect x="${(tx - 2).toFixed(1)}" y="${(h * 0.32 + k * h * 0.06).toFixed(1)}" width="3" height="5" fill="${p[5]}" opacity=".85"/>`;
      s += `<circle cx="${tx}" cy="${h * 0.12}" r="${w / 50}" fill="${p[5]}" filter="url(#gl${id})"/>`;
    } else if (motif === 'moon') {
      s += `<rect y="${h * 0.74}" width="${w}" height="${h * 0.26}" fill="${p[4]}" opacity=".9"/>`;
      for (let k = 0; k < 9; k++) s += `<rect x="${(gx - gr * 0.3 + r() * gr * 0.6).toFixed(1)}" y="${(h * 0.76 + k * h * 0.022).toFixed(1)}" width="${(gr * (0.1 + r() * 0.5)).toFixed(1)}" height="1.4" fill="${p[2]}" opacity="${(0.5 - k * 0.04).toFixed(2)}"/>`;
    } else if (motif === 'blade') {
      const cx = w * (0.4 + r() * 0.2);
      s += `<path d="M${cx} ${h * 0.12} L${cx + w * 0.035} ${h * 0.7} L${cx} ${h * 0.76} L${cx - w * 0.035} ${h * 0.7} Z" fill="${p[5]}" opacity=".9" filter="url(#gl${id})"/>`;
      s += `<rect x="${cx - w * 0.12}" y="${h * 0.7}" width="${w * 0.24}" height="${h * 0.018}" rx="2" fill="${p[4]}"/>`;
      s += `<rect x="${cx - w * 0.015}" y="${h * 0.71}" width="${w * 0.03}" height="${h * 0.12}" fill="${p[4]}"/>`;
    }
    s += `<path d="${ridge(r, w, h, h * 0.84, h * 0.1, 5)}" fill="${p[4]}"/>`;
    if (motif === 'figure' || opt.figure) {
      const far = r() > 0.6;
      const sc = (Math.min(w, h * 0.66) / 100) * (far ? 0.55 : 1.05 + r() * 0.3) * (opt.fs || 1);
      const fx = w * (0.28 + r() * 0.44);
      s += figure(r, fx, far ? h * 0.85 : h * 0.97, sc, p[4], p[5], id, gx > fx ? 1 : -1);
    }
    s += `<rect width="${w}" height="${h}" fill="url(#fg${id})"/><rect width="${w}" height="${h}" fill="url(#vg${id})"/>`;
    if (!opt.noGrain) s += `<rect width="${w}" height="${h}" filter="url(#gr${id})" opacity=".9"/>`;
    return s + '</svg>';
  }

  // A webtoon panel strip: scene art plus speech bubbles.
  function panel(seed, w, h, lines) {
    let s = cover(seed, w, h, { figure: true, tag: 'p', noGrain: true });
    if (lines && lines.length) {
      let bub = '';
      lines.forEach((t, i) => {
        const bx = i % 2 ? w * 0.62 : w * 0.3, by = h * (0.3 + i * 0.22), rx = Math.min(w * 0.26, 18 + t.length * 4.6), ry = 26;
        bub += `<ellipse cx="${bx}" cy="${by}" rx="${rx}" ry="${ry}" fill="#fff"/><path d="M${bx - 6} ${by + ry - 4} L${bx + (i % 2 ? -20 : 20)} ${by + ry + 16} L${bx + 8} ${by + ry - 4} Z" fill="#fff"/>`;
        bub += `<text x="${bx}" y="${by + 5}" text-anchor="middle" font-family="InterV, sans-serif" font-weight="700" font-size="14" fill="#111">${t}</text>`;
      });
      s = s.replace('</svg>', bub + '</svg>');
    }
    return s;
  }


  // Abstract placeholder (ERO mockups): soft colour field + blurred blobs + grain. Nothing figurative on purpose.
  function abstract(seed, w = 200, h = 300, opt = {}) {
    const r = rng(seed * 31 + 7);
    const p = PAL[(opt.pal ?? seed) % PAL.length];
    const id = 'ab' + seed + '_' + w + '_' + h;
    const blobs = [0, 1, 2].map((i) => {
      const cx = (0.15 + r() * 0.7) * w, cy = (0.15 + r() * 0.7) * h, rr = (0.28 + r() * 0.3) * Math.max(w, h);
      const c = [p[2], p[1], p[5]][i];
      return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${rr.toFixed(1)}" fill="${c}" opacity="${(0.35 + r() * 0.35).toFixed(2)}"/>`;
    }).join('');
    const a = r() * 360;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" width="100%" height="100%">
      <defs><linearGradient id="${id}g" gradientTransform="rotate(${a.toFixed(0)} .5 .5)"><stop offset="0" stop-color="${p[0]}"/><stop offset="1" stop-color="${p[3]}"/></linearGradient>
      <filter id="${id}b" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${(Math.max(w, h) * 0.12).toFixed(1)}"/></filter>
      <filter id="${id}n"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="${seed}"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .07 0"/></filter></defs>
      <rect width="${w}" height="${h}" fill="url(#${id}g)"/><g filter="url(#${id}b)">${blobs}</g><rect width="${w}" height="${h}" filter="url(#${id}n)"/></svg>`;
  }
  window.ART = { cover, panel, abstract, uri: (svg) => 'data:image/svg+xml;utf8,' + encodeURIComponent(svg) };
})();
