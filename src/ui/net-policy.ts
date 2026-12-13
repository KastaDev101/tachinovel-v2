/**
 * How much idle prefetch the phone allows right now (src/core/net/prefetch.ts does the pacing):
 *   'none'  Low Data Mode or Low Power Mode is on, or the app is in the background;
 *   'light' on cellular: only the next listing page near the end and the next chapter's page list (no tile warm-up,
 *           no images, no read-ahead at the listing's first idle moment);
 *   'full'  Wi-Fi or a wire (or not reported: the PC/demo page).
 * The app reports the network and power through GalleryPower.swift ("galleryPowerState"; `constrained` = Low Data
 * Mode, in builds from 2026-12-11 on); WKWebView has no navigator.connection. Every change is told to the core
 * (net.policy), which reads the next list page ahead on its own only on 'full'.
 */
import { Capacitor } from '@capacitor/core';
import { TachiNative, type GalleryPowerState } from './native/prelude.ts';
import { callCore } from './capacitor-client.ts';

export type PrefetchLevel = 'none' | 'light' | 'full';

let state: Partial<GalleryPowerState> | null = null;
let watched = false;
let told: PrefetchLevel | null = null;

function tell(): void {
  const l = prefetchLevel();
  if (l === told) return;
  told = l;
  void callCore('net.policy', { level: l }).catch(() => (told = null));
}

/** Starts following the phone's network and power (once, at boot) and tells the core. */
export function installNetPolicy(): void {
  if (watched) return;
  watched = true;
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', tell);
  if (Capacitor.isPluginAvailable('TachiNative')) {
    const take = (e: Partial<GalleryPowerState> | null | undefined): void => {
      if (e) state = e;
      tell();
    };
    void TachiNative.powerState()
      .then(take)
      .catch(() => undefined);
    void TachiNative.addListener('galleryPowerState', take).catch(() => undefined);
  }
  tell();
}

export function prefetchLevel(): PrefetchLevel {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return 'none';
  if (state?.constrained === true || state?.lowPower === true) return 'none';
  if (state?.networkKnown === true && state.cellular === true) return 'light';
  return 'full';
}

/**
 * The phone is on a metered or saving network: cellular, or Low Data Mode (video quality 'wifi' then lets the player
 * pick its own version; play-quality.ts). Unknown (the PC/demo page, older builds): false.
 */
export function expensiveNetwork(): boolean {
  return state?.constrained === true || (state?.networkKnown === true && state.cellular === true);
}
