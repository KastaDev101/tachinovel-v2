/**
 * Self-healing sources: the one engine of the page (www/ui-heal.js), its timer and its link to the main bundle's
 * signals (heal/state.ts). Started by state.ts installHeal() a few seconds after launch.
 */
import { callCore } from '../capacitor-client.ts';
import { onBackupRestored } from '../shell/backup-restored.ts';
import { HEAL_ADAPTERS } from './adapters.ts';
import { HealEngine, TICK_MS } from './engine.ts';
import { attachHealSink, HEAL_KEY, healAny, healHidden, healUnseen } from './state.ts';

let engine: HealEngine | null = null;
let started = false;

export function healEngine(): HealEngine {
  engine ??= new HealEngine({
    // __tnHealSkew: the PC shell tests jump the engine's clock ahead (re-test backoff, days down) without waiting.
    now: () => Date.now() + ((globalThis as { __tnHealSkew?: number }).__tnHealSkew ?? 0),
    read: () => {
      try {
        return localStorage.getItem(HEAL_KEY);
      } catch {
        return null;
      }
    },
    write: (text) => localStorage.setItem(HEAL_KEY, text),
    adapters: HEAL_ADAPTERS,
    core: (method, args) => callCore(method, args),
    publish: (hidden, unseen, areas, any) => {
      // Only a section whose hidden set changed gets a new list (screens that filter by it reload only then).
      if (areas.length) {
        const old = healHidden.peek();
        const pick = (k: 'novels' | 'manga' | 'ero'): readonly string[] => (areas.includes(k) ? hidden[k] : old[k]);
        healHidden.value = { novels: pick('novels'), manga: pick('manga'), ero: pick('ero') };
      }
      healUnseen.value = unseen;
      healAny.value = any;
      // ERO's screens redraw on their sources event (ero-home.ts filters hidden ones out).
      if (areas.includes('ero')) window.dispatchEvent(new Event('tn-media-sources-changed'));
    },
    online: () => navigator.onLine !== false,
    log: (line) => void callCore('app.log', { level: 'info', message: line }).catch(() => undefined),
  });
  return engine;
}

export function startHeal(): void {
  if (started) return;
  started = true;
  const e = healEngine();
  attachHealSink((c) => e.observe(c));
  e.syncCore();
  const tick = (): void => {
    if (document.visibilityState !== 'hidden') void e.tick();
  };
  setInterval(tick, TICK_MS);
  document.addEventListener('visibilitychange', tick);
  window.addEventListener('pagehide', () => e.flush());
  onBackupRestored(() => e.reload());
  setTimeout(tick, 1000);
  // The PC shell tests drive the clock and the timer through this (no site is ever contacted: demo sources only).
  (globalThis as { __tnHeal?: HealEngine }).__tnHeal = e;
}
