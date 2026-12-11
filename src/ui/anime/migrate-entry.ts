/**
 * Anime › Migrate as its own script (www/ui-anime-migrate.js, a sub-chunk of ui-anime.js built by tools/ui-chunk.ts):
 * ui-anime.js loads it when the Migrate screen opens (more.tsx). What it imports from ui-anime.js is that script's own
 * copy, handed over through chunk-registry.ts; the main bundle's through shared-registry.ts.
 */
import { AnimeMigrateScreen } from './migrate.tsx';

export const animeMigrateUi = { AnimeMigrateScreen };
export type AnimeMigrateUi = typeof animeMigrateUi;

(globalThis as { __tnAnimeMigrateUi?: AnimeMigrateUi }).__tnAnimeMigrateUi = animeMigrateUi;
