/**
 * Settings › Manhwa / Settings › Anime › Update Checks: the background check for new chapters / episodes (the core's
 * src/core/updates/section-updates.ts, run by the same background task as Web Novels' check) and its notification.
 * Compiled into ui-manga-more.js and ui-anime-more.js (tools/ui-chunk.ts). Hidden when the core has no such setting
 * (an older core, the store flavor).
 */
import type { VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Section, SelectRow, SwitchRow } from '@v1/ui/components/controls.tsx';
import { errorToast } from '@v1/ui/state/toast.ts';
import { callCore } from '../capacitor-client.ts';

export interface UpdateCheckSettings {
  enabled: boolean;
  intervalHours: number;
  wifiOnly: boolean;
  ongoingOnly: boolean;
}

/** The core's steps (UPDATE_INTERVALS_H): 4 h is Web Novels' own background pacing, the shortest iOS is asked for. */
export const UPDATE_INTERVAL_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '4', label: 'Every 4 Hours' },
  { value: '6', label: 'Every 6 Hours' },
  { value: '12', label: 'Every 12 Hours' },
  { value: '24', label: 'Daily' },
  { value: '48', label: 'Every 2 Days' },
  { value: '168', label: 'Weekly' },
];

export function UpdateChecksSection(props: { section: 'manga' | 'anime'; testPrefix: string }): VNode | null {
  const [s, setS] = useState<UpdateCheckSettings | null>(null);
  const manga = props.section === 'manga';
  useEffect(() => {
    let live = true;
    callCore<UpdateCheckSettings>('updates.sections.get', { section: props.section })
      .then((v) => live && setS(v))
      .catch(() => live && setS(null));
    return () => {
      live = false;
    };
  }, [props.section]);
  if (!s) return null;
  const patch = (p: Partial<UpdateCheckSettings>): void => {
    const before = s;
    setS({ ...s, ...p });
    callCore<UpdateCheckSettings>('updates.sections.set', { section: props.section, settings: p })
      .then(setS)
      .catch(() => {
        setS(before);
        errorToast('Couldn’t save the setting');
      });
  };
  const what = manga ? 'chapters' : 'episodes';
  return (
    <Section
      header="Update Checks"
      footer={`Checks your library for new ${what} while the app is closed and sends one notification with the total. iOS picks the exact times; sources that are off are skipped. Pull down on ${manga ? 'Updates' : 'New Episodes'} to check now.`}
    >
      <SwitchRow title="Check in the Background" checked={s.enabled} onChange={(v) => patch({ enabled: v })} testId={`${props.testPrefix}-upd-enabled`} />
      {s.enabled && (
        <>
          <SelectRow title="How Often" value={String(s.intervalHours)} options={[...UPDATE_INTERVAL_OPTIONS]} onChange={(v) => patch({ intervalHours: Number(v) })} testId={`${props.testPrefix}-upd-interval`} />
          <SwitchRow title="Only on Wi-Fi" checked={s.wifiOnly} onChange={(v) => patch({ wifiOnly: v })} testId={`${props.testPrefix}-upd-wifi`} />
        </>
      )}
      <SwitchRow
        title={manga ? 'Only Ongoing Series' : 'Only Airing Shows'}
        subtitle={manga ? 'Skips series marked completed' : 'Skips finished shows'}
        checked={s.ongoingOnly}
        onChange={(v) => patch({ ongoingOnly: v })}
        testId={`${props.testPrefix}-upd-ongoing`}
      />
    </Section>
  );
}
