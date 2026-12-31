/**
 * Settings › Fixed for You (www/ui-heal.js): what the app sorted out on its own, newest first, each with its one button
 * (Undo a move, Choose a series' new source, Open a site check), then the sources it is rechecking quietly.
 */
import type { VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Button, Row, Section, Spinner } from '@v1/ui/components/controls.tsx';
import { EmptyState } from '@v1/ui/components/feedback.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { relativeTime } from '@v1/ui/lib/format.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import type { HealSection } from './health.ts';
import { type HealNote, noteAction, noteText } from './notes.ts';
import { healEngine } from './run.ts';
import './heal.css';

const AREA: Record<HealSection, string> = { novels: 'Web Novels', manga: 'Manhwa', ero: 'Spicy' };
const LABEL = { undo: 'Undo', choose: 'Choose', check: 'Open' } as const;

/** "in 5m", "in 2h": when the next quiet re-test is. */
function inTime(at: number, now: number): string {
  const ms = Math.max(0, at - now);
  if (ms < 60_000) return 'in a moment';
  if (ms < 3_600_000) return `in ${Math.ceil(ms / 60_000)}m`;
  return `in ${Math.round(ms / 3_600_000)}h`;
}

export function HealNotesScreen(): VNode {
  const e = healEngine();
  const [, setTick] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    e.markSeen();
    return e.onChange(() => setTick((t) => t + 1));
  }, []);
  const now = Date.now();
  const notes = e.notes();
  const hidden = e.hiddenList();

  const run = async (id: string, fn: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(id);
    try {
      await fn();
    } catch (err) {
      errorToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };
  const press = (n: HealNote): void => {
    const what = noteAction(n);
    if (what === 'choose') e.choose(n.id);
    else if (what === 'undo')
      void run(n.id, async () => {
        await e.undo(n.id);
        showToast(`Moved “${n.title ?? ''}” back`);
      });
    else if (what === 'check')
      void run(n.id, async () => {
        const ok = await e.check(n.section, n.sourceId, n.id);
        showToast(ok ? `${n.sourceName} works again` : `${n.sourceName} still isn’t answering`);
      });
  };

  return (
    <Screen title="Fixed for You" back testId="screen-heal">
      <div class="grouped">
        {notes.length === 0 && hidden.length === 0 ? (
          <EmptyState icon="checkmark.circle.fill" title="Nothing to Fix" message="When a source stops working or a series disappears from its site, the app sorts it out on its own and tells you here." testId="heal-empty" />
        ) : null}
        {notes.length > 0 && (
          <Section header="What the App Did" {...(notes.some((n) => n.kind === 'moved' || n.kind === 'undone') ? { footer: 'Moves keep reading progress, read marks, categories and bookmarks. Nothing is downloaded on its own.' } : {})}>
            {notes.map((n) => {
              const what = noteAction(n);
              return (
                <Row
                  key={n.id}
                  title={noteText(n)}
                  subtitle={`${AREA[n.section]} · ${relativeTime(n.at, now)}`}
                  trailing={
                    what ? (
                      <Button variant="tinted" size="small" onClick={() => press(n)} disabled={busy !== null}>
                        {busy === n.id ? <Spinner size={14} /> : LABEL[what]}
                      </Button>
                    ) : undefined
                  }
                  testId={`heal-note-${n.kind}`}
                  class="heal-note"
                />
              );
            })}
          </Section>
        )}
        {hidden.length > 0 && (
          <Section header="Rechecking Quietly" footer="Hidden from Browse and update checks until they answer again. Each one is asked again on its own, less often the longer it stays down.">
            {hidden.map((h) => {
              const id = `${h.area}:${h.sourceId}`;
              return (
                <Row
                  key={id}
                  title={h.name}
                  subtitle={`${AREA[h.area]} · ${h.check ? 'Wants a site check' : 'Down'} · checked again ${inTime(h.nextCheckAt, now)}`}
                  trailing={
                    <Button
                      variant="tinted"
                      size="small"
                      disabled={busy !== null}
                      onClick={() =>
                        void run(id, async () => {
                          const ok = h.check ? await e.check(h.area, h.sourceId) : await e.retestNow(h.area, h.sourceId);
                          showToast(ok ? `${h.name} works again` : `${h.name} still isn’t answering`);
                        })
                      }
                    >
                      {busy === id ? <Spinner size={14} /> : h.check ? 'Open' : 'Check Now'}
                    </Button>
                  }
                  testId="heal-hidden"
                  class="heal-note"
                />
              );
            })}
          </Section>
        )}
      </div>
      <div class="list-bottom-pad" />
    </Screen>
  );
}
