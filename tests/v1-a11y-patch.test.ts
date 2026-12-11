/**
 * About › Open Source Licenses: each license is a disclosure row (aria-expanded + chevron), not a check row whose
 * "checked" VoiceOver would read for an open license (tools/v1-a11y.ts; found by the whole-app crawler's persistence
 * check, docs/qa/2026-12-11/BUTTONS.md).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { a11yPatches } from '../tools/v1-a11y.ts';

describe('licenses disclosure patch', () => {
  it('matches v1 once and turns the row into an aria-expanded button', () => {
    const [p] = a11yPatches();
    const src = readFileSync(path.resolve(import.meta.dirname, '../vendor/v1/src', p!.file), 'utf8').replace(/\r\n/g, '\n');
    expect(src.match(new RegExp(p!.find.source, 'g'))).toHaveLength(1);
    const out = src.replace(p!.find, p!.replace);
    const page = out.slice(out.indexOf('function LicensesPage()'), out.indexOf('function DeveloperPage()'));
    expect(page).toContain('aria-expanded={open === l.name}');
    expect(page).toContain("<Icon name={open === l.name ? 'chevron.up' : 'chevron.down'}");
    expect(page).not.toContain('<CheckRow');
    // Icon is imported by settings.tsx already.
    expect(out).toMatch(/^import \{ Icon \} from '\.\.\/components\/icon\.tsx';$/m);
  });
});
