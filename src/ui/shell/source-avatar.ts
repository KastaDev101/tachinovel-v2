/**
 * What a source's avatar shows (Manhwa SourceBadge, Anime SourceIcon): its picture (the icon packed into the app file,
 * which the core puts in `icon`, else the source's own icon URL) unless there is none or that picture failed to load;
 * then its initial on a colour of its own.
 */
export interface SourceAvatar {
  /** The picture to draw, or null for the letter badge. */
  pic: string | null;
  letter: string;
  /** Hue (0-359) of the letter badge, stable per name. */
  hue: number;
}

export function sourceAvatar(name: string, icon: string | undefined, failed: string | null = null): SourceAvatar {
  let hue = 0;
  for (let i = 0; i < name.length; i++) hue = (hue * 31 + name.charCodeAt(i)) % 360;
  const pic = icon && icon !== failed ? icon : null;
  return { pic, letter: (name.trim().slice(0, 1) || '?').toUpperCase(), hue };
}
