/**
 * The Migrate sheet's "what carries" lines (pure, unit-tested), for Manhwa (manga.migrate dry run) and Anime
 * (anime.migrate dry run).
 */
import type { AnimeMigrateResult } from '../../core/anime/contract.ts';
import type { MangaMigrateSummary } from '../manga/types.ts';

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** What the preview sheet says will carry (a dry run's counts). */
export function migrateLines(r: Pick<MangaMigrateSummary, 'chapters' | 'read' | 'carried' | 'bookmarks' | 'bookmarksCarried' | 'resume'>, toName: string): string[] {
  const out: string[] = [];
  if (r.read === 0) out.push('No chapters read yet');
  else if (r.carried === r.read) out.push(`${r.read === 1 ? 'The read chapter keeps its' : `All ${r.read} read chapters keep their`} read mark${r.read === 1 ? '' : 's'}`);
  else out.push(`${r.carried} of ${r.read} read chapters keep their read marks (the rest have no matching chapter on ${toName})`);
  if (r.bookmarks) out.push(r.bookmarksCarried === r.bookmarks ? `${plural(r.bookmarks, 'bookmark')} carried over` : `${r.bookmarksCarried} of ${plural(r.bookmarks, 'bookmark')} carried over`);
  if (r.resume) out.push(`Reading resumes at ${r.resume.title}`);
  out.push(`${plural(r.chapters, 'chapter')} on ${toName}`);
  out.push('Categories and history move with it');
  return out;
}

/** What the preview sheet says will carry (a dry run's counts). */
export function animeMigrateLines(r: Pick<AnimeMigrateResult, 'watched' | 'bookmarks' | 'next'>, toName: string, episodes?: number): string[] {
  const out = [r.watched ? `${plural(r.watched, 'watched episode')} keep${r.watched === 1 ? 's' : ''} its mark` : 'No episodes watched yet'];
  if (r.watched > 1) out[0] = `All ${r.watched} watched episodes keep their marks`;
  if (r.bookmarks) out.push(`${plural(r.bookmarks, 'bookmark')} carried over`);
  if (r.next !== undefined) out.push(`Watching resumes at Episode ${r.next}`);
  if (episodes !== undefined) out.push(`${plural(episodes, 'episode')} on ${toName}`);
  out.push('Its list, history and audio/subtitle choices move with it');
  return out;
}

/** One show, or with `keys` ("sourceId\u0001key") the library's selection, matched by title and reviewed first. */
