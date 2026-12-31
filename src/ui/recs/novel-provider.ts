/**
 * Web Novels' side of Top Rated and More Like This: the sources Browse's rows use (in your languages, pinned and
 * recently used first; machine-translation ones left out while Hide Machine-Translated Sources is on), v1's per-source
 * search (`quiet`: matching in the background doesn't mark a source used, tools/v1-recs.ts), the library, reading
 * history, the novel page and v1's global search.
 */
import { bridge } from '@v1/ui/bridge/client.ts';
import { openNovel, push } from '@v1/ui/state/nav.ts';
import { library, settings, sources } from '@v1/ui/state/store.ts';
import { discoverySources, hidesMachineTranslated } from '../novels/discovery.ts';
import { orderedSources } from '../novels/sources.tsx';
import type { Listing, RecsProvider, SourceRef } from './types.ts';

const SEARCH_TIMEOUT_MS = 30_000;
const HISTORY = 300;

export const novelProvider: RecsProvider = {
  kind: 'novel',
  sources(): SourceRef[] {
    const s = settings.value;
    return discoverySources(orderedSources(sources.value, s.languages), hidesMachineTranslated(s)).map((x) => ({ id: x.id, name: x.name }));
  },
  sourceName(id) {
    return sources.peek().find((s) => s.id === id)?.name ?? id;
  },
  async search(sourceId, query) {
    // quiet: not "using" the source (tools/v1-recs.ts core patch); the bridge's method type doesn't name it.
    const args = { pluginId: sourceId, query, page: 1, quiet: true } as { pluginId: string; query: string; page: number };
    const page = await bridge().call('browse.search', args, { timeoutMs: SEARCH_TIMEOUT_MS });
    return page.items.map((it) => ({ sourceId: it.pluginId, key: it.path, title: it.name, ...(it.cover ? { cover: it.cover } : {}) }));
  },
  library() {
    return library.value.map((e) => ({ sourceId: e.pluginId, key: e.path, title: e.name, ...(e.cover ? { cover: e.cover } : {}) }));
  },
  async reads() {
    const out: Listing[] = library.peek()
      .filter((e) => e.lastReadAt !== undefined)
      .map((e) => ({ sourceId: e.pluginId, key: e.path, title: e.name }));
    const history = await bridge().call('history.list', { limit: HISTORY }).catch(() => []);
    for (const h of history) out.push({ sourceId: h.pluginId, key: h.path, title: h.novelName });
    return out;
  },
  open(hit) {
    openNovel({ pluginId: hit.sourceId, path: hit.key, name: hit.title, ...(hit.cover ? { cover: hit.cover } : {}) });
  },
  searchAll(query) {
    push({ name: 'globalSearch', query });
  },
};
