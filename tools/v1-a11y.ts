/**
 * Build-time patch (both flavors) found by the whole-app crawler (docs/qa/2026-12-11/BUTTONS.md): About › Open Source
 * Licenses used a check row (role="menuitemcheckbox", a check mark) to show and hide each license text, so VoiceOver
 * read "checked" for an open license and the crawler took it for a setting that was lost on relaunch. It is a
 * disclosure: a row button with aria-expanded and a chevron. Must match exactly once (tools/v1.ts).
 */
import type { Patch } from './v1.ts';

const lit = (s: string): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const rep = (s: string): string => s.replaceAll('$', '$$$$');

const LICENSE_ROW =
  '<CheckRow title={l.name} checked={open === l.name} onClick={() => setOpen(open === l.name ? null : l.name)} trailing={<span class="row-value">{l.license}</span>} />';

export function a11yPatches(): Patch[] {
  return [
    {
      file: 'ui/screens/settings.tsx',
      find: lit(LICENSE_ROW),
      replace: rep(`<button type="button" class="row tap tap-row" aria-expanded={open === l.name} onClick={() => setOpen(open === l.name ? null : l.name)} data-testid="license-row">
              <span class="row-main">
                <span class="row-title">{l.name}</span>
              </span>
              <span class="row-value">{l.license}</span>
              <Icon name={open === l.name ? 'chevron.up' : 'chevron.down'} size={14} class="row-chevron" />
            </button>`),
      why: 'Licenses: each license is a disclosure row (aria-expanded), not a check row',
    },
  ];
}
