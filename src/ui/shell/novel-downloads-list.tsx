/**
 * Web Novels › Downloads lists the novels with chapters on this iPhone ("On This iPhone", like Manhwa's Downloads tab):
 * each row says how many chapters are saved and opens the novel, where they can be read offline or deleted. v1's
 * Downloads page only showed the total size, so a download never appeared by name. Found by the whole-app flow test
 * (tests/shell/app-flows.shell.ts, docs/qa/2026-12-11/BUTTONS.md). v1's page renders it through
 * `globalThis.__TN_NOVEL_DOWNLOADS__` (tools/v1-novel-downloads.ts). The counts are the core's own (`library.list`
 * downloadedCount), reloaded when a download finishes, when the library changes and when the tab is shown.
 */
import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { LibraryEntry } from '@v1/shared/contracts/domain.ts';
import { bridge } from '@v1/ui/bridge/client.ts';
import { Row, Section } from '@v1/ui/components/controls.tsx';
import { Cover } from '@v1/ui/components/cover.tsx';
import { activeTab, openNovel } from '@v1/ui/state/nav.ts';
import { library } from '@v1/ui/state/store.ts';
import { chaptersLabel, downloadedNovels } from './novel-downloads-rule.ts';

function NovelDownloadsList(): VNode | null {
  const [list, setList] = useState<LibraryEntry[]>(() => downloadedNovels(library.peek()));
  const libraryNow = library.value;
  const tab = activeTab.value;
  useEffect(() => {
    let alive = true;
    const load = (): void =>
      void bridge()
        .call('library.list')
        .then((l) => alive && setList(downloadedNovels(l)))
        .catch(() => undefined);
    load();
    const off = bridge().on('downloads.progress', (p) => {
      if (p.finished) load();
    });
    return () => {
      alive = false;
      off();
    };
  }, [libraryNow, tab]);
  if (list.length === 0) return null;
  return (
    <Section header="On This iPhone" footer="Tap a novel to read its downloaded chapters offline or delete them.">
      {list.map((e) => (
        <Row
          key={e.key}
          title={e.name}
          subtitle={chaptersLabel(e.downloadedCount)}
          leading={<Cover src={e.cover} pluginId={e.pluginId} title={e.name} class="tn-novel-dl-cover" />}
          chevron
          onClick={() => openNovel(e)}
          testId="novel-dl-series"
        />
      ))}
    </Section>
  );
}

declare global {
  var __TN_NOVEL_DOWNLOADS__: (() => VNode) | undefined;
}

/** Once at shell start. */
export function installNovelDownloadsList(): void {
  globalThis.__TN_NOVEL_DOWNLOADS__ ??= () => <NovelDownloadsList />;
}
