/**
 * Settings › Manhwa / Settings › Anime › Update Checks: the background check for new chapters / episodes (the core's
 * src/core/updates/section-updates.ts, run by the same background task as Web Novels' check) and its notification.
 * Compiled into ui-manga-more.js and ui-anime-more.js (tools/ui-chunk.ts). Hidden when the core has no such setting
 * (an older core, the store flavor).
 */
import type { VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { CheckRow, Section, SelectRow, SwitchRow } from '@v1/ui/components/controls.tsx';
import { errorToast } from '@v1/ui/state/toast.ts';
import { callCore } from '../capacitor-client.ts';
import { UPDATE_INTERVAL_OPTIONS } from './update-intervals.ts';

export interface UpdateCheckSettings {
  enabled: boolean;
  intervalHours: number;
  wifiOnly: boolean;
  ongoingOnly: boolean;
  /** Older cores lack these three (then their rows are hidden). */
  skipUnstarted?: boolean;
  skipUnread?: boolean;
  /** Manhwa category ids never checked ('' = Default). */
  skipCategories?: string[];
}


/** `categories`: Manhwa's (Default is added here), for Skip Categories; Anime's lists have their own switch. */
export function UpdateChecksSection(props: { section: 'manga' | 'anime'; testPrefix: string; categories?: readonly { id: string; name: string }[] }): VNode | null {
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
  const skipCats = s.skipCategories ?? [];
  const cats = props.categories ? [{ id: '', name: 'Default' }, ...props.categories] : [];
  const toggleCat = (id: string): void => patch({ skipCategories: skipCats.includes(id) ? skipCats.filter((c) => c !== id) : [...skipCats, id] });
  return (
    <>
    <Section
      header="Update Checks"
      footer={`Checks your library for new ${what} while the app is closed and sends one notification with the total (it arrives quietly in Notification Center unless banners are on in iOS Settings › Notifications › TachiNovel). iOS picks the exact times; sources that are off are skipped${manga ? '' : ', and so are lists with Check for New Episodes off (Anime › More › Lists)'}. Pull down in the Library to check now.`}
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
      {s.skipUnstarted !== undefined && (
        <SwitchRow
          title={manga ? 'Skip Series Not Started' : 'Skip Shows Not Started'}
          subtitle={manga ? 'Nothing read or opened yet' : 'Nothing watched yet'}
          checked={s.skipUnstarted}
          onChange={(v) => patch({ skipUnstarted: v })}
          testId={`${props.testPrefix}-upd-unstarted`}
        />
      )}
      {s.skipUnread !== undefined && (
        <SwitchRow
          title={manga ? 'Skip Series With Unread Chapters' : 'Skip Shows With Episodes Left'}
          subtitle="Checked again once you catch up"
          checked={s.skipUnread}
          onChange={(v) => patch({ skipUnread: v })}
          testId={`${props.testPrefix}-upd-unread`}
        />
      )}
    </Section>
    {manga && s.skipCategories !== undefined && cats.length > 1 && (
      <Section header="Don’t Check These Categories" footer="Series only in checked categories are skipped by the background check and by pulling down in the Library. A series in several categories is skipped only when all of them are checked.">
        {cats.map((c) => (
          <CheckRow key={c.id || 'default'} variant="checkbox" title={c.name} checked={skipCats.includes(c.id)} onClick={() => toggleCat(c.id)} testId={`${props.testPrefix}-upd-skipcat-${c.id || 'default'}`} />
        ))}
      </Section>
    )}
    </>
  );
}
