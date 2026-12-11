/**
 * A scrolling row of source-group chips (one picked): Settings › Manhwa › Sources' segments (All · General · Romance ·
 * Manga · ERO · Candidates) and the search screen's groups. Six labels do not fit a segmented control on a phone, so
 * this scrolls sideways instead. Browse itself has the pinned group pills (browse.tsx, layout C).
 */
import type { VNode } from 'preact';
import { GROUP_LABEL, type SourceGroup } from './source-groups.ts';

export function GroupChips<T extends SourceGroup>(props: { groups: readonly T[]; value: T; onChange: (g: T) => void; label: string; testId: string }): VNode {
  return (
    <div class="mg-group-chips hscroll" role="tablist" aria-label={props.label} data-testid={props.testId} data-group={props.value}>
      {props.groups.map((g) => (
        <button
          type="button"
          key={g}
          role="tab"
          aria-selected={g === props.value}
          class={`chip pressable mg-group-chip${g === props.value ? ' is-selected' : ''}`}
          onClick={() => g !== props.value && props.onChange(g)}
          data-group={g}
        >
          {GROUP_LABEL[g]}
        </button>
      ))}
    </div>
  );
}
