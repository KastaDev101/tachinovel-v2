/**
 * Settings › Home Server (personal flavor): pair this iPhone with the homelab's TachiNovel server, see whether it is
 * reachable and how full it is, sync now, and the switches the core's sync obeys (src/core/vault): Upload My
 * Downloads, Also on Cellular, Keep Next N for a favorites category, Back Up ERO (only while Settings › Manhwa ›
 * Show 18+ Titles is on). Every switch is a `vault.settings` patch the core reads on its next round.
 * Web updates come from the paired server too (src/core/ota/vault-source.ts): when it refused this iPhone's key (401),
 * one quiet line under Server says so (core `ota.status` → vault.refused).
 */
import type { VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Row, Section, SelectRow, SwitchRow } from '@v1/ui/components/controls.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { formatBytes, relativeTime } from '@v1/ui/lib/format.ts';
import { callCore } from '../capacitor-client.ts';
import { onCoreEvent } from '../core-events.ts';

export interface VaultSettingsView {
  upload: boolean;
  cellular: boolean;
  keepNext: number;
  favorites: string;
  ero: boolean;
  adult: boolean;
}

export interface VaultStatusView {
  paired: boolean;
  server: string;
  scopes: string[];
  reachable: boolean | null;
  freeBytes?: number;
  capBytes?: number;
  lastSyncAt?: number;
  lastError: string | null;
  settings: VaultSettingsView;
  activity: { kind: 'upload' | 'pull'; done: number; total: number } | null;
  canUpload: boolean;
  eroAllowed: boolean;
  transferWait: string;
  counts: { uploaded: number; pulled: number };
}

/** The app's 18+ switch (Settings › Manhwa › Show 18+ Titles; src/ui/manga/prefs.ts, default on). */
export function adultOn(): boolean {
  try {
    const raw = localStorage.getItem('tachinovel.v2.manga.prefs');
    const v = raw ? (JSON.parse(raw) as { adult?: unknown }) : null;
    return v?.adult !== false;
  } catch {
    return true;
  }
}

const KEEP = [0, 1, 2, 3, 5, 10, 20];

/** Under Server when the home server refused this iPhone's key for web updates (401). */
export const OTA_ENDED = 'Pairing ended. Pair again to get updates from the server.';

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function VaultScreen(): VNode {
  const [st, setSt] = useState<VaultStatusView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'' | 'sync' | 'pair' | 'unpair'>('');
  const [link, setLink] = useState('');
  const [categories, setCategories] = useState<string[]>([]);
  const [otaEnded, setOtaEnded] = useState(false);
  const adult = adultOn();
  const otaCheck = (): void => {
    callCore<{ vault?: { refused?: unknown } } | null>('ota.status').then(
      (o) => setOtaEnded(o?.vault?.refused === true),
      () => setOtaEnded(false),
    );
  };

  useEffect(() => {
    void callCore('vault.adult', { on: adult }).catch(() => undefined);
    callCore<VaultStatusView>('vault.status').then(setSt, (err: unknown) => setError(message(err)));
    otaCheck();
    callCore<{ categories?: string[] }>('manga.library.get').then(
      (l) => setCategories(Array.isArray(l?.categories) ? l.categories : []),
      () => setCategories([]),
    );
    return onCoreEvent('vault.status', (p) => {
      setSt(p as unknown as VaultStatusView);
      otaCheck();
    });
  }, []);

  const run = async (kind: 'sync' | 'pair' | 'unpair', call: () => Promise<VaultStatusView>): Promise<void> => {
    setBusy(kind);
    setError(null);
    try {
      setSt(await call());
      if (kind === 'pair') setLink('');
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy('');
      otaCheck();
    }
  };
  const set = (patch: Partial<VaultSettingsView>): void => {
    if (st) setSt({ ...st, settings: { ...st.settings, ...patch } });
    callCore<VaultStatusView>('vault.settings', { patch }).then(setSt, (err: unknown) => setError(message(err)));
  };

  if (!st) {
    return (
      <Screen title="Home Server" back="Settings" testId="screen-settings-vault">
        <div class="grouped">
          <Section>{error ? <Row title={error} destructive testId="vault-error" /> : <Row title="Loading…" />}</Section>
        </div>
      </Screen>
    );
  }
  const s = st.settings;
  const now = Date.now();
  const reach = st.reachable === null ? '—' : st.reachable ? 'Reachable' : 'Not reachable';
  const space = st.freeBytes !== undefined ? `${formatBytes(st.freeBytes)} free${st.capBytes ? ` of ${formatBytes(st.capBytes)}` : ''}` : '—';
  const activity = st.activity ? `${st.activity.kind === 'upload' ? 'Uploading' : 'Getting chapters'} ${st.activity.done} of ${st.activity.total}` : '';
  const uploadNote = !st.canUpload ? 'Uploading needs the next app build.' : st.transferWait ? `Waiting: ${st.transferWait}.` : `Chapters downloaded on this iPhone go to the server when it doesn’t have them. ${st.counts.uploaded} sent so far.`;

  return (
    <Screen title="Home Server" back="Settings" testId="screen-settings-vault">
      <div class="grouped">
        {!st.paired ? (
          <Section header="Pair" footer="On the homelab app, open TachiNovel › Pair iPhone and scan the code with the Camera, or copy its link and paste it here. Only your home network or Tailscale addresses are accepted.">
            <div class="row vault-pair">
              <input
                class="text-input"
                type="url"
                inputMode="url"
                autoComplete="off"
                autoCapitalize="off"
                spellcheck={false}
                placeholder="tachinovel://vault?url=…&code=…"
                value={link}
                onInput={(e) => setLink(e.currentTarget.value)}
                data-testid="vault-link"
              />
            </div>
            <Row title={busy === 'pair' ? 'Pairing…' : 'Pair'} tint disabled={!link.trim() || busy !== ''} onClick={() => void run('pair', () => callCore<VaultStatusView>('vault.pair', { link: link.trim() }))} testId="vault-pair" />
          </Section>
        ) : (
          <Section
            header="Server"
            footer={
              otaEnded ? (
                <>
                  {st.lastError ?? activity}
                  {(st.lastError ?? activity) ? ' ' : ''}
                  <span data-testid="vault-ota-ended">{OTA_ENDED}</span>
                </>
              ) : (
                (st.lastError ?? (activity || undefined))
              )
            }
          >
            <Row title="Server" value={st.server} testId="vault-server" />
            <Row title="Status" value={reach} testId="vault-reach" />
            <Row title="Space" value={space} testId="vault-space" />
            <Row title="Last Sync" value={st.lastSyncAt ? relativeTime(st.lastSyncAt, now) : 'Never'} testId="vault-last-sync" />
            <Row title={busy === 'sync' ? 'Syncing…' : 'Sync Now'} tint disabled={busy !== ''} onClick={() => void run('sync', () => callCore<VaultStatusView>('vault.sync'))} testId="vault-sync" />
          </Section>
        )}
        {error && (
          <Section>
            <Row title={error} destructive testId="vault-error" />
          </Section>
        )}
        {st.paired && (
          <>
            <Section header="Uploads" footer={uploadNote}>
              <SwitchRow title="Upload My Downloads" checked={s.upload} onChange={(v) => set({ upload: v })} testId="vault-upload" />
              <SwitchRow title="Also on Cellular" subtitle="Uploads and chapters from the server" checked={s.cellular} onChange={(v) => set({ cellular: v })} testId="vault-cellular" />
            </Section>
            <Section header="Keep on iPhone" footer={s.favorites ? `The next ${s.keepNext || 'N'} unread chapters of every Manhwa series in “${s.favorites}” stay on this iPhone, from the server when it has them.` : 'Pick the Manhwa category that holds your favorites.'}>
              <SelectRow title="Keep Next" value={String(s.keepNext)} options={KEEP.map((n) => ({ value: String(n), label: n === 0 ? 'Off' : `${n}` }))} onChange={(v) => set({ keepNext: Number(v) })} testId="vault-keep" />
              <SelectRow title="Favorites" value={s.favorites} options={[{ value: '', label: 'None' }, ...categories.map((c) => ({ value: c, label: c }))]} onChange={(v) => set({ favorites: v })} testId="vault-favorites" />
            </Section>
            {adult && (
              <Section header="Spicy" footer={st.scopes.includes('ero') ? 'Your saved Spicy posts and Spicy manhwa are backed up too.' : 'Allow Spicy for this iPhone on the homelab dashboard first.'}>
                <SwitchRow title="Back Up Spicy" checked={s.ero} onChange={(v) => set({ ero: v })} testId="vault-ero" />
              </Section>
            )}
            <Section>
              <Row title={busy === 'unpair' ? 'Unpairing…' : 'Unpair This iPhone'} destructive disabled={busy !== ''} onClick={() => void run('unpair', () => callCore<VaultStatusView>('vault.unpair'))} testId="vault-unpair" />
            </Section>
          </>
        )}
      </div>
    </Screen>
  );
}

