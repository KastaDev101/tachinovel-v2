/**
 * Where the Anime demo keeps its library, progress and settings (localStorage keys under DEMO_FS_PREFIX). Here, in
 * ui-anime.js, so Settings › Anime › Reset Demo can clear them before the demo's own script (ui-anime-demo.js) has run.
 */
export const DEMO_FS_PREFIX = 'tachinovel.v2.anime.demo.fs:';

/** Drops every key the demo stored. */
export function clearDemoStore(): void {
  try {
    const drop: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(DEMO_FS_PREFIX)) drop.push(key);
    }
    for (const key of drop) localStorage.removeItem(key);
  } catch {
    // nothing stored
  }
}
