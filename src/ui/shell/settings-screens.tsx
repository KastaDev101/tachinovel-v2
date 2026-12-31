/**
 * Settings and More screens of the sectioned shell, in v1's More-list look (.mlist / .mgroup / .mrow) and grouped
 * lists (Section / Row):
 *   - Web Novels › More (tab-more): Listen, Voices, Downloads, Reading Insights, Migrate, Novel Settings.
 *   - Settings (its own section): a page per content type (Web Novels, Manhwa, ERO, PC Sync), then everything
 *     app-wide that v1's More held (General, Appearance, Backup & Restore, Storage, Help & Tips, About, Developer).
 * Nothing v1's More had is gone: its novel rows moved to Web Novels (More tab and Settings › Web Novels).
 */
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Row, Section, SwitchRow } from '@v1/ui/components/controls.tsx';
import { EmptyState, SkeletonRows } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { relativeTime } from '@v1/ui/lib/format.ts';
import { push, type SettingsPage } from '@v1/ui/state/nav.ts';
import { buildVersion, patchSettings, settings } from '@v1/ui/state/store.ts';
import { callCore } from '../capacitor-client.ts';
import { buildEroSettings } from '../media/ero-section.ts';
import { DEVELOPER_CHANGED, isDeveloper } from '../native/dev-flags.ts';
import { hidesMachineTranslated, machineTranslatedPatch } from '../novels/discovery.ts';
import { openDeveloperScreenLazy, preloadVoiceLab } from '../voice-lab/lazy.ts';
import { openListenPlayer } from '../native/narration-overlay.ts';
import { openVoicesScreen } from '../native/voices-ui.ts';
import { healAny, healUnseen } from '../heal/state.ts';
import { pushV2 } from './routes.tsx';
import { openSection } from './sections.ts';

interface Item {
  id: string;
  title: string;
  icon: string;
  value?: string;
  run: () => void;
}

function MRow({ item }: { item: Item }): VNode {
  return (
    <button type="button" class="mrow tap tap-row" onClick={item.run} data-testid={item.id}>
      <Icon name={item.icon} size={24} class="mrow-icon" />
      <span class="mrow-title">{item.title}</span>
      {item.value && <span class="mrow-value">{item.value}</span>}
      <Icon name="chevron.right" size={14} class="mrow-chevron" />
    </button>
  );
}

function MList({ groups }: { groups: Item[][] }): VNode {
  return (
    <div class="mlist">
      {groups
        .filter((g) => g.length > 0)
        .map((g, i) => (
          <div class="mgroup" key={i}>
            {g.map((item) => (
              <MRow item={item} key={item.id} />
            ))}
          </div>
        ))}
    </div>
  );
}

const settingsPage = (page: SettingsPage) => (): void => push({ name: 'settings', page });

function useDeveloper(): boolean {
  const [on, setOn] = useState(isDeveloper());
  useEffect(() => {
    const f = (): void => setOn(isDeveloper());
    window.addEventListener(DEVELOPER_CHANGED, f);
    return () => window.removeEventListener(DEVELOPER_CHANGED, f);
  }, []);
  return on;
}

/** Web Novels › More: listening, the novel settings, downloads and tools (app-wide settings are in Settings). */
export function NovelMoreScreen(): VNode {
  return (
    <Screen title="More" large tab="more" testId="screen-more">
      <MList
        groups={[
          [
            { id: 'more-listen', title: 'Listen', icon: 'headphones', run: openListenPlayer },
            { id: 'more-voices', title: 'Voices', icon: 'waveform', run: openVoicesScreen },
          ],
          [
            { id: 'more-library', title: 'Library', icon: 'books.vertical.fill', run: settingsPage('library') },
            { id: 'more-reader', title: 'Reader', icon: 'doc.text', run: settingsPage('reader') },
            { id: 'more-sources', title: 'Extensions', icon: 'safari', run: settingsPage('sources') },
            { id: 'more-downloads', title: 'Downloads', icon: 'arrow.down.to.line', run: settingsPage('downloads') },
          ],
          [
            { id: 'more-stats', title: 'Reading Insights', icon: 'hourglass', run: () => push({ name: 'stats' }) },
            { id: 'more-migrate', title: 'Migrate', icon: 'arrow.triangle.2.circlepath', run: () => push({ name: 'migrate' }) },
          ],
          [{ id: 'more-app-settings', title: 'App Settings', icon: 'gearshape', run: () => openSection('settings') }],
        ]}
      />
    </Screen>
  );
}

/** The Settings section's root. */
export function SettingsHome(): VNode {
  const developer = useDeveloper();
  const personal = __FLAVOR__ === 'personal';
  // Developer's screens are their own script (src/ui/voice-lab): fetched when the page is idle while its row shows.
  useEffect(() => {
    if (developer) preloadVoiceLab(0);
  }, [developer]);
  return (
    <Screen title="Settings" large testId="screen-settings">
      {healAny.value && (
        // Self-healing (src/ui/heal): what the app sorted out on its own; the count is what's new since it was opened.
        <MList groups={[[{ id: 'settings-heal', title: 'Fixed for You', icon: 'wrench.and.screwdriver.fill', ...(healUnseen.value ? { value: `${healUnseen.value} New` } : {}), run: () => pushV2({ name: 'healNotes' }) }]]} />
      )}
      <h3 class="list-header sx-header">Sections</h3>
      <MList
        groups={[
          [
            { id: 'settings-novels', title: 'Web Novels', icon: 'books.vertical.fill', run: () => pushV2({ name: 'settingsNovels' }) },
            ...(personal
              ? [
                  { id: 'settings-manhwa', title: 'Manhwa', icon: 'book', run: () => pushV2({ name: 'settingsManga' }) },
                  { id: 'settings-anime', title: 'Anime', icon: 'tv', run: () => pushV2({ name: 'settingsAnime' }) },
                  { id: 'settings-ero', title: 'Spicy', icon: 'flame.fill', run: () => pushV2({ name: 'settingsEro' }) },
                  { id: 'settings-pcsync', title: 'PC Sync', icon: 'internaldrive', run: () => pushV2({ name: 'settingsSync' }) },
                  { id: 'settings-vault', title: 'Home Server', icon: 'arrow.triangle.2.circlepath', run: () => pushV2({ name: 'settingsVault' }) },
                ]
              : []),
          ],
          [
            { id: 'more-general', title: 'General', icon: 'slider.horizontal.3', run: settingsPage('general') },
            { id: 'more-appearance', title: 'Appearance', icon: 'paintpalette', run: settingsPage('appearance') },
          ],
          [
            { id: 'more-backup', title: 'Backup & Restore', icon: 'clock.arrow.circlepath', run: settingsPage('backup') },
            { id: 'more-storage', title: 'Storage', icon: 'internaldrive', run: settingsPage('storage') },
          ],
          [
            { id: 'more-help', title: 'Help & Tips', icon: 'book', run: () => push({ name: 'help' }) },
            { id: 'more-about', title: 'About', icon: 'info.circle', ...(buildVersion.value ? { value: `v${buildVersion.value}` } : {}), run: settingsPage('about') },
            ...(__DEV_BUILD__ && window.__TACHI_DEV__ ? [{ id: 'more-developer', title: 'Developer (PC)', icon: 'hammer', run: settingsPage('developer') }] : []),
          ],
          developer ? [{ id: 'more-developer-options', title: 'Developer', icon: 'hammer', run: openDeveloperScreenLazy }] : [],
        ]}
      />
    </Screen>
  );
}

/** Settings › Web Novels › Hide Machine-Translated Sources: what it does, in the row itself. */
export const HIDE_MTL_SUBTITLE = 'Browse’s Popular, Latest Updates and genre rows skip them. They stay installed: search still finds them, and the Sources row still opens them.';

/** Settings › Web Novels: everything about the novel side. */
export function NovelSettingsScreen(): VNode {
  const hideMtl = hidesMachineTranslated(settings.value);
  return (
    <Screen title="Web Novels" back="Settings" testId="screen-settings-novels">
      <div class="grouped">
        <Section header="Reading">
          <Row title="Library" chevron onClick={settingsPage('library')} testId="novset-library" />
          <Row title="Reader" chevron onClick={settingsPage('reader')} testId="novset-reader" />
          <Row title="Extensions" chevron onClick={settingsPage('sources')} testId="novset-sources" />
          <Row title="Downloads" chevron onClick={settingsPage('downloads')} testId="novset-downloads" />
        </Section>
        <Section header="Browse">
          <SwitchRow title="Hide Machine-Translated Sources" subtitle={HIDE_MTL_SUBTITLE} checked={hideMtl} onChange={(hide) => patchSettings(machineTranslatedPatch(hide))} testId="novset-hide-mtl" />
        </Section>
        <Section header="Narration" footer="Listen reads chapters aloud, also with the phone locked and in CarPlay.">
          <Row title="Listen" chevron onClick={openListenPlayer} testId="novset-listen" />
          <Row title="Voices" chevron onClick={openVoicesScreen} testId="novset-voices" />
        </Section>
      </div>
    </Screen>
  );
}

/** Settings › ERO: the gallery settings (moved here from the bottom of the ERO tab). */
export function EroSettingsScreen(): VNode {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el || el.childElementCount) return;
    el.append(buildEroSettings());
  }, []);
  return (
    <Screen title="Spicy" back="Settings" testId="screen-settings-ero">
      <div class="sx-ero" ref={host} />
    </Screen>
  );
}

interface PcSyncNovel {
  novelKey: string;
  name: string;
  lastReadAt?: number;
  current?: { name: string; percent: number; finished: boolean };
  upcoming: unknown[];
}

/** Settings › PC Sync: what the PC companion reads over USB (read-only view of pcsync.state). */
export function PcSyncScreen(): VNode {
  const [state, setState] = useState<{ novels: PcSyncNovel[]; libraryCount: number } | null | 'error'>(null);
  useEffect(() => {
    callCore<{ novels: PcSyncNovel[]; libraryCount: number }>('pcsync.state')
      .then((s) => setState(s))
      .catch(() => setState('error'));
  }, []);
  const now = Date.now();
  let body: VNode;
  if (state === null) body = <SkeletonRows count={4} />;
  else if (state === 'error' || state.novels.length === 0)
    body = <EmptyState icon="internaldrive" title={state === 'error' ? 'PC Sync Isn’t Available' : 'Nothing to Sync Yet'} message="Novels you read show up here with the chapter you are on and the next ones, so the PC can narrate them ahead." testId="pcsync-empty" />;
  else
    body = (
      <Section header={`Recently Read (${state.novels.length} of ${state.libraryCount})`} footer="The PC companion reads this over USB and narrates the next chapters; their audio comes back the same way.">
        {state.novels.map((n) => (
          <Row
            key={n.novelKey}
            title={n.name}
            subtitle={[n.current ? `${n.current.name}${n.current.finished ? ' · finished' : ` · ${Math.round(n.current.percent * 100)}%`}` : 'Not started', `${n.upcoming.length} next`].join(' · ')}
            {...(n.lastReadAt ? { value: relativeTime(n.lastReadAt, now) } : {})}
            testId="pcsync-row"
          />
        ))}
      </Section>
    );
  return (
    <Screen title="PC Sync" back="Settings" testId="screen-settings-pcsync">
      <div class="grouped">{body}</div>
    </Screen>
  );
}
