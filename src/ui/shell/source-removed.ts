/**
 * Library items whose source is no longer installed (removed by hand, or parked out of the app file by the owner):
 * the core keeps them with their progress; the screens label them "Source removed" (pure, unit-tested).
 */
export const SOURCE_REMOVED = 'Source removed';

/** The items whose `sourceId` is not installed (`installed` null = the source list has not loaded: none). */
export function goneItems<T extends { sourceId: string }>(list: readonly T[], installed: ReadonlySet<string> | null): T[] {
  return installed ? list.filter((x) => !installed.has(x.sourceId)) : [];
}
