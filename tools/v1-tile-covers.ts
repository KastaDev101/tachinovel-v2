/**
 * Build-time patches (both flavors): v1's cover component (ui/components/cover.tsx: Web Novels and Manhwa grids,
 * lists, the series page) loads a remote cover at tile size on the phone first. It asks `globalThis.__TN_TILE__`
 * (src/ui/tile-covers.ts) for the relayed address (tnimg://...&t=<w>x<h>: MangaImageProxy.swift + TileImageScaler.swift
 * decode the picture just big enough for the tile, first frame of an animated one, kept on disk). If that load
 * fails, the cover falls back to v1's own path (direct, then the script's covers.fetch). Covers v1 already proxies,
 * local files and the PC shell (no hook) are unchanged. Each patch must match exactly once (tools/v1.ts).
 */
import type { Patch } from './v1.ts';

const FILE = 'ui/components/cover.tsx';
const esc = (s: string): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const lit = (s: string): string => s.replaceAll('$', '$$$$');

export function tileCoverPatches(): Patch[] {
  return [
    {
      file: FILE,
      find: esc(`type Phase = 'direct' | 'proxy-wait' | 'proxy' | 'failed';`),
      replace: `type Phase = 'tile' | 'direct' | 'proxy-wait' | 'proxy' | 'failed';`,
      why: 'tile covers: phase',
    },
    {
      file: FILE,
      find: esc(`function initialState(url: string | undefined): CoverState {
  if (!url) return { src: null, phase: 'failed' };
  const init = loader.initial(url);
  if (init.failed) return { src: null, phase: 'failed' };`),
      replace: lit(`function initialState(url: string | undefined, kind?: string): CoverState {
  if (!url) return { src: null, phase: 'failed' };
  const init = loader.initial(url);
  if (init.failed) return { src: null, phase: 'failed' };
  // v2: a cover that would load directly loads at tile size through the native relay first.
  const tile = kind !== undefined && init.src === url ? globalThis.__TN_TILE__?.(url, kind) : null;
  if (tile) return { src: tile, phase: 'tile' };`),
      why: 'tile covers: initial state',
    },
    {
      file: FILE,
      find: esc(`export function useCoverSrc(url: string | undefined, pluginId: string | undefined, box: RefObject<HTMLElement | null>): CoverState & { onError: () => void } {
  const [state, setState] = useState<CoverState>(() => initialState(url));`),
      replace: lit(`export function useCoverSrc(url: string | undefined, pluginId: string | undefined, box: RefObject<HTMLElement | null>, kind = 'cover'): CoverState & { onError: () => void } {
  const [state, setState] = useState<CoverState>(() => initialState(url, kind));`),
      why: 'tile covers: hook kind',
    },
    {
      file: FILE,
      find: esc(`    lastUrl.current = url;
    setState(initialState(url));`),
      replace: lit(`    lastUrl.current = url;
    setState(initialState(url, kind));`),
      why: 'tile covers: new url',
    },
    {
      file: FILE,
      find: esc(`  const onError = (): void => {
    if (state.phase === 'direct'`),
      replace: lit(`  const onError = (): void => {
    // v2: the relayed tile failed: v1's own path (direct, then covers.fetch).
    if (state.phase === 'tile' && url) {
      setState(initialState(url));
      return;
    }
    if (state.phase === 'direct'`),
      why: 'tile covers: fallback',
    },
    {
      file: FILE,
      find: esc(`  const c = useCoverSrc(props.src, props.pluginId, box);
  return (
    <div class={\`cover \${props.class ?? ''}\`}`),
      replace: lit(`  const c = useCoverSrc(props.src, props.pluginId, box, props.class ?? 'cover');
  return (
    <div class={\`cover \${props.class ?? ''}\`}`),
      why: 'tile covers: Cover kind',
    },
    {
      file: FILE,
      find: esc(`  const c = useCoverSrc(props.src, props.pluginId, box);
  return (
    <div class={props.class} ref={box} aria-hidden="true">`),
      replace: lit(`  const c = useCoverSrc(props.src, props.pluginId, box, 'backdrop');
  return (
    <div class={props.class} ref={box} aria-hidden="true">`),
      why: 'tile covers: backdrop kind',
    },
  ];
}
