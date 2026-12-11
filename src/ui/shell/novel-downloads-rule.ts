/** Web Novels › Downloads › On This iPhone: which library novels show and their line (novel-downloads-list.tsx). */

export interface DownloadedLike {
  name: string;
  downloadedCount: number;
}

/** Novels with downloaded chapters, most first, then by name. */
export function downloadedNovels<T extends DownloadedLike>(list: readonly T[]): T[] {
  return list.filter((e) => e.downloadedCount > 0).sort((a, b) => b.downloadedCount - a.downloadedCount || a.name.localeCompare(b.name));
}

export function chaptersLabel(n: number): string {
  return `${n} ${n === 1 ? 'chapter' : 'chapters'} downloaded`;
}
