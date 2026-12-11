/**
 * A show's own auto-skip (series.tsx ⋯ › Skip Intros & Credits), like Manhwa's per-series Reading Mode: On or Off for
 * this show, or the two switches in Settings › Anime › Player. Stored as `autoSkip` in the show's prefs (core
 * anime.prefs, in backups with anime/prefs.json and moved by Migrate); the player reads it (player.ts autoSkip,
 * native options and the web player's skip pill).
 */
import { actionSheet } from '@v1/ui/state/actions.ts';
import { showToast } from '@v1/ui/state/toast.ts';
import type { AnimeSeriesPrefs, AnimeSettings } from '../../core/anime/contract.ts';
import { animeCall } from './data.ts';

const onOff = (v: boolean): string => (v ? 'On' : 'Off');

/** What the settings do for a show without its own choice: "On", "Off", or "Intros On · Credits Off". */
export function skipSettingLabel(s: Pick<AnimeSettings, 'autoSkipIntro' | 'autoSkipOutro'> | null): string {
  const intro = s?.autoSkipIntro ?? false;
  const outro = s?.autoSkipOutro ?? false;
  return intro === outro ? onOff(intro) : `Intros ${onOff(intro)} · Credits ${onOff(outro)}`;
}

/** The ⋯ row's value: this show's choice, or "Setting (…)". */
export function showSkipLabel(prefs: Pick<AnimeSeriesPrefs, 'autoSkip'> | null | undefined, s: Pick<AnimeSettings, 'autoSkipIntro' | 'autoSkipOutro'> | null): string {
  return prefs?.autoSkip === undefined ? `Setting (${skipSettingLabel(s)})` : onOff(prefs.autoSkip);
}

/** The ⋯ row's sheet: Use Setting / On for This Show / Off for This Show. True when it saved a change. */
export async function editShowAutoSkip(sourceId: string, key: string): Promise<boolean> {
  const [prefs, settings] = await Promise.all([
    animeCall<AnimeSeriesPrefs>('anime.prefs.get', { sourceId, key }).catch((): AnimeSeriesPrefs => ({})),
    animeCall<AnimeSettings>('anime.settings.get').catch(() => null),
  ]);
  const choices: (boolean | null)[] = [null, true, false];
  const cur = prefs.autoSkip === undefined ? 0 : prefs.autoSkip ? 1 : 2;
  const titles = [`Use Setting (${skipSettingLabel(settings)})`, 'On for This Show', 'Off for This Show'];
  const j = await actionSheet({
    title: 'Skip Intros & Credits',
    message: 'For this show only: the player skips its intros and credits on its own. Settings › Anime › Player has the defaults.',
    actions: titles.map((t, i) => ({ title: `${t}${i === cur ? ' ✓' : ''}` })),
  });
  if (j < 0 || j >= choices.length || j === cur) return false;
  try {
    await animeCall('anime.prefs.set', { sourceId, key, prefs: { autoSkip: choices[j] } });
    return true;
  } catch {
    showToast('Couldn’t save that', { tone: 'error' });
    return false;
  }
}
