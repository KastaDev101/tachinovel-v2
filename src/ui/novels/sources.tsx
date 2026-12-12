/**
 * Web Novels' Sources, like ERO › Home's and Manhwa's (owner, 2026-12-12): Browse has a "Sources" row of cards whose
 * header opens this list of every source in your languages; a card or a row opens that source on its own (v1's
 * source screen: Popular / Latest, search, filters, In Library marks). Long-press a card or row for Latest, Filters,
 * Settings, Pin and Open in Safari (v1's Browse menu). Installing and removing sources stays in Extensions
 * (Settings › Extensions, v1's ExtensionsPanel), one tap away from both. Shared pieces: src/ui/discover/sources.tsx.
 */
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { SourceInfo } from '@v1/shared/contracts/domain.ts';
import { bridge } from '@v1/ui/bridge/client.ts';
import { BarButton, Row } from '@v1/ui/components/controls.tsx';
import { EmptyState } from '@v1/ui/components/feedback.tsx';
import { useNow } from '@v1/ui/components/hooks.ts';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { relativeTime } from '@v1/ui/lib/format.ts';
import { attachLongPress } from '@v1/ui/lib/gestures.ts';
import { browsableSources, inLanguages, languageName, sourceHealth, type SourceHealth } from '@v1/ui/screens/browse.tsx';
import { actionSheet, openInSafari } from '@v1/ui/state/actions.ts';
import { push } from '@v1/ui/state/nav.ts';
import { reloadSources, settings, sources } from '@v1/ui/state/store.ts';
import { SourceCard, SourcesList, type SourceItem } from '../discover/sources.tsx';
import { DiscoverRow } from '../discover/home.tsx';
import { pushV2 } from '../shell/routes.tsx';
import { sourceAvatar } from '../shell/source-avatar.ts';
import { v1Browse } from './browse-v1.ts';

/** English first, then by English name (v1's Browse order). */
function compareLanguages(a: string, b: string): number {
  const x = languageName(a);
  const y = languageName(b);
  return x === 'English' ? (y === 'English' ? 0 : -1) : y === 'English' ? 1 : x.localeCompare(y);
}

/** The sources Browse shows (on, in your languages): pinned first, then the most recently used, then by language and name. */
export function orderedSources(all: readonly SourceInfo[], languages: readonly string[]): SourceInfo[] {
  return browsableSources(all, languages).sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0) || compareLanguages(a.lang, b.lang) || a.name.localeCompare(b.name),
  );
}

/** "Used 2h ago", "Used yesterday". */
function usedLabel(ts: number, now: number): string {
  const rel = relativeTime(ts, now);
  return `Used ${rel === 'Just now' || rel === 'Yesterday' ? rel.toLowerCase() : rel}`;
}

/** "royalroad.com" from a source's site address (null when it isn't one). */
function siteHost(site: string): string | null {
  try {
    return new URL(site).hostname.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

/**
 * The line under a source's name: a failed last load first, then Pinned / its language (when you read several) / when
 * you last used it; with none of those, its site ("royalroad.com"), never a bare "Unknown".
 */
export function sourceBadge(s: SourceInfo, now: number, multi: boolean, health: ReadonlyMap<string, SourceHealth>): string {
  if (health.get(s.id)?.ok === false) return 'Couldn’t load';
  const lang = languageName(s.lang);
  const parts: string[] = [];
  if (s.pinned) parts.push('Pinned');
  if (multi && lang !== 'Unknown') parts.push(lang);
  if (s.lastUsedAt !== undefined) parts.push(usedLabel(s.lastUsedAt, now));
  return parts.length > 0 ? parts.join(' · ') : (siteHost(s.site) ?? lang);
}

type Item = SourceItem & { src: SourceInfo };

function useItems(): Item[] {
  const languages = settings.value.languages;
  const health = sourceHealth.value;
  const now = useNow();
  return orderedSources(sources.value, languages).map((s) => ({ id: s.id, name: s.name, badge: sourceBadge(s, now, languages.length > 1, health), src: s }));
}

/** A source's avatar, the way Manhwa and Anime draw theirs: its icon, else its initial on a colour of its own. */
function NovelSourceAvatar({ name, icon, size }: { name: string; icon: string | undefined; size: number }): VNode {
  const [failed, setFailed] = useState<string | null>(null);
  const { pic, letter, hue } = sourceAvatar(name, icon, failed);
  return (
    <span class={`tn-nv-srcicon${pic ? ' has-img' : ''}`} style={{ width: `${size}px`, height: `${size}px`, background: pic ? undefined : `hsl(${hue},55%,48%)` }} aria-hidden="true" data-testid="novel-source-avatar">
      {pic ? <img src={pic} alt="" decoding="async" onError={() => setFailed(pic)} /> : <span>{letter}</span>}
    </span>
  );
}

const art = (s: Item, size: number): VNode => <NovelSourceAvatar name={s.name} icon={s.src.iconUrl} size={size} />;
/**
 * Open a source's own browse. Its first list marks it used in the core; the UI's source list only reloads on launch or
 * pull, so the mark is mirrored here once the screen has slid in (the row then shows it first, "Used just now").
 */
export function openSource(s: { id: string }): void {
  push({ name: 'source', pluginId: s.id });
  window.setTimeout(() => {
    const at = Date.now();
    sources.value = sources.value.map((x) => (x.id === s.id ? { ...x, lastUsedAt: at } : x));
  }, 450);
}
export const openExtensions = (): void => push({ name: 'settings', page: 'sources' });

async function togglePin(s: SourceInfo): Promise<void> {
  sources.value = sources.value.map((x) => (x.id === s.id ? { ...x, pinned: !s.pinned } : x));
  try {
    sources.value = await bridge().call('sources.setPinned', { id: s.id, pinned: !s.pinned });
  } catch {
    void reloadSources();
  }
}

/** Long-press menu of a source (v1's Browse menu): Latest, Filters, Settings, Pin, Open in Safari, and why it last failed. */
export async function sourceMenu(s: SourceInfo): Promise<void> {
  const h = sourceHealth.peek().get(s.id);
  const actions = [
    { title: 'Latest' },
    ...(s.hasFilters ? [{ title: 'Filters' }] : []),
    ...(s.hasSettings ? [{ title: 'Settings' }] : []),
    { title: s.pinned ? 'Unpin' : 'Pin' },
    { title: 'Open in Safari' },
  ];
  const i = await actionSheet({
    title: s.name,
    ...(h && !h.ok ? { message: `Last load failed ${relativeTime(h.at, Date.now()).toLowerCase()}: ${h.error ?? 'unknown error'}` } : {}),
    actions,
  });
  const t = actions[i]?.title;
  if (t === 'Latest') push({ name: 'source', pluginId: s.id, mode: 'latest' });
  else if (t === 'Filters') push({ name: 'source', pluginId: s.id, openFilters: true });
  else if (t === 'Settings') push({ name: 'sourceSettings', pluginId: s.id });
  else if (t === 'Pin' || t === 'Unpin') void togglePin(s);
  else if (t === 'Open in Safari') openInSafari(s.site);
}

/** Long-press on every `[data-source]` inside the element. */
function useSourceMenu(): (el: HTMLElement | null) => void {
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  return (el) => {
    stop.current?.();
    stop.current = el
      ? attachLongPress(el, '[data-source]', (t) => {
          const s = sources.peek().find((x) => x.id === t.dataset['source']);
          if (s) void sourceMenu(s);
        })
      : null;
  };
}

type Card = Item | { id: '+add'; name: string };

/** The "Get More Sources" card at the end of the row (ERO's Add Source card): opens Extensions. */
function AddCard(): VNode {
  return (
    <button type="button" class="dc-src is-add tap tap-scale" onClick={openExtensions} aria-label="Get more sources, in Extensions" data-testid="novel-browse-add-source">
      <span class="dc-src-ic tn-nv-add-ic">
        <Icon name="plus" size={20} />
      </span>
      <b class="dc-src-name">Get Sources</b>
      <span class="dc-src-badge">Extensions</span>
    </button>
  );
}

/**
 * The Sources row on Browse: one card per source (`source-<id>`, the test id v1's rows had), then Get Sources; the
 * header opens the full list.
 */
export function NovelSourcesRow(): VNode | null {
  const items = useItems();
  const ref = useSourceMenu();
  if (items.length === 0) return null;
  const cards: Card[] = [...items, { id: '+add', name: 'Get Sources' }];
  return (
    <div ref={ref}>
      <DiscoverRow
        title="Sources"
        items={cards}
        testId="novel-browse-sources"
        onMore={() => pushV2({ name: 'novelSources' })}
        render={(c) => ('src' in c ? <SourceCard key={c.id} s={c} art={art} onOpen={openSource} testId={`source-${c.id}`} /> : <AddCard key={c.id} />)}
      />
    </div>
  );
}

/** Web Novels › Browse › Sources (See All). */
export function NovelSourcesScreen(): VNode {
  const items = useItems();
  const ref = useSourceMenu();
  const [langOpen, setLangOpen] = useState(false);
  const all = sources.value;
  const languages = settings.value.languages;
  const disabled = all.filter((s) => !s.enabled).length;
  const otherLang = all.filter((s) => s.enabled && !inLanguages(s.lang, languages)).length;
  const v1 = v1Browse();
  return (
    <Screen title="Sources" back testId="screen-novel-sources" right={<BarButton icon="translate" label="Languages" onClick={() => setLangOpen(true)} testId="novel-sources-languages" />} onRefresh={reloadSources}>
      <div ref={ref}>
        <SourcesList
          sources={items}
          art={art}
          onOpen={openSource}
          testId="novel-sources"
          empty={
            <EmptyState
              icon="puzzlepiece.extension"
              title="No Sources"
              message={otherLang > 0 ? `None of your sources are in ${languages.map(languageName).join(' or ')}. Change Languages, or add sources in Extensions.` : 'Add sources in Extensions: a plugin repository or a pasted plugin.'}
              action={{ label: 'Open Extensions', onClick: openExtensions }}
              testId="novel-sources-empty"
            />
          }
          after={<Row title="Manage Extensions…" tint onClick={openExtensions} testId="novel-sources-extensions" />}
          footer="Tap a source to browse just that source; hold it for Latest, Filters, Pin and Open in Safari. Adding, updating and turning sources off is in Extensions."
        />
      </div>
      {(disabled > 0 || otherLang > 0) && (
        <p class="list-footnote" data-testid="novel-sources-footnote">
          {disabled > 0 && (
            <span class="footnote-line">
              {disabled} {disabled === 1 ? 'source is' : 'sources are'} off ·{' '}
              <button type="button" class="link-btn tap tap-dim" onClick={openExtensions}>
                Manage
              </button>
            </span>
          )}
          {otherLang > 0 && (
            <span class="footnote-line">
              {otherLang} in other languages ·{' '}
              <button type="button" class="link-btn tap tap-dim" onClick={() => setLangOpen(true)}>
                Languages
              </button>
            </span>
          )}
        </p>
      )}
      <div class="list-bottom-pad" />
      {v1 && <v1.LanguageSheet open={langOpen} onClose={() => setLangOpen(false)} />}
    </Screen>
  );
}
