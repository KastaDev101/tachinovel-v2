/** Small pieces the Manhwa screens share. */
import type { VNode } from 'preact';
import { useCallback, useEffect, useRef, useState, type Inputs } from 'preact/hooks';
import { toUiError, type UiError } from '@v1/ui/bridge/client.ts';
import { Icon } from '@v1/ui/components/icon.tsx';
import { mangaReselect, type MangaTab } from '../shell/sections.ts';
import { sourceAvatar } from '../shell/source-avatar.ts';
import { mangaDemo } from './data.ts';

export interface Async<T> {
  status: 'loading' | 'ready' | 'error';
  data: T | null;
  error: UiError | null;
  reload: () => Promise<void>;
}

/** Runs `load` (again when `deps` change); keeps the last data while reloading. Stale answers are dropped. */
export function useAsync<T>(load: () => Promise<T>, deps: Inputs): Async<T> {
  const [state, setState] = useState<{ status: Async<T>['status']; data: T | null; error: UiError | null }>({ status: 'loading', data: null, error: null });
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    setState((s) => ({ ...s, status: 'loading' }));
    try {
      const data = await load();
      if (n === seq.current) setState({ status: 'ready', data, error: null });
    } catch (err) {
      if (n === seq.current) setState((s) => ({ status: 'error', data: s.data, error: toUiError(err) }));
    }
  }, deps);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { ...state, reload };
}

/** Scrolls `scroller` to the top when the Manhwa tab `tab` is tapped again. */
export function useMangaReselect(tab: MangaTab, scroller: { current: HTMLElement | null }): void {
  useEffect(() => {
    let first = true;
    return mangaReselect.subscribe((r) => {
      if (first) {
        first = false;
        return;
      }
      if (r.tab === tab) scroller.current?.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }, [tab]);
}

/** "Demo" note while the core has no manga engine (fake sources, generated pages). */
export function DemoNote(): VNode | null {
  if (!mangaDemo.value) return null;
  return (
    <p class="mg-demo" data-testid="manga-demo-note">
      <Icon name="info.circle" size={14} />
      Demo sources: generated pages, no site is contacted.
    </p>
  );
}

export function languageLabel(lang: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(lang) ?? lang;
  } catch {
    return lang;
  }
}

/**
 * A source's icon in an app-icon squircle: its picture (the icon packed into the app file, else the source's own icon
 * URL), or its initial on a colour of its own when there is none or the picture fails to load.
 */
export function SourceBadge({ name, icon, size = 42 }: { name: string; icon?: string | undefined; size?: number }): VNode {
  const [failed, setFailed] = useState<string | null>(null);
  const { pic, letter, hue } = sourceAvatar(name, icon, failed);
  return (
    <span class={`mg-srcicon${pic ? ' has-img' : ''}`} style={{ width: `${size}px`, height: `${size}px`, background: pic ? undefined : `hsl(${hue},55%,48%)` }} aria-hidden="true" data-testid="source-badge">
      {pic ? <img src={pic} alt="" decoding="async" onError={() => setFailed(pic)} /> : <span>{letter}</span>}
    </span>
  );
}

export function NsfwMark(): VNode {
  return (
    <span class="mg-nsfw" aria-label="Spicy">
      Spicy
    </span>
  );
}
