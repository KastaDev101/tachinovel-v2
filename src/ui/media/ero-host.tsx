/**
 * The ERO section's panes inside the sectioned shell (ero-section.ts builds what is in them). Each tab's pane is
 * built the first time it shows and then kept (scroll and state stay); Saved and Recent rebuild when what they list
 * changed while they were hidden, Downloads every time it comes back (its list moves on its own).
 */
import type { VNode } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { pushV2 } from '../shell/routes.tsx';
import type { BarTab } from '../shell/section-bar.tsx';
import { eroReselect, eroTab, selectEroTab, swipePeek, type EroTab } from '../shell/sections.ts';
import { buildEmbedded, buildEroHome, buildEroWatch, ensureEroSymbols, eroHomeParked, eroHomeShown, onGalleryStateChange, setEroPrivacy } from './ero-section.ts';
import { openForYouWatch } from './media-ui.ts';

const TABS: { id: EroTab; label: string; icon: string }[] = [
  { id: 'home', label: 'Home', icon: 'flame.fill' },
  { id: 'saved', label: 'Saved', icon: 'bookmark.fill' },
  { id: 'downloads', label: 'Downloads', icon: 'arrow.down.circle.fill' },
  { id: 'recent', label: 'History', icon: 'clock.fill' },
  { id: 'watch', label: 'Watch', icon: 'play.rectangle.fill' },
];

/**
 * The ERO bar's tabs. Watch also starts my For You feed on a tap (every source, ranked by my likes; its pane holds the
 * other feeds, All Videos among them).
 */
export function eroBarTabs(): BarTab[] {
  const tab = eroTab.value;
  return TABS.map((t) => ({
    id: t.id,
    label: t.label,
    icon: t.icon,
    active: t.id === tab,
    testId: `ero-tab-${t.id}`,
    onClick: () => {
      selectEroTab(t.id);
      if (t.id === 'watch') openForYouWatch();
    },
    // A tab swipe onto Watch shows its pane (the feeds) without starting a feed.
    select: () => selectEroTab(t.id),
  }));
}

export function EroSection({ active }: { active: boolean }): VNode {
  const tab = eroTab.value;
  const panes = useRef(new Map<EroTab, HTMLElement>());
  const built = useRef(new Set<EroTab>());
  const dirty = useRef(new Set<EroTab>());
  const lastShown = useRef<EroTab | null>(null);

  const build = (t: EroTab, host: HTMLElement): void => {
    built.current.add(t);
    if (t === 'home') host.append(buildEroHome(() => pushV2({ name: 'settingsEro' })));
    else if (t === 'watch') host.append(buildEroWatch());
    else buildEmbedded(t, host);
    dirty.current.delete(t);
  };

  useEffect(() => {
    ensureEroSymbols();
    onGalleryStateChange(() => {
      dirty.current.add('saved');
      dirty.current.add('recent');
    });
  }, []);

  useEffect(() => setEroPrivacy(active), [active]);
  useEffect(() => () => setEroPrivacy(false), []);

  // Build (or rebuild) the pane of the tab that shows. Saved, Downloads and Recent (a few DOM nodes and skeletons) are
  // built in a layout effect: in the same frame as the tap, their core calls out at once instead of after the next
  // paint (docs/perf/2026-12-11/LEDGER.md). Home and Watch are heavier: built after the paint, so the tab switch itself
  // shows first.
  const show = (light: boolean): void => {
    if (!active) {
      lastShown.current = null;
      return;
    }
    const embedded = tab === 'saved' || tab === 'downloads' || tab === 'recent';
    if (embedded !== light) return;
    const host = panes.current.get(tab);
    if (!host) return;
    const cameBack = lastShown.current !== tab;
    lastShown.current = tab;
    if (!built.current.has(tab)) {
      build(tab, host);
      return;
    }
    if (tab === 'home' && cameBack) eroHomeShown(host.querySelector<HTMLElement>('[data-testid="screen-ero"]'));
    if (embedded && cameBack && (tab === 'downloads' || dirty.current.has(tab))) {
      dirty.current.delete(tab);
      buildEmbedded(tab, host);
    }
  };
  useLayoutEffect(() => show(true), [tab, active]);
  useEffect(() => show(false), [tab, active]);

  // The Home is heavy (thousands of grid nodes and pictures): while another tab or section is in front its content
  // leaves the page, and it comes back whole (same scroll place) in the frame it shows again or a swipe reaches it.
  const homeScreen = (): HTMLElement | null => panes.current.get('home')?.querySelector<HTMLElement>('[data-testid="screen-ero"]') ?? null;
  const peekNow = swipePeek.value;
  useLayoutEffect(() => {
    eroHomeParked(homeScreen(), !(active && (tab === 'home' || peekNow.includes('home'))));
  }, [tab, active, peekNow]);

  // A tab swipe's neighbour (shell/tab-swipe.ts) is built when the swipe starts, so it slides in with its content.
  const peek = swipePeek.value;
  useEffect(() => {
    if (!active) return;
    for (const t of TABS) {
      const host = panes.current.get(t.id);
      if (host && peek.includes(t.id) && !built.current.has(t.id)) build(t.id, host);
    }
  }, [peek, active]);

  // Tapping the shown tab again: back to the top.
  useEffect(() => {
    let first = true;
    return eroReselect.subscribe((r) => {
      if (first) {
        first = false;
        return;
      }
      const host = panes.current.get(r.tab);
      host?.querySelector<HTMLElement>('.screen-scroll, .tn-v .body')?.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }, []);

  return (
    <>
      {TABS.map((t) => (
        <div
          key={t.id}
          class={`tab-pane tn-ero-pane${active && t.id === tab ? ' is-active' : ''}`}
          data-tab={`ero-${t.id}`}
          inert={!active || t.id !== tab}
          ref={(el) => {
            if (el) panes.current.set(t.id, el);
          }}
        />
      ))}
    </>
  );
}
