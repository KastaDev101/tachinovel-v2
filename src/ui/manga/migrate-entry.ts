/**
 * Manhwa › Migrate as its own script (www/ui-manga-migrate.js, a sub-chunk of ui-manga.js built by tools/ui-chunk.ts):
 * ui-manga.js loads it when a Migrate screen opens (more.tsx). What it imports from ui-manga.js (data, the downloads
 * queue) is that script's own copy, handed over through chunk-registry.ts; the main bundle's through shared-registry.ts.
 */
import { MangaMigrateAllScreen, MangaMigrateScreen } from './migrate.tsx';

export const mangaMigrateUi = { MangaMigrateScreen, MangaMigrateAllScreen };
export type MangaMigrateUi = typeof mangaMigrateUi;

(globalThis as { __tnMangaMigrateUi?: MangaMigrateUi }).__tnMangaMigrateUi = mangaMigrateUi;
