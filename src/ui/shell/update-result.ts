/**
 * What a pull-to-refresh update check found, as one toast line (like Web Novels' "3 new chapters found" / "Your
 * library is up to date"), so pulling the Library never ends in silence. Shared by the Manhwa and Anime Libraries (and Manhwa's New Chapters, Anime's New Episodes).
 * No v1 imports: unit-tested in Node.
 */
const count = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** `unit`: what is new (chapter / episode); `group`: what couldn't be checked (series / show). */
export function updateCheckText(r: { newChapters?: number; failed?: number }, unit = 'chapter', group: 'series' | 'show' = 'series'): string {
  const found = Math.max(0, Math.floor(Number(r.newChapters) || 0));
  const failed = Math.max(0, Math.floor(Number(r.failed) || 0));
  const head = found > 0 ? `${count(found, `new ${unit}`)} found` : failed > 0 ? `No new ${unit}s` : 'Your library is up to date';
  return failed > 0 ? `${head} · ${count(failed, group, group === 'show' ? 'shows' : 'series')} couldn’t be checked` : head;
}
