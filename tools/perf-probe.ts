/**
 * The in-page speed probe shared by tools/perf-ui.ts and tools/time-taps.ts (runs before the app): input time, the
 * first animation frame where a screen's predicate holds, DOM quiet, frame gaps, main-thread stalls and core round
 * trips. `flags` = the page's `__TN_PERF__` object literal (demo delays: perf-ui turns them off, time-taps makes them a
 * realistic site's).
 */
export function perfProbe(flags: string): string {
  return `(function(){
  window.__TN_PERF__ = ${flags};
  var P = window.__perf = { lastMut: 0, armed: null, input: 0, hit: 0, frames: [], calls: [], pending: {}, maxGap: 0, lastTick: 0, log: [] };
  var NOISY = '.tn-player, .tn-listen, .tn-open-car, .tn-car, .reader-time-left, .reader-pill';
  var LOADING = '[class*="skel"], .spinner:not(.is-static), .list-loading, .is-loading, [aria-busy="true"], .mg-lazy, .sheet-loading';
  function noisy(n){ var el = n && n.nodeType === 1 ? n : n && n.parentElement; return !!(el && el.closest && el.closest(NOISY)); }
  new MutationObserver(function(list){
    var now = performance.now();
    for (var i = 0; i < list.length; i++) { var m = list[i];
      if (m.type === 'attributes' && /^data-qa-/.test(m.attributeName)) continue;
      if (m.type === 'attributes' && m.attributeName === 'class' && m.target.classList && m.target.classList.contains('is-pressed') !== /\\bis-pressed\\b/.test(m.oldValue || '')) continue;
      if (noisy(m.target)) continue; P.lastMut = now; }
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true, attributeOldValue: true });
  addEventListener('load', function(e){ var t = e.target; if (t && (t.tagName === 'IMG' || t.tagName === 'SCRIPT')) P.lastMut = performance.now(); }, true);
  ['pointerdown','mousedown','touchstart','keydown'].forEach(function(t){ addEventListener(t, function(){ if (P.armed && !P.input) P.input = performance.now(); }, true); });
  function visible(el, anywhere){ if (!el || el.closest('[inert]')) return false; var r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0 || (!anywhere && (r.bottom <= 0 || r.top >= innerHeight))) return false; /* x ignored: a pushed screen counts while it slides in (the push is a 350 ms animation by design) */
    var s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05; }
  function scopeOf(sel){ var all = document.querySelectorAll(sel); for (var i = all.length - 1; i >= 0; i--) if (visible(all[i])) return all[i]; return null; }
  P.check = function(p){
    if (p.layers !== undefined && document.querySelectorAll('.nav-root > .layer').length !== p.layers) return false;
    var sc = scopeOf(p.scope); if (!sc) return false;
    if (!p.allowLoading) { var ld = sc.querySelectorAll(LOADING); for (var i = 0; i < ld.length; i++) if (visible(ld[i])) return false; }
    if (p.sel) { var n = 0, els = sc.querySelectorAll(p.sel); for (var j = 0; j < els.length; j++) if (visible(els[j], p.anywhere)) n++; return n >= (p.min || 1); }
    return (sc.textContent || '').trim().length > 0;
  };
  P.arm = function(p, cold){ P.armed = p; P.input = cold ? 0.0001 : 0; P.hit = 0; P.frames = []; P.maxGap = 0; P.coldArm = !!cold;
    var last = 0;
    function tick(ts){ if (!P.armed) return; if (last && P.input) P.frames.push(ts - last); last = ts;
      if (P.input && !P.hit && P.check(P.armed)) { P.hit = ts; }
      requestAnimationFrame(tick); }
    requestAnimationFrame(tick); };
  P.disarm = function(){ P.armed = null; };
  // Main-thread stall meter: a 0-delay message loop; the biggest gap between ticks while armed.
  var ch = new MessageChannel(); ch.port1.onmessage = function(){ var now = performance.now(); if (P.armed && P.lastTick && P.input) P.maxGap = Math.max(P.maxGap, now - P.lastTick); P.lastTick = now; setTimeout(function(){ ch.port2.postMessage(0); }, 4); };
  ch.port2.postMessage(0);
  // Core round trips as the page sees them (Capacitor's bridge: postMessage out, fromNative back).
  function wrap(){ var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.bridge; if (!h || h.__perf) return; var orig = h.postMessage;
    h.postMessage = function(m){ try { if (m && m.pluginId === 'Core' && m.methodName === 'call') { var j = JSON.parse(m.options.json); P.pending[m.callbackId] = { t: performance.now(), method: j.method, json: m.options.json }; } } catch (e) {} return orig.apply(this, arguments); }; h.__perf = 1; }
  wrap();
  var cap = null; function wrapCap(){ if (cap || !window.Capacitor || !window.Capacitor.fromNative) return; cap = window.Capacitor.fromNative; window.Capacitor.fromNative = function(r){ var p = r && P.pending[r.callbackId]; if (p) { delete P.pending[r.callbackId]; P.calls.push({ method: p.method, t: p.t, ms: performance.now() - p.t, json: p.json.length < 4000 ? p.json : null }); } return cap.apply(this, arguments); }; }
  var iv = setInterval(function(){ wrap(); wrapCap(); if (cap) clearInterval(iv); }, 0);
  document.addEventListener('DOMContentLoaded', function(){ wrap(); wrapCap(); });
  try { var cold = localStorage.getItem('perf.cold'); if (cold) { localStorage.removeItem('perf.cold'); P.arm(JSON.parse(cold), true); } } catch (e) {}
})();`;
}
