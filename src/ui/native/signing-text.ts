/**
 * The app-signing banner's and Settings › About's words, and "dismissed for today" (src/ui/native/signing-ui.ts).
 * Pure: the levels come from the core's src/core/signing.ts.
 */
import { HOUR_MS, type SigningInfo, type SigningLevel } from '../../core/signing.ts';

const RANK: Record<SigningLevel, number> = { none: 0, soon: 1, urgent: 2, expired: 3 };
export const DISMISS_KEY = 'tn.signing.dismissed';

export function bannerText(level: SigningLevel, expiresAt: number, now: number): string {
  const left = expiresAt - now;
  if (level === 'expired') return 'TachiNovel’s signing has run out. Refresh it in AltStore now.';
  if (level === 'urgent') {
    const h = Math.max(1, Math.ceil(left / HOUR_MS));
    return `TachiNovel stops opening in ${h} hour${h === 1 ? '' : 's'}. Refresh it in AltStore now.`;
  }
  return `TachiNovel needs a refresh in AltStore within ${left > 24 * HOUR_MS ? '2 days' : 'a day'}`;
}

/** Settings › About › App Signing: "Expires Jan 6, 2:14 AM · renews automatically"; '' when unknown. */
export function aboutLabel(info: Pick<SigningInfo, 'expiresAt' | 'renews'> | null, now: number): string {
  if (!info || info.expiresAt === null) return '';
  const when = new Date(info.expiresAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `${info.expiresAt <= now ? 'Expired' : 'Expires'} ${when}${info.renews ? ' · renews automatically' : ''}`;
}

function day(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** What × stores: today's local date and the level it closed. */
export function dismissMark(level: SigningLevel, now: number): string {
  return `${day(now)}|${level}`;
}

/** Closed today at this level or a stronger one (a stronger level than the one closed shows again). */
export function isDismissed(stored: string | null, level: SigningLevel, now: number): boolean {
  const [d, l] = (stored ?? '').split('|');
  return d === day(now) && l !== undefined && l in RANK && RANK[l as SigningLevel] >= RANK[level];
}
