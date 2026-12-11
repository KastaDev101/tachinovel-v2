/**
 * VoiceOver name of a plain back button (v1's Screen with `back`, no parent named; tools/v1.ts NAV_BACK_NAME_PATCH):
 * "Back to <title of the screen underneath>", like iOS's back title. The screen underneath is the visible one in the
 * layer below (tab and section panes that aren't shown are inert); a section with no titled screen (ERO's DOM home)
 * falls back to the section's name.
 */
import { sectionsFor } from './sections-model.ts';

declare global {
  var __TN_NAME_BACK__: ((el: HTMLElement | null) => void) | undefined;
}

export function backTitle(button: Element): string | null {
  const below = button.closest('.layer')?.previousElementSibling;
  if (!below) return null;
  for (const s of below.querySelectorAll('.screen')) {
    const hidden = s.parentElement?.closest('[inert]');
    if (hidden && hidden !== below) continue;
    const t = s.querySelector(':scope > .navbar .navbar-title')?.textContent?.trim();
    if (t) return t;
  }
  const id = below.querySelector('.section-pane.is-active')?.getAttribute('data-section');
  return sectionsFor(__FLAVOR__).find((x) => x.id === id)?.label ?? null;
}

export function installBackLabels(): void {
  globalThis.__TN_NAME_BACK__ = (el) => {
    const t = el && backTitle(el);
    if (t) el.setAttribute('aria-label', `Back to ${t}`);
  };
}
