/**
 * The count filter's sheet (count-filter.ts): quick picks (Any · 50+ · 100+ · 200+ · 500+) that apply at once, and a
 * custom entry on the numeric keypad: At Least N, Between A and B, or Less Than N ("less than 99" = 98 or fewer; the
 * line under the fields says exactly what will show). Loaded with the screens that use it: Manhwa's in
 * ui-manga-browse.js (the Library opens it through the Browse script), Anime's in ui-anime.js.
 */
import './count-sheet.css';
import type { VNode } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Button, Segmented } from '@v1/ui/components/controls.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { rangeLabel, sameRange, type CountRange, type CountUnit } from './count-filter.ts';
import { COUNT_PRESETS, formOf, rangeFromForm, type CountMode } from './count-range.ts';

export interface CountSheetProps {
  open: boolean;
  unit: CountUnit;
  value: CountRange | null;
  onApply: (r: CountRange | null) => void;
  onClose: () => void;
  testId?: string;
}

const MODES: { value: CountMode; label: string }[] = [
  { value: 'atLeast', label: 'At Least' },
  { value: 'between', label: 'Between' },
  { value: 'lessThan', label: 'Less Than' },
];

function NumberField(props: { value: string; onInput: (v: string) => void; onDone: () => void; label: string; testId: string; autoFocus?: boolean; placeholder: string }): VNode {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (props.autoFocus) ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <input
      ref={ref}
      class="cs-field tabular"
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      enterKeyHint="done"
      autoComplete="off"
      maxLength={5}
      placeholder={props.placeholder}
      aria-label={props.label}
      value={props.value}
      onInput={(e) => {
        const el = e.currentTarget;
        const v = el.value.replace(/\D/g, '').slice(0, 5);
        if (v !== el.value) el.value = v;
        props.onInput(v);
      }}
      onKeyDown={(e) => e.key === 'Enter' && props.onDone()}
      data-testid={props.testId}
    />
  );
}

export function CountFilterSheet(props: CountSheetProps): VNode {
  const [mode, setMode] = useState<CountMode>('atLeast');
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  // Each time it opens: the fields hold the current range (or are empty). Before paint, so nothing typed is reset.
  useLayoutEffect(() => {
    if (!props.open) return;
    const f = formOf(props.value && !COUNT_PRESETS.some((p) => sameRange(p, props.value)) ? props.value : null);
    setMode(props.value && !COUNT_PRESETS.some((p) => sameRange(p, props.value)) ? f.mode : 'atLeast');
    setA(f.a);
    setB(f.b);
  }, [props.open]);

  const noun = props.unit === 'ch' ? 'Chapter' : 'Episode';
  const many = props.unit === 'ch' ? 'chapters' : 'episodes';
  const custom = rangeFromForm(mode, a, b);
  const apply = (r: CountRange | null): void => {
    props.onApply(r);
    props.onClose();
  };
  const hint = custom
    ? `Shows series with ${rangeLabel(custom, props.unit, true).replace(/^E/, 'e')}.`
    : mode === 'lessThan' && a === '0'
      ? 'Type 1 or more.'
      : mode === 'lessThan'
        ? `Less than 99 shows 98 ${many} or fewer.`
        : mode === 'between'
          ? 'Both ends count: 100 to 200 includes 100 and 200.'
          : `Type any number, like 167 for 167 ${many} or more.`;
  const tid = props.testId ?? 'count-sheet';

  return (
    <Sheet open={props.open} onClose={props.onClose} title={`${noun} Count`} detents={['fit']} closeButton testId={tid}>
      <div class="cs">
        <div class="cs-presets" role="group" aria-label="Quick picks" data-testid={`${tid}-presets`}>
          <button type="button" class={`chip pressable cs-preset${props.value ? '' : ' is-selected'}`} aria-pressed={!props.value} onClick={() => apply(null)} data-testid={`${tid}-any`}>
            Any
          </button>
          {COUNT_PRESETS.map((p) => (
            <button
              type="button"
              key={p.min}
              class={`chip pressable cs-preset tabular${sameRange(p, props.value) ? ' is-selected' : ''}`}
              aria-pressed={sameRange(p, props.value)}
              aria-label={rangeLabel(p, props.unit, true)}
              onClick={() => apply(p)}
              data-testid={`${tid}-preset`}
              data-min={p.min}
            >
              {p.min}+
            </button>
          ))}
        </div>
        <h3 class="cs-h">Custom</h3>
        <Segmented options={MODES} value={mode} onChange={setMode} label="Custom range" class="cs-modes" />
        <div class="cs-fields" data-testid={`${tid}-fields`} data-mode={mode}>
          {mode === 'lessThan' && <span class="cs-word">Less than</span>}
          <NumberField value={a} onInput={setA} onDone={() => custom && apply(custom)} label={mode === 'between' ? 'From' : mode === 'lessThan' ? 'Less than' : 'At least'} placeholder={mode === 'lessThan' ? '99' : '100'} testId={`${tid}-a`} />
          {mode === 'between' && (
            <>
              <span class="cs-word">to</span>
              <NumberField value={b} onInput={setB} onDone={() => custom && apply(custom)} label="To" placeholder="200" testId={`${tid}-b`} />
            </>
          )}
          <span class="cs-word">{mode === 'atLeast' ? `${many} or more` : many}</span>
        </div>
        <p class={`cs-hint${custom ? ' is-ready' : ''}`} aria-live="polite" data-testid={`${tid}-hint`}>
          {hint}
        </p>
        <Button variant="filled" size="large" class="cs-apply" disabled={!custom} onClick={() => custom && apply(custom)}>
          {custom ? `Show ${rangeLabel(custom, props.unit)}` : 'Apply'}
        </Button>
        <p class="cs-note">Sources that don’t list a count are counted in the background; those still counting show “Counting…”.</p>
      </div>
    </Sheet>
  );
}
