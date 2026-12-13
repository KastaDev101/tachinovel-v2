/** The Insights script's loader (main bundle side of www/ui-insights.js): a spinner until it has run, Try Again if not. */
import type { VNode } from 'preact';
import { lazyScreens, lazyScript } from '../shell/lazy-script.tsx';
import type { InsightsUi } from './entry.ts';
// The screen's styles stay in index.html (tools/ui-chunk.ts INSIGHTS_CHUNK.mainCss).
import '@v1/ui/styles/extras.css';

export const insightsScript = lazyScript<InsightsUi>('ui-insights.js', '__tnInsightsUi', 'Insights didn’t load');
const Lazy = lazyScreens(insightsScript, { testId: 'insights-loading', message: 'Insights didn’t load.' });

export const StatsScreen = (): VNode => <Lazy name="StatsScreen" props={{}} />;
