/**
 * Build-time patch, personal flavor only: More › About gets an "App Signing" row under Built (src/ui/native/signing-ui.ts
 * → core app.signing): "Expires Jan 6, 2:14 AM · renews automatically". It reads `globalThis.__TN_SIGNING__` and shows
 * nothing until a date is known (no profile: simulator, CI). Must match exactly once (tools/v1.ts).
 */
import type { Patch } from './v1.ts';

const ANCHOR = `<Row title="What’s New" chevron onClick={() => (whatsNewOpen.value = true)} testId="about-whats-new" />`;

export function signingPatches(): Patch[] {
  const row = '{globalThis.__TN_SIGNING__?.label.value ? <Row title="App Signing" subtitle={globalThis.__TN_SIGNING__.label.value} testId="about-signing" /> : null}';
  return [
    {
      file: 'ui/screens/settings.tsx',
      find: new RegExp(ANCHOR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      replace: `${row}\n          ${ANCHOR}`.replaceAll('$', '$$$$'),
      why: 'About: the App Signing row (when the sideload stops opening)',
    },
  ];
}
