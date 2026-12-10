/**
 * Galleries › Filters sheet: sort, length, quality, posted within, videos/photos. Opened from a source screen, a group
 * gallery or universal search; the list reloads once when the sheet closes (Done, drag down or the backdrop).
 */
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import type { MediaFilters } from '../../core/media/contract.ts';
import { activeCount, type FilterSections, LENGTHS, QUALITIES, SORT_LABELS, WITHIN_LABELS } from './media-filters.ts';

interface Props {
  initial: MediaFilters;
  sections: FilterSections;
  /** What "no sort picked" means here (e.g. Most Popular), shown as the first sort choice. */
  defaultLabel: string;
  onDone: (f: MediaFilters | null) => void;
}

function Chips<T>(props: { label: string; options: readonly (readonly [string, T])[]; value: T; equal?: (a: T, b: T) => boolean; onPick: (v: T) => void }) {
  const eq = props.equal ?? ((a: T, b: T) => a === b);
  return (
    <section class="tn-m-fsec">
      <h3 class="tn-m-fh">{props.label}</h3>
      <div class="tn-m-chips tn-m-fchips" role="radiogroup" aria-label={props.label}>
        {props.options.map(([text, v]) => {
          const on = eq(v, props.value);
          return (
            <button type="button" class={`tn-m-chip${on ? ' on' : ''}`} role="radio" aria-checked={on} onClick={() => props.onPick(v)} key={text}>
              {text}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function FilterSheet(props: Props) {
  const [open, setOpen] = useState(true);
  const [f, setF] = useState<MediaFilters>(props.initial);
  const [applied, setApplied] = useState(false);
  const s = props.sections;
  const set = (patch: Partial<MediaFilters>): void => {
    const next: MediaFilters = { ...f, ...patch };
    for (const k of Object.keys(next) as (keyof MediaFilters)[]) if (next[k] === undefined) delete next[k];
    setF(next);
  };
  const close = (apply: boolean): void => {
    if (applied) return;
    setApplied(true);
    setOpen(false);
    // After the slide-down, so the list reload doesn't stutter the animation.
    window.setTimeout(() => props.onDone(apply ? f : null), 320);
  };
  const lengthValue: readonly [number | undefined, number | undefined] = [f.minMinutes, f.maxMinutes];
  return (
    <Sheet
      open={open}
      onClose={() => close(true)}
      title="Filters"
      detents={['fit', 'large']}
      testId="gallery-filters"
      left={
        <button type="button" class="link" disabled={activeCount(f) === 0} onClick={() => setF({})}>
          Reset
        </button>
      }
      right={
        <button type="button" class="link" style={{ fontWeight: 600 }} onClick={() => close(true)} data-testid="gallery-filters-done">
          Done
        </button>
      }
    >
      <div class="tn-m-fbody">
        {s.type && (
          <Chips
            label="Show"
            options={[
              ['All', undefined],
              ['Videos', 'video'],
              ['Photos', 'photo'],
              ['Both', 'both'],
            ]}
            value={f.type === 'all' ? undefined : f.type}
            onPick={(v) => set({ type: v as MediaFilters['type'] })}
          />
        )}
        {s.length && (
          <Chips
            label="Length"
            options={LENGTHS.map(([t, lo, hi]) => [t, [lo, hi] as const] as const)}
            value={lengthValue}
            equal={(a, b) => a[0] === b[0] && a[1] === b[1]}
            onPick={(v) => set({ minMinutes: v[0], maxMinutes: v[1] })}
          />
        )}
        {s.quality && <Chips label="Quality" options={QUALITIES} value={f.minHeight} onPick={(v) => set({ minHeight: v })} />}
        {s.sorts.length > 0 && (
          <Chips
            label="Sort By"
            options={[[props.defaultLabel, undefined] as const, ...s.sorts.map((k) => [SORT_LABELS[k], k] as const)]}
            value={f.sort}
            onPick={(v) => set({ sort: v })}
          />
        )}
        {s.within && <Chips label="Posted" options={WITHIN_LABELS} value={f.within} onPick={(v) => set({ within: v })} />}
        <p class="tn-m-fnote">Length and quality are exact for posts that show them; the site filters the rest.</p>
      </div>
    </Sheet>
  );
}

/** Opens the sheet; resolves with the new filters, or null if nothing should change. */
export function openFilterSheet(initial: MediaFilters, sections: FilterSections, defaultLabel = 'Default'): Promise<MediaFilters | null> {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    document.body.append(host);
    render(
      <FilterSheet
        initial={initial}
        sections={sections}
        defaultLabel={defaultLabel}
        onDone={(f) => {
          render(null, host);
          host.remove();
          resolve(f);
        }}
      />,
      host,
    );
  });
}
