/**
 * ERO › Downloads › Enhance, on screen: the Enhance To, Smoothness, "Enhance downloads" and "Download on" (Wi-Fi only)
 * pickers and Enhance All (top of Downloads); the download queue card ("Downloading 6 at once · 42 of 300 · 18 MB/s ·
 * about 9 min left", a bar per running post, the posts in line with Move to Front / Remove, Pause / Resume and Stop
 * All; download-queue.ts) and, separately, the enhance status card
 * ("Enhancing 2 of 5 · title · 43%" or a calm "Enhancing when cool & charging · 3 waiting"); each video tile's real
 * quality pill ("4K · 60", ✦ once enhanced) with Queued / a progress ring / "Couldn't enhance", and the long-press
 * sheet. The work itself is in the two queues; this file only draws them and turns taps into queue calls.
 */
import { actionSheet } from '@v1/ui/state/actions.ts';
import { callCore } from '../capacitor-client.ts';
import { confirmStep, esc, icon, toast } from '../native/panel.ts';
import { downloadQueue, setWifiOnly, wifiOnly } from './download-queue.ts';
import {
  type EnhanceFileInfo,
  type EnhanceJob,
  type EnhancePause,
  type EnhanceTargetPref,
  enhanceCaps,
  enhanceFailed,
  enhancePrefs,
  enhanceState,
  type EnhanceWhen,
  enhanceWatchers,
  enhanceWhen,
  cachedPrefs,
  measure,
  needsEnhance,
  pauseEnhance,
  queueEnhance,
  resumeEnhance,
  setEnhanceWhen,
  shortLabel,
  skipReason,
} from './enhance-queue.ts';

/** The parts of a download this file reads. */
export interface EnhanceDownload {
  id: string;
  post: { title: string };
  files: EnhanceFileInfo[];
}

const TARGET_LABEL: Record<EnhanceTargetPref, string> = { '4k': '4K', '1440p': '1440p', off: 'Off' };
const WHEN_LABEL: Record<EnhanceWhen, string> = { charging: 'When charging', always: 'Always', off: 'Off' };
/** Posts in line listed on the download card before "and N more". */
const LINE_SHOWN = 8;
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
.tn-m-enhst.skip{background:rgba(0,0,0,.45);color:rgba(255,255,255,.85);font-weight:500;max-width:calc(100% - 16px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tn-m-enhnote{flex-basis:100%;margin:0;font-size:var(--fs-footnote,13px);color:var(--label-2)}
.tn-m-dlq{list-style:none;margin:8px 0 0;padding:0}
.tn-m-dlq li{display:flex;align-items:center;gap:6px;min-height:34px;border-top:.5px solid var(--separator,rgba(128,128,128,.3))}
.tn-m-dlq li span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--fs-subhead,15px)}
.tn-m-dlq li button{flex:none;min-width:34px;min-height:34px;border:0;border-radius:17px;background:transparent;color:var(--tint);display:flex;align-items:center;justify-content:center}
.tn-m-dlq li button:active{opacity:.5}
.tn-m-dlbtns{display:flex;gap:8px}
.tn-m-dlq li{position:relative}
.tn-m-dlpct{flex:none;font-style:normal;font-size:var(--fs-footnote,13px);color:var(--label-2);font-variant-numeric:tabular-nums}
.tn-m-dlrow{position:absolute;left:0;bottom:0;height:2px;background:var(--tint);border-radius:1px}
.tn-m-enhst i{width:14px;height:14px;border-radius:50%;background:conic-gradient(var(--tint) var(--p,0%),rgba(255,255,255,.3) 0);
  -webkit-mask:radial-gradient(circle,transparent 4px,#000 4.5px);mask:radial-gradient(circle,transparent 4px,#000 4.5px)}
`;
let style: HTMLStyleElement | null = null;

/** The size a video reads as (by its short side, or its long side for very wide or tall ones). */
export const sizeLabel = shortLabel;

/** Why each measured video of a download isn't enhanced ("Already sharp: 1080p"), under the current settings. */
function skipReasons(x: EnhanceDownload): string[] {
  const p = cachedPrefs();
  const target = p.target === 'off' ? '1440p' : p.target;
  return videosOf(x).flatMap((f) => {
    const why = skipReason(f, target, p.fps, x.id);
    return why ? [why] : [];
  });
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
  // Nothing waiting: say why the videos stay as they are (only when every video has a reason).
  const reasons = run || queued || bad ? [] : skipReasons(x);
  const why = reasons.length && reasons.length === videosOf(x).length ? reasons[0] : '';
  const text = run && !st.paused ? 'Enhancing' : run || queued ? 'Queued' : bad ? 'Couldn’t enhance' : (why ?? '');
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
  tag.classList.toggle('skip', text === why);
  tag.style.setProperty('--p', `${Math.round(st.fraction * 100)}%`);
  tag.innerHTML = text === 'Enhancing' ? `<i></i>${Math.round(st.fraction * 100)}%` : esc(text);
}

/** Why the enhance queue waits, in calm words (never an error). */
const WAIT_TEXT: Record<Exclude<EnhancePause, null>, string> = {
  user: 'Enhance paused',
  hot: 'Enhancing when cool',
  'low-power': 'Enhancing after Low Power Mode',
  background: 'Enhancing when the app is open',
  charging: 'Enhancing when cool & charging',
  download: 'Enhancing after the downloads',
  playing: 'Enhancing after the video',
};

/** The download queue's card: hidden when nothing is in line. */
function downloadCardHtml(list: EnhanceDownload[]): string {
  const st = downloadQueue.state();
  if (!st.running.length && !st.waiting.length) {
    return st.lastSkip ? `<div class="tn-m-enhcard" data-dlq-card><p style="margin:0">Skipped “${esc(st.lastSkip.title)}”: ${esc(st.lastSkip.reason)}</p></div>` : '';
  }
  const inLine = st.waiting.length + st.running.length;
  // Overall progress: posts done plus the running ones' share.
  const share = st.running.reduce((a, r) => a + r.fraction, 0);
  const pct = st.total ? Math.round(((st.done + share) / st.total) * 100) : 0;
  const bits = [`${st.done} of ${st.total}`];
  if (st.rate > 0) bits.push(rateLabel(st.rate));
  if (st.etaSec !== null && st.etaSec > 0) bits.push(`about ${etaLabel(st.etaSec)} left`);
  const head = st.paused
    ? `<b>Downloads paused</b> <em>· ${inLine} in line</em>`
    : st.blocked && !st.running.length
      ? `<b>${esc(st.blocked)}</b> <em>· ${inLine} in line</em>`
      : `<b>Downloading ${st.running.length} at once</b> <em>· ${bits.join(' · ')}</em>`;
  const titleOf = (id: string, fallback: string): string => list.find((x) => x.id === id)?.post.title || fallback || 'Post';
  const runRows = st.running
    .map(
      (r) =>
        `<li><span>${esc(titleOf(r.item.id, r.item.post.title))}</span><em class="tn-m-dlpct">${Math.round(r.fraction * 100)}%</em><button type="button" data-dlq-remove="${esc(r.item.id)}" aria-label="Stop this download">${icon('xmark', 14)}</button><i class="tn-m-dlrow" style="width:${Math.round(r.fraction * 100)}%"></i></li>`,
    )
    .join('');
  const rows = st.waiting
    .slice(0, LINE_SHOWN)
    .map(
      (x) =>
        `<li><span>${esc(titleOf(x.id, x.post.title))}</span><button type="button" data-dlq-front="${esc(x.id)}" aria-label="Move to front">${icon('arrow.up.to.line', 15)}</button><button type="button" data-dlq-remove="${esc(x.id)}" aria-label="Remove from downloads">${icon('xmark', 14)}</button></li>`,
    )
    .join('');
  const more = st.waiting.length > LINE_SHOWN ? `<p>and ${st.waiting.length - LINE_SHOWN} more</p>` : '';
  const tip = wifiOnly() ? 'Several at once on Wi-Fi · keeps going on other screens' : 'Several at once · keeps going on other screens';
  return `<div class="tn-m-enhcard" data-dlq-card><div class="tn-m-enhtop"><span>${head}</span><span class="tn-m-dlbtns" style="flex:none"><button type="button" class="btn alt" data-dlq-pause>${st.paused ? 'Resume' : 'Pause'}</button><button type="button" class="btn alt" data-dlq-stop>Stop All</button></span></div><div class="tn-m-enhbar"><i style="width:${st.paused ? 0 : pct}%"></i></div><ul class="tn-m-dlq">${runRows}${rows}</ul>${more}<p>${tip}</p></div>`;
}

/** "18 MB/s", "650 KB/s". */
function rateLabel(bytesPerSec: number): string {
  return bytesPerSec >= 1e6 ? `${(bytesPerSec / 1e6).toFixed(bytesPerSec >= 1e7 ? 0 : 1)} MB/s` : `${Math.max(1, Math.round(bytesPerSec / 1e3))} KB/s`;
}

/** "9 min", "1 h 20 min", "40 s". */
function etaLabel(sec: number): string {
  if (sec < 60) return `${Math.max(5, Math.round(sec / 5) * 5)} s`;
  const min = Math.round(sec / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** The enhance card: hidden when nothing is waiting, and where the phone can't enhance. */
function enhanceCardHtml(list: EnhanceDownload[]): string {
  const st = enhanceState();
  const job = st.running ?? st.queued[0];
  if (!job || st.unavailable) return '';
  const title = list.find((x) => x.id === job.id)?.post.title ?? 'Video';
  const pct = Math.round(st.fraction * 100);
  const n = Math.min(st.total, st.done + 1);
  const verb = job.convert ? 'Converting' : 'Enhancing';
  const head = st.paused
    ? `<b>${esc(WAIT_TEXT[st.paused])}</b> <em>· ${st.queued.length} waiting</em>`
    : `<b>${verb} ${n} of ${st.total}</b> <em>· ${esc(title)} · ${pct}%</em>`;
  const tip = st.when === 'charging' ? 'Runs while the phone charges and stays cool' : 'Best on the charger; it slows down when the phone warms up';
  return `<div class="tn-m-enhcard" data-enhc><div class="tn-m-enhtop"><span>${head}</span><button type="button" class="btn alt" data-enh-toggle>${st.paused === 'user' ? 'Resume' : 'Pause'}</button></div><div class="tn-m-enhbar"><i style="width:${st.paused ? 0 : pct}%"></i></div><p>${tip}</p></div>`;
}

const wiredCards = new WeakSet<HTMLElement>();

/** The download queue card, then the enhance card (each hidden when it has nothing to show). */
export function drawCard(card: HTMLElement, list: EnhanceDownload[]): void {
  if (!wiredCards.has(card)) {
    wiredCards.add(card);
    card.addEventListener('click', (ev) => {
      const t = ev.target as Element;
      const front = t.closest<HTMLElement>('[data-dlq-front]');
      const remove = t.closest<HTMLElement>('[data-dlq-remove]');
      if (front?.dataset.dlqFront) downloadQueue.toFront(front.dataset.dlqFront);
      else if (remove?.dataset.dlqRemove) downloadQueue.remove(remove.dataset.dlqRemove);
      else if (t.closest('[data-enh-toggle]')) {
        // Pause/Resume is the user's own pause only (waiting for the charger or a cooler phone is not a pause).
        if (enhanceState().paused === 'user') resumeEnhance();
        else pauseEnhance();
      } else if (t.closest('[data-dlq-pause]')) {
        if (downloadQueue.state().paused) downloadQueue.resume();
        else downloadQueue.pause();
      } else if (t.closest('[data-dlq-stop]')) {
        void confirmStep('Stop All Downloads?', 'The posts waiting in line are removed. Finished downloads stay.', 'Stop All').then((ok) => {
          if (ok) downloadQueue.stopAll();
        });
      }
    });
    // The download queue redraws this card too (it is drawn by the enhance watcher otherwise).
    const redraw = (): void => {
      if (!card.isConnected) {
        downloadQueue.watchers.delete(redraw);
        return;
      }
      drawCard(card, lastList.get(card) ?? []);
    };
    downloadQueue.watchers.add(redraw);
  }
  lastList.set(card, list);
  const html = downloadCardHtml(list) + enhanceCardHtml(list);
  card.hidden = html === '';
  card.innerHTML = html;
}
const lastList = new WeakMap<HTMLElement, EnhanceDownload[]>();

/** Enhance To + Smoothness pickers and the Enhance All button. */
export function headHtml(): string {
  const chev = icon('chevron.up.chevron.down', 11);
  return `<div class="tn-m-enh"><label class="tn-m-enhsel">Enhance to <b data-enh-target-label>1440p</b>${chev}<select data-enh-target aria-label="Enhance to"><option value="1440p">1440p</option><option value="4k">4K (for TV, slower)</option><option value="off">Off (keep original)</option></select></label><label class="tn-m-enhsel" data-enh-fps-wrap hidden>Smoothness <b data-enh-fps-label>60 fps</b>${chev}<select data-enh-fps aria-label="Smoothness"><option value="60">60 fps</option><option value="120">120 fps (slower, hotter)</option></select></label><label class="tn-m-enhsel">Enhance downloads <b data-enh-when-label>When charging</b>${chev}<select data-enh-when aria-label="Enhance downloads"><option value="charging">When charging</option><option value="always">Always</option><option value="off">Off (manual only)</option></select></label><label class="tn-m-enhsel">Download on <b data-dl-net-label>Wi-Fi only</b>${chev}<select data-dl-net aria-label="Download on"><option value="wifi">Wi-Fi only</option><option value="any">Wi-Fi and cellular</option></select></label><button type="button" class="btn alt" data-enh-all>✦ Enhance All</button><p class="tn-m-enhnote" data-enh-fps-note hidden>120 fps takes about twice as long as 60 and runs the phone hotter.</p></div>`;
}

/** Wires the pickers (they save the ERO settings) and Enhance All. */
export function wireHead(head: HTMLElement, list: () => EnhanceDownload[], redraw: () => void): void {
  const target = head.querySelector('[data-enh-target]') as HTMLSelectElement;
  const targetLabel = head.querySelector('[data-enh-target-label]') as HTMLElement;
  const fps = head.querySelector('[data-enh-fps]') as HTMLSelectElement;
  const fpsLabel = head.querySelector('[data-enh-fps-label]') as HTMLElement;
  const fpsWrap = head.querySelector('[data-enh-fps-wrap]') as HTMLElement;
  const fpsNote = head.querySelector('[data-enh-fps-note]') as HTMLElement;
  const when = head.querySelector('[data-enh-when]') as HTMLSelectElement;
  const whenLabel = head.querySelector('[data-enh-when-label]') as HTMLElement;
  const netSel = head.querySelector('[data-dl-net]') as HTMLSelectElement;
  const netLabel = head.querySelector('[data-dl-net-label]') as HTMLElement;
  netSel.value = wifiOnly() ? 'wifi' : 'any';
  netLabel.textContent = wifiOnly() ? 'Wi-Fi only' : 'Wi-Fi and cellular';
  netSel.addEventListener('change', () => {
    const only = netSel.value !== 'any';
    netLabel.textContent = only ? 'Wi-Fi only' : 'Wi-Fi and cellular';
    setWifiOnly(only);
    redraw();
  });
  when.value = enhanceWhen();
  whenLabel.textContent = WHEN_LABEL[enhanceWhen()];
  when.addEventListener('change', () => {
    const v: EnhanceWhen = when.value === 'always' || when.value === 'off' ? when.value : 'charging';
    whenLabel.textContent = WHEN_LABEL[v];
    setEnhanceWhen(v);
    redraw();
  });
  void Promise.all([enhancePrefs(), enhanceCaps()]).then(([p, caps]) => {
    target.value = p.target;
    targetLabel.textContent = TARGET_LABEL[p.target];
    fps.value = String(p.fps);
    fpsLabel.textContent = `${p.fps} fps`;
    fpsWrap.hidden = caps.maxFps < 120;
    fpsNote.hidden = caps.maxFps < 120;
  });
  target.addEventListener('change', () => {
    const v = target.value as EnhanceTargetPref;
    targetLabel.textContent = TARGET_LABEL[v] ?? '1440p';
    void callCore('media.setPrefs', { enhanceTarget: v })
      .catch(() => undefined)
      .then(() => enhancePrefs())
      .then(redraw);
  });
  fps.addEventListener('change', () => {
    fpsLabel.textContent = `${fps.value} fps`;
    void callCore('media.setPrefs', { enhanceFps: Number(fps.value) === 120 ? 120 : 60 })
      .catch(() => undefined)
      .then(() => enhancePrefs())
      .then(redraw);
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
  const jobs: EnhanceJob[] = list.flatMap((x) => videosOf(x).filter((f) => needsEnhance(f, target, fps, x.id)).map((f) => ({ id: x.id, name: f.name, target })));
  const added = jobs.length ? await queueEnhance(jobs) : 0;
  const waiting = enhanceState().queued.length;
  if (added) toast(`Enhancing ${added} video${added === 1 ? '' : 's'}`);
  else if (waiting) toast('Those videos are already queued');
  else {
    // Nothing to do: say why in counts (sharp already, smooth already, enhanced before).
    const reasons = list.flatMap((x) => videosOf(x).map((f) => skipReason(f, target, fps, x.id) ?? ''));
    const sharp = reasons.filter((r) => r.startsWith('Already sharp')).length;
    const smooth = reasons.filter((r) => r.startsWith('Already smooth')).length;
    const done = reasons.filter((r) => r.startsWith('Enhanced') || r.startsWith('Converted')).length;
    const bits = [sharp && `${sharp} already sharp`, smooth && `${smooth} already smooth`, done && `${done} enhanced before`].filter(Boolean);
    toast(bits.length ? `Nothing to enhance: ${bits.join(', ')}` : 'Nothing to enhance');
  }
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
  // A tap on this download: files the enhancer finished before may run again (when they still need it).
  const files = videosOf(x).filter((f) => (only ? only(f) : needsEnhance(f, target, fps, x.id, true)));
  if (!files.length) {
    const first = videosOf(x)[0];
    const why = first ? skipReason({ ...first, enhanced: undefined }, target, fps) : null;
    toast(why ?? `Already at ${TARGET_LABEL[target]} · ${fps}`);
    return;
  }
  const added = await queueEnhance(files.map((f) => ({ id: x.id, name: f.name, target, tapped: true })), front);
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
  const reasons = [...new Set(skipReasons(x))];
  const message = `${pill ? `${pill.replace(/^✦ /, '')}${f?.enhanced ? ' · enhanced' : ''} · ` : ''}${bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`}${kept}${reasons.length ? `\n${reasons.join('\n')}` : ''}`;
  type Act = { title: string; destructive?: boolean; run: () => Promise<void> };
  const { target } = await enhancePrefs();
  const retryTarget = target === 'off' ? '1440p' : target;
  const acts: Act[] = [];
  if (failedOnes.length) acts.push({ title: 'Try Again', run: () => enhanceOne(x, retryTarget, true, (v) => failedOnes.includes(v)) });
  if (vids.length) {
    acts.push({ title: 'Enhance to 1440p', run: () => enhanceOne(x, '1440p', false) });
    acts.push({ title: 'Enhance to 4K (for TV, slower)', run: () => enhanceOne(x, '4k', false) });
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
