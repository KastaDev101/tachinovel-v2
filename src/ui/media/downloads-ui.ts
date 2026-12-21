/**
 * ERO › Downloads, on screen: the "Download on" picker (Wi-Fi only / Wi-Fi and cellular) at the top; the download queue
 * card ("Downloading 6 at once · 42 of 300 · 18 MB/s · about 9 min left", a bar per running post, the posts in line
 * with Move to Front / Remove, Pause / Resume and Stop All; download-queue.ts); each video tile's real quality pill
 * ("1080p · 30", read from the saved file: download-measure.ts) and the long-press sheet (size, Upgrade to 60 fps,
 * Remove Download; 60 fps copies: fps60-ui.ts). The
 * work itself is in the queue; this file only draws it and turns taps into queue calls.
 */
import { actionSheet } from '@v1/ui/state/actions.ts';
import { confirmStep, esc, icon } from '../native/panel.ts';
import { shortLabel } from './download-measure.ts';
import { downloadQueue, setWifiOnly, wifiOnly, type DlRunning } from './download-queue.ts';

/** The fields of a downloaded file the screen reads. */
export interface DownloadFileInfo {
  name: string;
  kind: 'photo' | 'video';
  bytes: number;
  width?: number;
  height?: number;
  fps?: number;
  /** Made 60 fps on this iPhone (core media/fps60.ts), not the site's own frame rate. */
  made60?: boolean;
}

/** The parts of a download this file reads. */
export interface ShownDownload {
  id: string;
  post: { title: string };
  files: DownloadFileInfo[];
}

/** Posts in line listed on the download card before "and N more". */
const LINE_SHOWN = 8;
const LONG_PRESS_MS = 480;

const CSS = `
.tn-m-dlhead{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px}
.tn-m-dlsel{position:relative;display:inline-flex;align-items:center;gap:5px;min-height:34px;padding:0 12px;border-radius:17px;background:var(--bg-grouped-2);color:var(--label);
  font-size:var(--fs-subhead,15px);white-space:nowrap}
.tn-m-dlsel b{font-weight:600;color:var(--tint)}
.tn-m-dlsel .icon{color:var(--label-2)}
.tn-m-dlsel select{position:absolute;inset:0;width:100%;height:100%;opacity:0;font-size:16px;-webkit-appearance:none;appearance:none}
.tn-m-dlsel:active{opacity:.6}
.tn-m-dlcard{margin-top:12px;padding:12px 14px;border-radius:14px;background:var(--bg-grouped-2)}
.tn-m-dltop{display:flex;align-items:center;gap:10px}
.tn-m-dltop span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--fs-subhead,15px)}
.tn-m-dltop span em{font-style:normal;color:var(--label-2)}
.tn-v .tn-m-dltop .btn{flex:none;width:auto;margin:0;min-height:30px;padding:0 12px}
.tn-m-dlbar{height:3px;margin-top:10px;border-radius:2px;background:var(--fill-3);overflow:hidden}
.tn-m-dlbar i{display:block;height:100%;background:var(--tint);transition:width .3s linear}
.tn-m-dlcard p{margin:8px 0 0;font-size:var(--fs-footnote,13px);color:var(--label-2)}
.tn-m-dlq{list-style:none;margin:8px 0 0;padding:0}
.tn-m-dlq li{position:relative;display:flex;align-items:center;gap:6px;min-height:34px;border-top:.5px solid var(--separator,rgba(128,128,128,.3))}
.tn-m-dlq li span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--fs-subhead,15px)}
.tn-m-dlq li button{flex:none;min-width:34px;min-height:34px;border:0;border-radius:17px;background:transparent;color:var(--tint);display:flex;align-items:center;justify-content:center}
.tn-m-dlq li button:active{opacity:.5}
.tn-m-dlbtns{display:flex;gap:8px}
.tn-m-dlpct{flex:none;font-style:normal;font-size:var(--fs-footnote,13px);color:var(--label-2);font-variant-numeric:tabular-nums}
.tn-m-dlrow{position:absolute;left:0;bottom:0;height:2px;background:var(--tint);border-radius:1px}
.tn-m-f60{margin-top:12px}
.tn-v .tn-m-f60 .btn{width:auto;margin:0;min-height:34px;padding:0 14px}
.tn-m-f60note{margin:8px 0 0;font-size:var(--fs-footnote,13px);color:var(--label-2)}
`;
let style: HTMLStyleElement | null = null;

/** The size a video reads as (by its short side, or its long side for very wide or tall ones). */
export const sizeLabel = shortLabel;

/** "1080p · 30" for a measured video, else null. */
export function qualityPill(f: DownloadFileInfo): string | null {
  if (!f.width || !f.height) return null;
  return `${sizeLabel(f.width, f.height)}${f.fps ? ` · ${Math.round(f.fps)}` : ''}`;
}

const videosOf = (x: ShownDownload): DownloadFileInfo[] => x.files.filter((f) => f.kind === 'video');

/** The tile's pill: its lowest-quality measured video. */
function tileFile(x: ShownDownload): DownloadFileInfo | undefined {
  const measured = videosOf(x).filter((f) => f.width && f.height);
  return measured.sort((a, b) => Math.min(a.width ?? 0, a.height ?? 0) - Math.min(b.width ?? 0, b.height ?? 0))[0];
}

/** Draws one Downloads tile's quality pill. */
export function decorateTile(tile: HTMLElement, x: ShownDownload): void {
  const f = tileFile(x);
  const pill = f ? qualityPill(f) : null;
  let meta = tile.querySelector<HTMLElement>('.tn-m-meta');
  let q = tile.querySelector<HTMLElement>('[data-dlq-pill]');
  if (!pill) {
    q?.remove();
    return;
  }
  if (!meta) {
    meta = document.createElement('span');
    meta.className = 'tn-m-meta';
    tile.querySelector('.tn-m-cap')?.before(meta);
  }
  if (!q) {
    q = document.createElement('b');
    q.dataset.dlqPill = '';
    meta.prepend(q);
  }
  q.textContent = pill;
}

/** The download queue's card: hidden when nothing is in line. */
function downloadCardHtml(list: ShownDownload[]): string {
  const st = downloadQueue.state();
  if (!st.running.length && !st.waiting.length) {
    return st.lastSkip ? `<div class="tn-m-dlcard" data-dlq-card><p style="margin:0">Skipped “${esc(st.lastSkip.title)}”: ${esc(st.lastSkip.reason)}</p></div>` : '';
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
        `<li><span>${esc(titleOf(r.item.id, r.item.post.title))}</span><em class="tn-m-dlpct" data-dlq-phase="${esc(r.phase ?? 'download')}">${esc(phaseLabel(r.phase, r.until) ?? `${Math.round(r.fraction * 100)}%`)}</em><button type="button" data-dlq-remove="${esc(r.item.id)}" aria-label="Stop this download">${icon('xmark', 14)}</button><i class="tn-m-dlrow" style="width:${Math.round(r.fraction * 100)}%"></i></li>`,
    )
    .join('');
  const rows = st.waiting
    .slice(0, LINE_SHOWN)
    .map(
      (x) =>
        `<li><span>${esc(titleOf(x.id, x.post.title))}</span>${x.retryAt && x.retryAt > Date.now() ? `<em class="tn-m-dlpct" data-dlq-retry-at>retry in ${esc(waitLabel(x.retryAt - Date.now()))}</em>` : ''}<button type="button" data-dlq-front="${esc(x.id)}" aria-label="Move to front">${icon('arrow.up.to.line', 15)}</button><button type="button" data-dlq-remove="${esc(x.id)}" aria-label="Remove from downloads">${icon('xmark', 14)}</button></li>`,
    )
    .join('');
  const more = st.waiting.length > LINE_SHOWN ? `<p>and ${st.waiting.length - LINE_SHOWN} more</p>` : '';
  const tip = wifiOnly() ? 'Several at once on Wi-Fi · keeps going on other screens' : 'Several at once · keeps going on other screens';
  return `<div class="tn-m-dlcard" data-dlq-card><div class="tn-m-dltop"><span>${head}</span><span class="tn-m-dlbtns" style="flex:none"><button type="button" class="btn alt" data-dlq-pause>${st.paused ? 'Resume' : 'Pause'}</button><button type="button" class="btn alt" data-dlq-stop>Stop All</button></span></div><div class="tn-m-dlbar"><i style="width:${st.paused ? 0 : pct}%"></i></div><ul class="tn-m-dlq">${runRows}${rows}</ul>${more}<p>${tip}</p></div>`;
}

/** A running post's step when it isn't moving bytes ("address", "site limit · 4 min"); null while downloading. */
export function phaseLabel(phase: DlRunning['phase'], until?: number): string | null {
  switch (phase) {
    case 'start':
      return 'starting';
    case 'post':
      return 'post page';
    case 'address':
      return 'address';
    case 'site-wait':
      return until && until > Date.now() ? `site limit · ${waitLabel(until - Date.now())}` : 'site limit';
    case 'finishing':
      return 'finishing';
    case 'record':
      return 'saving';
    case 'download':
    case undefined:
      return null;
  }
}

/** "40 s", "12 min", "1 h 5 min". */
function waitLabel(ms: number): string {
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return `${sec} s`;
  const min = Math.round(sec / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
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

const wiredCards = new WeakSet<HTMLElement>();
const lastList = new WeakMap<HTMLElement, ShownDownload[]>();

/** The download queue card (hidden when it has nothing to show); redrawn by the queue itself. */
export function drawCard(card: HTMLElement, list: ShownDownload[]): void {
  if (!wiredCards.has(card)) {
    wiredCards.add(card);
    card.addEventListener('click', (ev) => {
      const t = ev.target as Element;
      const front = t.closest<HTMLElement>('[data-dlq-front]');
      const remove = t.closest<HTMLElement>('[data-dlq-remove]');
      if (front?.dataset.dlqFront) downloadQueue.toFront(front.dataset.dlqFront);
      else if (remove?.dataset.dlqRemove) downloadQueue.remove(remove.dataset.dlqRemove);
      else if (t.closest('[data-dlq-pause]')) {
        if (downloadQueue.state().paused) downloadQueue.resume();
        else downloadQueue.pause();
      } else if (t.closest('[data-dlq-stop]')) {
        void confirmStep('Stop All Downloads?', 'The posts waiting in line are removed. Finished downloads stay.', 'Stop All').then((ok) => {
          if (ok) downloadQueue.stopAll();
        });
      }
    });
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
  const html = downloadCardHtml(list);
  card.hidden = html === '';
  card.innerHTML = html;
}

/** The "Download on" picker. */
export function headHtml(): string {
  const chev = icon('chevron.up.chevron.down', 11);
  return `<div class="tn-m-dlhead"><label class="tn-m-dlsel">Download on <b data-dl-net-label>Wi-Fi only</b>${chev}<select data-dl-net aria-label="Download on"><option value="wifi">Wi-Fi only</option><option value="any">Wi-Fi and cellular</option></select></label></div>`;
}

/** Wires the "Download on" picker (it saves the setting). */
export function wireHead(head: HTMLElement, redraw: () => void): void {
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
}

/**
 * The long-press sheet of a Downloads tile: what it is, Upgrade to 60 fps (when `upgrade` is given: a video of it is
 * under 50 fps and not in line yet), and Remove Download.
 */
export async function tileSheet(x: ShownDownload, remove: () => Promise<void>, upgrade?: (() => Promise<void>) | null): Promise<void> {
  const f = tileFile(x);
  const pill = f ? qualityPill(f) : null;
  const bytes = x.files.reduce((a, v) => a + v.bytes, 0);
  const made = videosOf(x).some((v) => v.made60);
  const message = `${pill ? `${pill} · ` : ''}${bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`}${made ? ' · 60 fps made on this iPhone' : ''}`;
  const actions = [...(upgrade ? [{ title: 'Upgrade to 60 fps' }] : []), { title: 'Remove Download', destructive: true }];
  const pick = await actionSheet({ title: x.post.title || 'Download', message, actions, cancel: 'Cancel' });
  if (upgrade && pick === 0) return upgrade();
  if (pick !== (upgrade ? 1 : 0)) return;
  if (await confirmStep('Remove Download?', 'The files are deleted from this phone.', 'Remove')) await remove();
}

/**
 * Hold a tile for its sheet. Returns a function the page's click handler asks first: true while a hold has just
 * opened the sheet (that tap must not also open the video).
 */
export function wireLongPress(
  root: HTMLElement,
  find: (tile: HTMLElement) => ShownDownload | undefined,
  remove: (x: ShownDownload) => Promise<void>,
  onHold: () => void,
  onError: (err: unknown) => void,
  upgradeOf?: (x: ShownDownload) => (() => Promise<void>) | null,
): () => boolean {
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
      void tileSheet(x, () => remove(x), upgradeOf?.(x) ?? null).catch(onError);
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

/** Adds the Downloads styles once. */
export function ensureDownloadsStyle(): void {
  if (style) return;
  style = document.head.appendChild(document.createElement('style'));
  style.textContent = CSS;
}
