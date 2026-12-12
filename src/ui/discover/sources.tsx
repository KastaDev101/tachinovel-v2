/**
 * A section's Sources, the way ERO › Home has them (src/ui/ero-home: its "Sources" row of cards and See All list,
 * 2026-12-11), as Preact pieces any section can use (Manhwa first, 2026-12-12; Web Novels next):
 * - SourcesRow: a titled row of source cards (icon, name, a short badge line) on the section's Browse; the header
 *   chevron opens the full list; a card opens that source's own browse.
 * - SourcesList: the full list (a count line, then one grouped list: icon, name, badge, chevron), for a pushed screen.
 * The section supplies the items, the icon drawing (`art`) and what a tap does, so the look and navigation are the
 * same everywhere while each section keeps its own data and routes.
 */
import './sources.css';
import type { ComponentChildren, VNode } from 'preact';
import { Row, Section } from '@v1/ui/components/controls.tsx';
import { DiscoverRow } from './home.tsx';

export interface SourceItem {
  id: string;
  name: string;
  /** The short line under the name: its group / tabs ("Romance", "ERO 18+ · Romance"). */
  badge?: string;
}

/** One card of the row: icon, name, badge (ERO › Home's .tn-eh-src look). */
export function SourceCard<T extends SourceItem>(props: { s: T; art: (s: T, size: number) => VNode; onOpen: (s: T) => void; testId?: string }): VNode {
  const { s } = props;
  return (
    <button type="button" class="dc-src tap tap-scale" onClick={() => props.onOpen(s)} aria-label={s.badge ? `${s.name}, ${s.badge}` : s.name} data-testid={props.testId ?? 'source-card'} data-source={s.id}>
      <span class="dc-src-ic">{props.art(s, 36)}</span>
      <b class="dc-src-name">{s.name}</b>
      <span class="dc-src-badge">{s.badge ?? ''}</span>
    </button>
  );
}

/** The Sources row on a section's Browse: hidden while empty, its header opens the full list. */
export function SourcesRow<T extends SourceItem>(props: { title?: string; sources: readonly T[] | null; art: (s: T, size: number) => VNode; onOpen: (s: T) => void; onMore: () => void; testId?: string }): VNode | null {
  const testId = props.testId ?? 'discover-sources';
  return <DiscoverRow title={props.title ?? 'Sources'} items={props.sources} testId={testId} onMore={props.onMore} render={(s) => <SourceCard key={s.id} s={s} art={props.art} onOpen={props.onOpen} testId={`${testId}-card`} />} />;
}

/**
 * The full list (Sources › See All): "N sources", one row per source (tap = its own browse), then `after` (e.g. a
 * "Manage Sources" row) and a footer. `empty` while there are none.
 */
export function SourcesList<T extends SourceItem>(props: { sources: readonly T[]; art: (s: T, size: number) => VNode; onOpen: (s: T) => void; testId?: string; empty?: ComponentChildren; after?: ComponentChildren; footer?: string }): VNode {
  const testId = props.testId ?? 'sources-list';
  const n = props.sources.length;
  return (
    <div class="grouped dc-srclist" data-testid={testId}>
      {n > 0 ? (
        <Section header={`${n} ${n === 1 ? 'source' : 'sources'}`} {...(props.footer && !props.after ? { footer: props.footer } : {})}>
          {props.sources.map((s) => (
            <Row key={s.id} title={s.name} {...(s.badge ? { subtitle: s.badge } : {})} leading={<span class="dc-srclist-ic">{props.art(s, 32)}</span>} chevron onClick={() => props.onOpen(s)} testId={`${testId}-row-${s.id}`} />
          ))}
        </Section>
      ) : (
        props.empty
      )}
      {props.after && <Section {...(props.footer ? { footer: props.footer } : {})}>{props.after}</Section>}
    </div>
  );
}
