/**
 * The count filter's line above a grid (count-filter.ts): "Chapters ▾" to pick a range; once picked, its chip (tap:
 * change it, ✕: clear it) and how many are still being counted or couldn't be counted. Compiled with the sheet
 * (count-sheet.tsx) into the scripts that show them.
 */
import './count-bar.css';
import type { VNode } from 'preact';
import { Icon } from '@v1/ui/components/icon.tsx';
import { rangeLabel, type CountRange, type CountUnit } from './count-filter.ts';

/** The line above the results: "Chapters ▾" with no range; the range's chip (tap: edit, ✕: clear) and its status. */
export function CountBar(props: { view: { range: CountRange | null; counting: number; failed: number }; unit: CountUnit; onEdit: () => void; onClear: () => void; testId: string; hideIdle?: boolean }): VNode | null {
  const { range, counting, failed } = props.view;
  const noun = props.unit === 'ch' ? 'Chapters' : 'Episodes';
  if (!range)
    return props.hideIdle ? null : (
      <div class="cf-bar" data-testid={props.testId}>
        <button type="button" class="cf-pick tap tap-dim" onClick={props.onEdit} aria-label={`Filter by ${noun.toLowerCase()} count`} data-testid={`${props.testId}-pick`}>
          <Icon name="number" size={14} />
          {noun}
          <Icon name="chevron.down" size={12} />
        </button>
      </div>
    );
  const long = rangeLabel(range, props.unit, true);
  return (
    <div class="cf-bar" data-testid={props.testId} data-range={`${range.min ?? ''}-${range.max ?? ''}`}>
      <span class="cf-chip">
        <button type="button" class="cf-chip-t tap tap-dim" onClick={props.onEdit} aria-label={`${noun}: ${long}. Change`} data-testid={`${props.testId}-chip`}>
          <Icon name="number" size={13} />
          <span class="tabular">{rangeLabel(range, props.unit)}</span>
        </button>
        <button type="button" class="cf-chip-x tap tap-dim" onClick={props.onClear} aria-label={`Clear the ${noun.toLowerCase()} filter`} data-testid={`${props.testId}-clear`}>
          <Icon name="xmark.circle.fill" size={18} />
        </button>
      </span>
      <span class="cf-status tabular" aria-live="polite" data-testid={`${props.testId}-status`}>
        {counting > 0 ? `Counting ${counting}…` : failed > 0 ? `${failed} couldn’t be counted` : ''}
      </span>
    </div>
  );
}
