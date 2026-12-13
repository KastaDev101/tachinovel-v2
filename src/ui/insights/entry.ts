/**
 * More › Insights (v1's reading stats screen and its share card) as its own script (www/ui-insights.js, built by
 * tools/ui-chunk.ts for both flavors) so index.html keeps its budget (2026-12-12, −~18 KB there). lazy.tsx loads it
 * when Insights opens; what it imports from the main bundle comes through shared-registry.ts.
 */
import { StatsScreen } from '@v1/ui/screens/stats.tsx';

export const insightsUi = { StatsScreen };
export type InsightsUi = typeof insightsUi;

(globalThis as { __tnInsightsUi?: InsightsUi }).__tnInsightsUi = insightsUi;
