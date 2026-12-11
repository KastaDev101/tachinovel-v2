/**
 * Settings › Library › Updates for Web Novels (v1's page, patched by tools/v1-tabs.ts to render this through
 * `globalThis.__TN_NOVEL_UPDATES__`): v1's "check on launch" switch, plus the background check the Manhwa and Anime
 * sections have (Check in the Background, How Often, Only on Wi-Fi). The core keeps them in novels/update-settings.json
 * (src/core/updates/section-updates.ts): updates.backgroundCheck runs v1's whole-library check only when on and due,
 * updates.refreshPlan tells BackgroundRefresh.swift when to ask iOS for the next run, and the file is in backups
 * (the `app` section). Without that core (an older one), only the launch switch shows, with v1's footer.
 */
import type { ComponentType, VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Section, SelectRow, SwitchRow } from '@v1/ui/components/controls.tsx';
import { errorToast } from '@v1/ui/state/toast.ts';
import { callCore } from '../capacitor-client.ts';
import type { UpdateCheckSettings } from './update-checks.tsx';
import { novelUpdatesFooter, UPDATE_INTERVAL_OPTIONS } from './update-intervals.ts';

export interface NovelUpdatesProps {
  /** v1's settings.library.updateOnOpen and its setter. */
  launch: boolean;
  onLaunch: (v: boolean) => void;
}

export function NovelUpdatesSection(props: NovelUpdatesProps): VNode {
  const [s, setS] = useState<UpdateCheckSettings | null>(null);
  useEffect(() => {
    let live = true;
    callCore<UpdateCheckSettings>('updates.sections.get', { section: 'novels' })
      .then((v) => live && setS(v))
      .catch(() => live && setS(null));
    return () => {
      live = false;
    };
  }, []);
  const patch = (p: Partial<UpdateCheckSettings>): void => {
    if (!s) return;
    const before = s;
    setS({ ...s, ...p });
    callCore<UpdateCheckSettings>('updates.sections.set', { section: 'novels', settings: p })
      .then(setS)
      .catch(() => {
        setS(before);
        errorToast('Couldn’t save the setting');
      });
  };
  return (
    <Section header="Updates" footer={novelUpdatesFooter(s)}>
      <SwitchRow title="Check for Updates on Launch" checked={props.launch} onChange={props.onLaunch} />
      {s && <SwitchRow title="Check in the Background" checked={s.enabled} onChange={(v) => patch({ enabled: v })} testId="novel-upd-enabled" />}
      {s?.enabled && (
        <>
          <SelectRow title="How Often" value={String(s.intervalHours)} options={[...UPDATE_INTERVAL_OPTIONS]} onChange={(v) => patch({ intervalHours: Number(v) })} testId="novel-upd-interval" />
          <SwitchRow title="Only on Wi-Fi" checked={s.wifiOnly} onChange={(v) => patch({ wifiOnly: v })} testId="novel-upd-wifi" />
        </>
      )}
    </Section>
  );
}

// Global read by v1 code patched in by tools/v1-tabs.ts.
declare global {
  var __TN_NOVEL_UPDATES__: ComponentType<NovelUpdatesProps> | undefined;
}

export function installNovelUpdates(): void {
  globalThis.__TN_NOVEL_UPDATES__ = NovelUpdatesSection;
}
