/**
 * A show's own download rules, from its Download Episodes sheet (series.tsx): auto-download new episodes and delete
 * after watched, each On, Off, or the default in Settings › Anime › Downloads. The rules themselves run in the core
 * (src/core/anime/downloads.ts autoNew / sweep).
 */
import { actionSheet } from '@v1/ui/state/actions.ts';
import { showToast } from '@v1/ui/state/toast.ts';
import type { AnimeSeriesPrefs, AnimeSettings } from '../../core/anime/contract.ts';
import { listFlag } from '../../core/anime/lists.ts';
import { animeCall, animeLibrary, animeLists } from './data.ts';
import { sweepWatchedDownloads } from './downloads.ts';

type Rule = 'autoDownload' | 'deleteAfterWatched';
const RULE_TITLE: Record<Rule, string> = { autoDownload: 'Auto-Download New Episodes', deleteAfterWatched: 'Delete After Watched' };
const onOff = (v: boolean): string => (v ? 'On' : 'Off');

/**
 * A show's own download rules (from its Download Episodes sheet): auto-download new episodes, delete after watched;
 * each On, Off, or the setting in Settings › Anime › Downloads.
 */
export async function editShowDownloadRules(sourceId: string, key: string): Promise<void> {
  for (;;) {
    const [prefs, settings] = await Promise.all([
      animeCall<AnimeSeriesPrefs>('anime.prefs.get', { sourceId, key }).catch((): AnimeSeriesPrefs => ({})),
      animeCall<AnimeSettings>('anime.settings.get').catch(() => null),
    ]);
    const rules: Rule[] = ['autoDownload', 'deleteAfterWatched'];
    // The setting's auto-download covers shows on lists with Auto-Download on (Library › Lists), as the core decides.
    const entry = animeLibrary.peek()?.find((e) => e.sourceId === sourceId && e.key === key);
    const byDefault = (r: Rule): boolean => (settings?.[r] ?? false) && (r !== 'autoDownload' || (!!entry && listFlag(animeLists.peek() ?? undefined, entry.list, 'autoDownload')));
    const label = (r: Rule): string => (prefs[r] === undefined ? `Setting (${onOff(byDefault(r))})` : onOff(prefs[r] === true));
    const i = await actionSheet({ title: 'Download Rules', message: 'For this show only. Settings › Anime › Downloads has the defaults.', actions: rules.map((r) => ({ title: `${RULE_TITLE[r]}: ${label(r)}…` })) });
    const rule = rules[i];
    if (!rule) return;
    const fallback = byDefault(rule);
    const choices: (boolean | null)[] = [null, true, false];
    const j = await actionSheet({
      title: RULE_TITLE[rule],
      message: rule === 'autoDownload' ? 'New episodes are saved as they come out, in this show’s Sub or Dub at the download quality.' : 'Saved episodes are deleted once watched (or 90% played).',
      actions: [
        { title: `Use Setting (${onOff(fallback)})${prefs[rule] === undefined ? ' ✓' : ''}` },
        { title: `On for This Show${prefs[rule] === true ? ' ✓' : ''}` },
        { title: `Off for This Show${prefs[rule] === false ? ' ✓' : ''}` },
      ],
    });
    if (j < 0 || j >= choices.length) continue;
    try {
      await animeCall('anime.prefs.set', { sourceId, key, prefs: { [rule]: choices[j] } });
      if (rule === 'deleteAfterWatched') void sweepWatchedDownloads();
    } catch {
      showToast('Couldn’t save that', { tone: 'error' });
    }
  }
}
