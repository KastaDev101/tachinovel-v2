/**
 * The bottom bar of the sectioned shell: v1's floating translucent pill (.tabbar), with two rows inside it that swap
 * in place (opacity + transform only, iOS easing, 350 ms; the pill itself never moves or resizes, so nothing shifts):
 *   - the section's own tabs, led by the switcher button (the grid glyph + the section's name);
 *   - the sections (Web Novels · Manhwa · Anime · ERO · Settings), shown by the switcher, and always in Settings.
 * While the switcher is open a clear scrim over the screen closes it on a tap (no accidental taps underneath).
 */
import type { VNode } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { Icon } from '@v1/ui/components/icon.tsx';
import { haptic } from '@v1/ui/lib/gestures.ts';
import { tabBarHidden } from '@v1/ui/state/ui.ts';
import { activeSection, SECTIONS, selectSection, switcherOpen } from './sections.ts';

export interface BarTab {
  id: string;
  label: string;
  icon: string;
  active: boolean;
  badge?: number;
  /** A dot instead of a count (the Library tabs: new chapters found since the Library was last on screen). */
  dot?: boolean;
  testId: string;
  onClick: () => void;
  /** What a tab swipe onto this tab does (shell/tab-swipe.ts), when it differs from a tap (ERO's Watch). */
  select?: () => void;
}

function badgeText(n: number): string {
  return n > 99 ? '99+' : String(n);
}

function TabButton({ t, off }: { t: BarTab; off: boolean }): VNode {
  return (
    <button type="button" role="tab" aria-selected={t.active} tabIndex={off ? -1 : 0} class={`tabbar-item tap${t.active ? ' is-active' : ''}`} data-testid={t.testId} onClick={t.onClick}>
      <span class="tabbar-icon">
        <Icon name={t.icon} size={26} />
        {t.badge !== undefined && t.badge > 0 && <span class="tabbar-badge tabular">{badgeText(t.badge)}</span>}
        {t.dot && !(t.badge !== undefined && t.badge > 0) && <span class="tabbar-dot" aria-label="New chapters" data-testid={`${t.testId}-dot`} />}
      </span>
      <span class="tabbar-label">{t.label}</span>
    </button>
  );
}

/**
 * The selected pill of the tabs row: one element that slides (transform, iOS easing) to the selected tab instead of
 * each tab fading its own; a tab swipe drives it with the finger (tab-swipe.ts). Until it is placed (or if it can't
 * be measured) the tabs keep their own pills.
 */
function usePill(row: { current: HTMLDivElement | null }, pill: { current: HTMLSpanElement | null }, key: string, section: string): void {
  const last = useRef<string | null>(null);
  // data-pill, not a class: Preact owns the row's class and would drop one set here.
  const place = (animate: boolean): void => {
    const r = row.current;
    const el = pill.current;
    if (!r || !el) return;
    const btn = r.querySelector<HTMLElement>(':scope > .tabbar-item.is-active:not(.sb-switch)');
    if (!btn || btn.offsetWidth === 0) {
      delete r.dataset.pill;
      return;
    }
    if (!animate) el.style.transition = 'none';
    el.style.width = `${btn.offsetWidth}px`;
    el.style.transform = `translate3d(${btn.offsetLeft}px,0,0)`;
    r.dataset.pill = '';
    if (!animate) {
      void el.offsetWidth;
      el.style.transition = '';
    }
  };
  // A new section (or the first frame) places it at once; a new tab in the same section slides it there.
  useLayoutEffect(() => {
    place(last.current === section);
    last.current = section;
  }, [key, section]);
  // The bar's width changed (rotation, Dynamic Type): re-place without a slide. The observer's first call is skipped.
  useLayoutEffect(() => {
    const r = row.current;
    if (!r || typeof ResizeObserver === 'undefined') return;
    let first = true;
    const ro = new ResizeObserver(() => {
      if (first) first = false;
      else place(false);
    });
    ro.observe(r);
    return () => ro.disconnect();
  }, [section]);
}

export function SectionBar({ tabs }: { tabs: BarTab[] }): VNode {
  const section = activeSection.value;
  const inSettings = section === 'settings';
  const showSections = inSettings || switcherOpen.value;
  const info = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];
  const row = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  usePill(row, pill, tabs.map((t) => `${t.id}${t.active ? '*' : ''}`).join(' '), section);

  useEffect(() => {
    if (!switcherOpen.value) return;
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') switcherOpen.value = false;
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [switcherOpen.value]);

  const pick = (id: (typeof SECTIONS)[number]['id']): void => {
    if (id !== activeSection.peek()) haptic();
    selectSection(id);
  };

  return (
    <>
      {switcherOpen.value && !inSettings && <div class="sb-scrim" data-testid="section-scrim" onClick={() => (switcherOpen.value = false)} />}
      <nav class={`tabbar sb${tabBarHidden.value ? ' is-hidden' : ''}${showSections ? ' is-sections' : ''}`} aria-label="Main" data-section={section}>
        {!inSettings && (
          <div class={`sb-row sb-tabs${showSections ? ' is-off' : ''}`} role="tablist" aria-label={info?.label} aria-hidden={showSections} ref={row}>
            <span class="sb-pill" aria-hidden="true" ref={pill} />
            <button
              type="button"
              class="tabbar-item sb-switch tap"
              aria-label={`Sections (now ${info?.label ?? ''})`}
              aria-expanded={switcherOpen.value}
              tabIndex={showSections ? -1 : 0}
              data-testid="section-switcher"
              onClick={() => {
                haptic();
                switcherOpen.value = true;
              }}
            >
              <span class="tabbar-icon">
                <Icon name={info?.icon ?? 'square.grid.2x2.fill'} size={26} />
              </span>
              <span class="tabbar-label">{info?.short}</span>
            </button>
            {tabs.map((t) => (
              <TabButton t={t} off={showSections} key={t.id} />
            ))}
          </div>
        )}
        <div class={`sb-row sb-sections${showSections ? '' : ' is-off'}`} role="tablist" aria-label="Sections" aria-hidden={!showSections}>
          {SECTIONS.map((s) => (
            <TabButton
              key={s.id}
              off={!showSections}
              t={{ id: s.id, label: s.label, icon: s.icon, active: s.id === section, testId: `section-${s.id}`, onClick: () => pick(s.id) }}
            />
          ))}
        </div>
      </nav>
    </>
  );
}
