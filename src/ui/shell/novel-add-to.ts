/**
 * Web Novels' Add to Library asks which categories now, like Manhwa and Anime (tools/v1-add-to.ts: "Ask every time"
 * is the new default, a long-press adds straight to the last used ones). Installs from before kept v1's default ("Last
 * used", a one-tap add); they are switched once, after the settings have loaded. Settings › Web Novels › Library ›
 * "Add new novels to" changes it back, and that choice stays (the switch never runs again on this device).
 */
import { effect } from '@preact/signals';
import { booted, patchSettings, settings } from '@v1/ui/state/store.ts';

export const ADD_TO_SWITCHED_KEY = 'tachinovel.v2.novels.addToAsk';

type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** The one-time switch: v1's default "last" becomes "ask"; any other choice is kept. Returns the patch made, if any. */
export function addToSwitch(store: Store, addTo: string): 'ask' | null {
  try {
    if (store.getItem(ADD_TO_SWITCHED_KEY)) return null;
    store.setItem(ADD_TO_SWITCHED_KEY, '1');
  } catch {
    return null;
  }
  return addTo === 'last' ? 'ask' : null;
}

let installed = false;

/** Once at shell start. */
export function installNovelAddTo(): void {
  if (installed) return;
  installed = true;
  let done = false;
  let stop: (() => void) | null = null;
  stop = effect(() => {
    if (done || !booted.value) return;
    done = true;
    queueMicrotask(() => stop?.());
    const to = addToSwitch(localStorage, settings.peek().library.addTo);
    if (to) patchSettings({ library: { addTo: to } });
  });
}
