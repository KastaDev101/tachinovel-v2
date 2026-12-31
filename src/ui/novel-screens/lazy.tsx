/** The Web Novels screens' loader (main bundle side of www/ui-novel-screens.js): a spinner until it has run, Try Again if not. */
import type { ComponentProps, VNode } from 'preact';
import { lazyScreens, lazyScript } from '../shell/lazy-script.tsx';
import type { NovelScreensUi } from './entry.ts';

const script = lazyScript<NovelScreensUi>('ui-novel-screens.js', '__tnNovelScreensUi', 'This screen didn’t load');
const Lazy = lazyScreens(script, { testId: 'novel-screen-loading', message: 'This screen didn’t load.' });

export const GlobalSearchScreen = (props: ComponentProps<NovelScreensUi['GlobalSearchScreen']>): VNode => <Lazy name="GlobalSearchScreen" props={props} />;
export const SourceScreen = (props: ComponentProps<NovelScreensUi['SourceScreen']>): VNode => <Lazy name="SourceScreen" props={props} />;
