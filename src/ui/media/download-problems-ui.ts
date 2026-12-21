/**
 * The screens for ERO's Download Problems (download-problems.ts):
 *  - the toast a failed download shows: it stays 10 s and a tap on it (or Details) opens what went wrong;
 *  - ERO › Downloads' "Couldn't Download" list: each post left out after its tries, with its reason, Retry,
 *    Details and Remove, and Retry All;
 *  - Settings › ERO › Download Problems: every failure (newest first) with its full detail, Copy Details, Copy All,
 *    Retry All (the posts left out) and Clear.
 * Copying goes to the clipboard only (no share sheet anywhere in the app).
 */
import { expire, showToast, toasts, undoToast } from '@v1/ui/state/toast.ts';
import { esc, icon } from '../native/panel.ts';
import { detailRows, type DownloadProblem, problemSummary, problemText } from './download-problems.ts';

/** "Dec 12, 9:41 PM". */
export function problemWhen(at: number): string {
  try {
    return new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  } catch {
    return new Date(at).toISOString();
  }
}

/** Clipboard only (no share sheet): the async API, else the old select-and-copy. */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    document.body.append(area);
    area.select();
    let ok: boolean;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

// ---- The toast ----

let detailsToast = -1;
let tapWired = false;

/**
 * A failed download's toast: the reason with the warning triangle, up for 10 s (2.6 s was gone before it could be
 * read, owner 2026-12-12), Details on the right; a tap anywhere on it opens the details too.
 */
export function problemToast(text: string, open: () => void): void {
  detailsToast = showToast(text, { undo: open, actionLabel: 'Details', tone: 'error', durationMs: 10_000 });
  if (tapWired) return;
  tapWired = true;
  // v1's toast closes on a body tap; for this one a tap means "show me" (capture phase: before v1's handler).
  document.addEventListener(
    'click',
    (ev) => {
      if (!(ev.target as Element | null)?.closest?.('[data-testid="toast"]')) return;
      if (!toasts.value.some((t) => t.id === detailsToast)) return;
      ev.stopPropagation();
      ev.preventDefault();
      const id = detailsToast;
      detailsToast = -1;
      undoToast(id);
    },
    true,
  );
}

/** Takes the Details toast down (the details screen is open). */
export function closeProblemToast(): void {
  if (detailsToast >= 0) expire(detailsToast);
  detailsToast = -1;
}

// ---- Rows ----

const OUTCOME: Record<DownloadProblem['outcome'], string> = {
  'gave-up': 'Left out',
  retrying: 'Failed try',
  partial: 'Saved without this video',
  fps60: 'No 60 fps version',
};

const SUB = 'display:block;font-size:var(--fs-footnote,13px);color:var(--label-2)';

/** ERO › Downloads: the posts left out after their tries. Empty string when there are none. */
export function failedSectionHtml(list: DownloadProblem[]): string {
  if (!list.length) return '';
  const rows = list
    .map((p) => {
      const where = problemSummary(p);
      return `<div class="row" data-dl-failed-row="${esc(p.key)}" style="align-items:flex-start">${icon('exclamationmark.triangle', 20, 'warn')}<span style="flex:1;min-width:0"><span style="display:block;font-weight:600" class="ellipsis">${esc(p.title || 'Untitled post')}</span><span style="display:block;margin-top:2px">${esc(p.message)}</span>${where ? `<span style="${SUB}">${esc(where)}</span>` : ''}<span style="${SUB}">${esc(problemWhen(p.at))}${p.tries ? ` · after ${p.tries} ${p.tries === 1 ? 'try' : 'tries'}` : ''}</span><span style="display:flex;gap:18px;margin-top:8px"><button type="button" class="link" data-dl-retry="${esc(p.key)}">Retry</button><button type="button" class="link" data-dl-why="${esc(p.key)}">Details</button><button type="button" class="link" data-dl-dismiss="${esc(p.key)}">Remove</button></span></span></div>`;
    })
    .join('');
  const all = list.length > 1 ? `<button type="button" class="link" data-dl-retryall>Retry All</button>` : '';
  return `<div class="sec" style="padding-left:0;display:flex;align-items:center;gap:12px" data-testid="dl-failed-head"><span style="flex:1">Couldn’t Download · ${list.length}</span>${all}</div><div class="card" data-testid="dl-failed">${rows}</div>`;
}

/** One record's full detail (the Download Problems row, opened). */
export function problemDetailHtml(p: DownloadProblem): string {
  const rows = detailRows(p)
    .map(([k, v]) => `<span style="${SUB};word-break:break-word"><span style="font-weight:600;color:var(--label-1,inherit)">${esc(k)}:</span> ${esc(v)}</span>`)
    .join('');
  return `<div data-prob-detail style="margin-top:6px">${rows || `<span style="${SUB}">No more detail was recorded.</span>`}</div>`;
}

/** Settings › ERO › Download Problems: every record, newest first; `open` = the keys shown with their detail. */
export function problemListHtml(list: DownloadProblem[], open: ReadonlySet<string>, leftOut = 0): string {
  const all = leftOut > 0 ? `<button type="button" class="link" data-pretryall>Retry ${leftOut === 1 ? 'Left-Out Post' : `All ${leftOut} Left Out`}</button>` : '';
  return `<div class="sec" style="padding-left:0;display:flex;align-items:center;gap:12px"><span style="flex:1">${list.length} recent</span>${all}<button type="button" class="link" data-pcopyall>Copy All</button></div><div class="card" data-testid="dl-problems">${list
    .map((p) => {
      const where = problemSummary(p);
      const shown = open.has(p.key);
      return `<div class="row" data-prob="${esc(p.key)}" style="align-items:flex-start"><span style="flex:1;min-width:0"><span style="display:block"><span style="font-weight:600">${esc(OUTCOME[p.outcome])}</span> · ${esc(p.sourceId || 'unknown source')} · ${esc(p.code)}</span><span style="display:block" class="ellipsis">${esc(p.title || `post ${p.postId}`)}</span><span style="display:block;margin-top:2px">${esc(p.message)}</span>${where ? `<span style="${SUB}">${esc(where)}</span>` : ''}<span style="${SUB}">${esc(problemWhen(p.at))}${p.tries ? ` · try ${p.tries}` : ''}${p.legacy ? ' · from an earlier build' : ''}</span>${shown ? problemDetailHtml(p) : ''}<span style="display:flex;gap:18px;margin-top:8px"><button type="button" class="link" data-prob-toggle="${esc(p.key)}">${shown ? 'Less' : 'More'}</button><button type="button" class="link" data-prob-copy="${esc(p.key)}">Copy Details</button>${p.post && !p.legacy && p.outcome !== 'retrying' && p.outcome !== 'fps60' ? `<button type="button" class="link" data-prob-retry="${esc(p.key)}">Retry</button>` : ''}</span></span></div>`;
    })
    .join('')}</div>`;
}

export { problemText };
