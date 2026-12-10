/**
 * ERO › Downloads › Enhance, on screen: the Enhance To and Smoothness pickers and Enhance All (top of Downloads), the
 * status card ("Enhancing 2 of 5 · title · 43%", a thin bar, Pause/Resume), each video tile's real quality pill
 * ("4K · 60", ✦ once enhanced) with Queued / a progress ring / "Couldn't enhance", and the long-press sheet. The work
 * itself is enhance-queue.ts; this file only draws it and turns taps into queue calls.
 */
import { actionSheet } from '@v1/ui/state/actions.ts';
import { callCore } from '../capacitor-client.ts';
import { confirmStep, esc, icon, toast } from '../native/panel.ts';
import {
  type EnhanceFileInfo,
  type EnhanceJob,
  type EnhanceTargetPref,
  enhanceCaps,
  enhanceFailed,
  enhancePrefs,
  enhanceState,
  enhanceWatchers,
  measure,
  needsEnhance,
  pauseEnhance,
  queueEnhance,
  resumeEnhance,
} from './enhance-queue.ts';

/** The parts of a download this file reads. */
export interface EnhanceDownload {
  id: string;
  post: { title: string };
  files: EnhanceFileInfo[];
}

const TARGET_LABEL: Record<EnhanceTargetPref, string> = { '4k': '4K', '1440p': '1440p', off: 'Off' };
const LONG_PRESS_MS = 480;

const CSS = `
.tn-m-enh{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px}
.tn-m-enhsel{position:relative;display:inline-flex;align-items:center;gap:5px;min-height:34px;padding:0 12px;border-radius:17px;background:var(--bg-grouped-2);color:var(--label);
  font-size:var(--fs-subhead,15px);white-space:nowrap}
.tn-m-enhsel b{font-weight:600;color:var(--tint)}
.tn-m-enhsel .icon{color:var(--label-2)}
.tn-m-enhsel select{position:absolute;inset:0;width:100%;height:100%;opacity:0;font-size:16px;-webkit-appearance:none;appearance:none}
.tn-m-enhsel:active{opacity:.6}
.tn-v .tn-m-enh .btn{flex:none;width:auto;margin:0 0 0 auto;min-height:34px;padding:0 14px;display:flex;align-items:center;gap:6px}
.tn-m-enhcard{margin-top:12px;padding:12px 14px;border-radius:14px;background:var(--bg-grouped-2)}
.tn-m-enhtop{display:flex;align-items:center;gap:10px}
.tn-m-enhtop span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--fs-subhead,15px)}
.tn-m-enhtop span em{font-style:normal;color:var(--label-2)}
.tn-v .tn-m-enhtop .btn{flex:none;width:auto;margin:0;min-height:30px;padding:0 12px}
.tn-m-enhbar{height:3px;margin-top:10px;border-radius:2px;background:var(--fill-3);overflow:hidden}
.tn-m-enhbar i{display:block;height:100%;background:var(--tint);transition:width .3s linear}
.tn-m-enhcard p{margin:8px 0 0;font-size:var(--fs-footnote,13px);color:var(--label-2)}
.tn-m-enhst{position:absolute;top:8px;left:8px;z-index:1;display:flex;align-items:center;gap:5px;padding:3px 8px;border-radius:10px;background:rgba(0,0,0,.62);color:#fff;
  font-size:11px;font-weight:600;pointer-events:none}
.tn-m-tile:has(.tn-m-badge) .tn-m-enhst{top:36px}
.tn-m-enhst.bad{background:rgba(255,59,48,.85)}
.tn-m-enhst i{width:14px;height:14px;border-radius:50%;background:conic-gradient(var(--tint) var(--p,0%),rgba(255,255,255,.3) 0);
  -webkit-mask:radial-gradient(circle,transparent 4px,#000 4.5px);mask:radial-gradient(circle,transparent 4px,#000 4.5px)}
`;
let style: HTMLStyleElement | null = null;

/** The size a video reads as (by its short side, or its long side for very wide or tall ones). */
export function sizeLabel(width: number, height: number): string {
  const s = Math.min(width, height);
  const l = Math.max(width, height);
  if (s >= 2000 || l >= 3800) return '4K';
  if (s >= 1400 || l >= 2500) return '1440p';
  if (s >= 1000 || l >= 1900) return '1080p';
  if (s >= 700 || l >= 1260) return '720p';
  return `${s}p`;
}

/** "4K · 60" for a measured video (✦ when the app enhanced it), else null. */
export function qualityPill(f: EnhanceFileInfo): string | null {
  if (!f.width || !f.height) return null;
  return `${f.enhanced ? '✦ ' : ''}${sizeLabel(f.width, f.height)}${f.fps ? ` · ${Math.round(f.fps)}` : ''}`;
}

const videosOf = (x: EnhanceDownload): EnhanceFileInfo[] => x.files.filter((f) => f.kind === 'video');

/** The tile's pill: its lowest-quality measured video (the one most worth enhancing). */
function tileFile(x: EnhanceDownload): EnhanceFileInfo | undefined {
  const measured = videosOf(x).filter((f) => f.width && f.height);
  return measured.sort((a, b) => Math.min(a.width ?? 0, a.height ?? 0) - Math.min(b.width ?? 0, b.height ?? 0))[0];
}

/** Draws one Downloads tile's quality pill and enhance state. */
export function decorateTile(tile: HTMLElement, x: EnhanceDownload): void {
  const f = tileFile(x);
  const pill = f ? qualityPill(f) : null;
  let meta = tile.querySelector<HTMLElement>('.tn-m-meta');
  let q = tile.querySelector<HTMLElement>('[data-enhq]');
  if (pill) {
    if (!meta) {
      meta = document.createElement('span');
      meta.className = 'tn-m-meta';
      tile.querySelector('.tn-m-cap')?.before(meta);
    }
    if (!q) {
      q = document.createElement('b');
      q.dataset.enhq = '';
      meta.prepend(q);
    }
    const allDone = videosOf(x).every((v) => v.enhanced);
    q.textContent = allDone ? pill : pill.replace(/^✦ /, '');
  } else q?.remove();
  const st = enhanceState();
  const run = st.running?.id === x.id;
  const queued = st.queued.some((j) => j.id === x.id);
  const bad = videosOf(x).some((v) => enhanceFailed(x.id, v.name));
  let tag = tile.querySelector<HTMLElement>('.tn-m-enhst');
  const text = run && !st.paused ? 'Enhancing' : run || queued ? 'Queued' : bad ? 'Couldn’t enhance' : '';
  if (!text || st.unavailable) {
    tag?.remove();
    return;
  }
  if (!tag) {
    tag = document.createElement('span');
    tag.className = 'tn-m-enhst';
    tile.append(tag);
  }
  tag.classList.toggle('bad', text === 'Couldn’t enhance');
  tag.style.setProperty('--p', `${Math.round(st.fraction * 100)}%`);
  tag.innerHTML = text === 'Enhancing' ? `<i></i>${Math.round(st.fraction * 100)}%` : esc(text);
}

const PAUSE_TEXT = {
  user: 'Paused',
  hot: 'Paused: the phone is hot. Trying again soon',
  'low-power': 'Paused: Low Power Mode is on',
  background: 'Paused while the app was in the background',
} as const;

/** The status card (hidden when nothing is waiting, and where the phone can't enhance). */
export function drawCard(card: HTMLElement, list: EnhanceDownload[]): void {
  const st = enhanceState();
  const job = st.running ?? st.queued[0];
  if (!job || st.unavailable) {
    card.hidden = true;
    card.innerHTML = '';
    return;
  }
  card.hidden = false;
  const title = list.find((x) => x.id === job.id)?.post.title ?? 'Video';
  const pct = Math.round(st.fraction * 100);
  const n = Math.min(st.total, st.done + 1);
  const head = st.paused
    ? `<b>${esc(PAUSE_TEXT[st.paused])}</b> <em>· ${st.queued.length} waiting</em>`
    : `<b>Enhancing ${n} of ${st.total}</b> <em>· ${esc(title)} · ${pct}%</em>`;
  card.innerHTML = `<div class="tn-m-enhtop"><span>${head}</span><button type="button" class="btn alt" data-enh-pause>${st.paused ? 'Resume' : 'Pause'}</button></div><div class="tn-m-enhbar"><i style="width:${st.paused ? 0 : pct}%"></i></div><p>Keep the app open; best on the charger</p>`;
}

/** Enhance To + Smoothness pickers and the Enhance All button. */
export function headHtml(): string {
  const chev = icon('chevron.up.chevron.down', 11);
  return `<div class="tn-m-enh"><label class="tn-m-enhsel">Enhance to <b data-enh-target-label>4K</b>${chev}<select data-enh-target aria-label="Enhance to"><option value="4k">4K</option><option value="1440p">1440p</option><option value="off">Off (keep original)</option></select></label><label class="tn-m-enhsel" data-enh-fps-wrap hidden>Smoothness <b data-enh-fps-label>60 fps</b>${chev}<select data-enh-fps aria-label="Smoothness"><option value="60">60 fps</option><option value="120">120 fps</option></select></label><button type="button" class="btn alt" data-enh-all>✦ Enhance All</button></div>`;
}

/** Wires the pickers (they save the ERO settings) and Enhance All. */
export function wireHead(head: HTMLElement, list: () => EnhanceDownload[], redraw: () => void): void {
  const target = head.querySelector('[data-enh-target]') as HTMLSelectElement;
  const targetLabel = head.querySelector('[data-enh-target-label]') as HTMLElement;
  const fps = head.querySelector('[data-enh-fps]') as HTMLSelectElement;
  const fpsLabel = head.querySelector('[data-enh-fps-label]') as HTMLElement;
  const fpsWrap = head.querySelector('[data-enh-fps-wrap]') as HTMLElement;
  void Promise.all([enhancePrefs(), enhanceCaps()]).then(([p, caps]) => {
    target.value = p.target;
    targetLabel.textContent = TARGET_LABEL[p.target];
    fps.value = String(p.fps);
    fpsLabel.textContent = `${p.fps} fps`;
    fpsWrap.hidden = caps.maxFps < 120;
  });
  target.addEventListener('change', () => {
    const v = target.value as EnhanceTargetPref;
    targetLabel.textContent = TARGET_LABEL[v] ?? '4K';
    void callCore('media.setPrefs', { enhanceTarget: v }).catch(() => undefined);
  });
  fps.addEventListener('change', () => {
    fpsLabel.textContent = `${fps.value} fps`;
    void callCore('media.setPrefs', { enhanceFps: Number(fps.value) === 120 ? 120 : 60 }).catch(() => undefined);
  });
  head.querySelector('[data-enh-all]')?.addEventListener('click', () => void enhanceAll(list()).then(redraw));
}

/** Measures videos with no size on record yet (older downloads), keeping what it reads. */
async function measureMissing(list: EnhanceDownload[]): Promise<void> {
  for (const x of list) {
    for (const f of videosOf(x)) {
      if (f.width && f.height) continue;
      const info = await measure(x.id, f.name);
      if (!info) continue;
      Object.assign(f, info);
      await callCore('media.downloadUpdate', { id: x.id, name: f.name, ...info }).catch(() => undefined);
    }
  }
}

/** Why this phone can't enhance, or null when it can. */
async function cantEnhance(): Promise<string | null> {
  return (await enhanceCaps()).enhance ? null : 'Enhancing needs iOS 26 on this iPhone';
}

async function enhanceAll(list: EnhanceDownload[]): Promise<void> {
  const { target, fps } = await enhancePrefs();
  if (target === 'off') {
    toast('Pick a size in Enhance To first');
    return;
  }
  const why = await cantEnhance();
  if (why) {
    toast(why);
    return;
  }
  await measureMissing(list);
  const jobs: EnhanceJob[] = list.flatMap((x) => videosOf(x).filter((f) => needsEnhance(f, target, fps)).map((f) => ({ id: x.id, name: f.name, target })));
  const added = jobs.length ? await queueEnhance(jobs) : 0;
  const waiting = enhanceState().queued.length;
  if (added) toast(`Enhancing ${added} video${added === 1 ? '' : 's'}`);
  else toast(waiting ? 'Those videos are already queued' : `All downloads are already at ${TARGET_LABEL[target]} · ${fps}`);
}

/** Queues a download's videos for `target` (the long-press sheet); front = Try Again. */
async function enhanceOne(x: EnhanceDownload, target: '4k' | '1440p', front: boolean, only?: (f: EnhanceFileInfo) => boolean): Promise<void> {
  const why = await cantEnhance();
  if (why) {
    toast(why);
    return;
  }
  await measureMissing([x]);
  const { fps } = await enhancePrefs();
  const files = videosOf(x).filter((f) => (only ? only(f) : needsEnhance(f, target, fps)));
  if (!files.length) {
    toast(`Already at ${TARGET_LABEL[target]} · ${fps}`);
    return;
  }
  const added = await queueEnhance(files.map((f) => ({ id: x.id, name: f.name, target })), front);
  toast(added ? `Enhancing to ${TARGET_LABEL[target]}` : 'Already queued');
}

/** The long-press sheet of a Downloads tile. */
export async function tileSheet(x: EnhanceDownload, remove: () => Promise<void>): Promise<void> {
  const vids = videosOf(x);
  const failedOnes = vids.filter((f) => enhanceFailed(x.id, f.name));
  const f = tileFile(x);
  const pill = f ? qualityPill(f) : null;
  const bytes = x.files.reduce((a, v) => a + v.bytes, 0);
  const kept = vids.some((v) => v.fpsKept) ? ' · smoothness not available on this phone' : '';
  const message = `${pill ? `${pill.replace(/^✦ /, '')}${f?.enhanced ? ' · enhanced' : ''} · ` : ''}${bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`}${kept}`;
  type Act = { title: string; destructive?: boolean; run: () => Promise<void> };
  const { target } = await enhancePrefs();
  const retryTarget = target === 'off' ? '4k' : target;
  const acts: Act[] = [];
  if (failedOnes.length) acts.push({ title: 'Try Again', run: () => enhanceOne(x, retryTarget, true, (v) => failedOnes.includes(v)) });
  if (vids.length) {
    acts.push({ title: 'Enhance to 4K', run: () => enhanceOne(x, '4k', false) });
    acts.push({ title: 'Enhance to 1440p', run: () => enhanceOne(x, '1440p', false) });
  }
  acts.push({
    title: 'Remove Download',
    destructive: true,
    run: async () => {
      if (await confirmStep('Remove Download?', 'The files are deleted from this phone.', 'Remove')) await remove();
    },
  });
  const pick = await actionSheet({ title: x.post.title || 'Download', message, actions: acts.map(({ title, destructive }) => ({ title, ...(destructive ? { destructive } : {}) })), cancel: 'Cancel' });
  await acts[pick]?.run();
}

/**
 * Hold a tile for its sheet. Returns a function the page's click handler asks first: true while a hold has just
 * opened the sheet (that tap must not also open the video).
 */
export function wireLongPress(root: HTMLElement, find: (tile: HTMLElement) => EnhanceDownload | undefined, remove: (x: EnhanceDownload) => Promise<void>, onHold: () => void): () => boolean {
  let timer = 0;
  let sx = 0;
  let sy = 0;
  let suppressUntil = 0;
  const cancel = (): void => {
    clearTimeout(timer);
    timer = 0;
  };
  root.addEventListener('pointerdown', (ev) => {
    const tile = (ev.target as Element).closest<HTMLElement>('[data-didx]');
    if (!tile || ev.button !== 0 || !ev.isPrimary) return;
    cancel();
    sx = ev.clientX;
    sy = ev.clientY;
    timer = window.setTimeout(() => {
      timer = 0;
      const x = find(tile);
      if (!x) return;
      suppressUntil = Date.now() + 800;
      onHold();
      void tileSheet(x, () => remove(x)).catch((err: unknown) => toast(String((err as Error | null)?.message ?? err), true));
    }, LONG_PRESS_MS);
  });
  root.addEventListener('pointermove', (ev) => {
    if (timer && (Math.abs(ev.clientX - sx) > 10 || Math.abs(ev.clientY - sy) > 10)) cancel();
  });
  root.addEventListener('pointerup', cancel);
  root.addEventListener('pointercancel', cancel);
  root.addEventListener('contextmenu', (ev) => ev.preventDefault());
  return () => Date.now() < suppressUntil;
}

/** Adds the styles once and keeps `draw` called on every queue change until `dispose` runs. */
export function watchEnhance(draw: () => void): () => void {
  if (!style) {
    style = document.head.appendChild(document.createElement('style'));
    style.textContent = CSS;
  }
  enhanceWatchers.add(draw);
  return () => enhanceWatchers.delete(draw);
}

export { pauseEnhance, resumeEnhance };
