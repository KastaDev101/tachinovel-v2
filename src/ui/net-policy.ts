/**
 * How much idle prefetch the phone allows right now (src/core/net/prefetch.ts does the pacing):
 *   'none'  Low Data Mode or Low Power Mode is on, or the app is in the background;
 *   'light' on cellular: only the next listing page and the next chapter's page list (no tile warm-up, no images);
 *   'full'  Wi-Fi or a wire (or not reported: the PC/demo page).
 * The app reports the network and power through GalleryPower.swift ("galleryPowerState"; `constrained` = Low Data
 * Mode, in builds from 2026-12-11 on); WKWebView has no navigator.connection.
 */
import { Capacitor } from '@capacitor/core';
import { TachiNative, type GalleryPowerState } from './native/prelude.ts';

export type PrefetchLevel = 'none' | 'light' | 'full';

let state: Partial<GalleryPowerState> | null = null;
let watched = false;

function watch(): void {
  if (watched) return;
  watched = true;
  if (!Capacitor.isPluginAvailable('TachiNative')) return;
  const take = (e: Partial<GalleryPowerState> | null | undefined): void => {
    if (e) state = e;
  };
  void TachiNative.powerState()
    .then(take)
    .catch(() => undefined);
  void TachiNative.addListener('galleryPowerState', take).catch(() => undefined);
}

export function prefetchLevel(): PrefetchLevel {
  watch();
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return 'none';
  if (state?.constrained === true || state?.lowPower === true) return 'none';
  if (state?.networkKnown === true && state.cellular === true) return 'light';
  return 'full';
}
