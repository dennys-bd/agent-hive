import { type ReactNode, type Ref, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { MovedTab } from '../../../tab-carry';
import type { LiveRun } from '../../../task-runs';
import { type PanelKeys, PtyTab, TaskRefContext } from '@/components/PtyTab';
import { activityRunTab, tabLabel } from '@/components/terminal-tabs';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { type Activity, activityKey } from '@/lib/activities';
import { isDetached, refreshDetachedTabs, useDetachedTabs } from '@/lib/detached-tabs';
import { takeKeys, useMonitorFocus } from '@/lib/monitor-focus';
import type { PanelChip } from '@/lib/monitor-panel';
import { readIsOrganizing } from '@/lib/monitor-view';

interface TerminalProps { activity: Activity; fontFamily: string; fileLinks: boolean }
interface PanelTerminalProps extends TerminalProps { chip?: PanelChip; showTask(taskId: string): void }
interface RunBody { kind: 'run'; ptyId: string; run: LiveRun; isAsleep: boolean }
// unknown: the detached windows' list has not answered, so whether to attach is not known either
type Body = { kind: 'none' } | { kind: 'noOutput' } | { kind: 'unknown' } | { kind: 'detached'; ptyId: string } | RunBody;

function bodyOf(chip: PanelChip | undefined, tabs: readonly MovedTab[] | undefined, key: string): Body {
  if (chip === undefined) return { kind: 'none' };
  const { ptyId, run, isAsleep } = chip;
  if (ptyId === undefined || run === undefined) return { kind: 'noOutput' };
  if (tabs === undefined) return { kind: 'unknown' };
  return isDetached(tabs, key, ptyId) ? { kind: 'detached', ptyId } : { kind: 'run', ptyId, run, isAsleep };
}

const Note = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-3 text-center text-xs leading-4">{children}</div>
);

// Why it is gone (its tab closed, or past the last sleeping runs kept) the page cannot tell; a terminal holds no conversation to come back
const NoOutput = ({ hasConversation = false }: { hasConversation?: boolean }) => (
  <Note>
    <p>{t('monitor.panel.noOutput')}</p>
    {hasConversation && <p className="text-muted-foreground">{t('monitor.panel.noOutputWhy')}</p>}
  </Note>
);

// The window may have gone since the last list: asked again, the terminal comes back
function showWindow(key: string, ptyId: string): void {
  window.hive?.focusTab(key, ptyId).then((isShown) => { if (!isShown) refreshDetachedTabs(); }, refreshDetachedTabs);
}

function DetachedNote({ activityKey: key, ptyId, button }: { activityKey: string; ptyId: string; button: Ref<HTMLButtonElement> }) {
  return (
    <Note>
      <p>{t('monitor.panel.detached')}</p>
      <Button ref={button} type="button" variant="outline" size="xs" onClick={() => showWindow(key, ptyId)}>{t('monitor.panel.showWindow')}</Button>
    </Note>
  );
}

// The session's PtyTab. A stream that closed empty says nothing while the run is live: a dropped connection is no missing output. Once the state
// says it sleeps, the note takes its place. Remounted under its key, a wake forgets it
function PanelRun({ activity, body, panel, fontFamily, fileLinks }: TerminalProps & { body: RunBody; panel: PanelKeys }) {
  const [isSilent, setIsSilent] = useState(false);
  const onExit = useCallback((_ptyId: string, hasOutput: boolean) => setIsSilent(!hasOutput), []); // one identity, or PtyTab recreates its terminal
  if (body.isAsleep && isSilent) return <NoOutput hasConversation={body.run.kind !== 'terminal'} />;
  const tab = activityRunTab(activity, { ...body.run, ptyId: body.ptyId }); // a captured session's pty is its terminal's, not its run's
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background px-1.5 py-1">
      <PtyTab
        tab={tab} activityId={activity.activity.id} label={tabLabel(tab)} active fileLinks={fileLinks} fontFamily={fontFamily}
        onExit={onExit} isAsleep={body.isAsleep} panel={panel}
      />
    </div>
  );
}

// A terminal wakes in its own pty id (#696), so its two lives need two keys, as in TerminalSplit
const runKey = ({ ptyId, run, isAsleep }: RunBody): string => (run.kind === 'terminal' && isAsleep ? `${ptyId}:asleep` : ptyId);

/** A panel's body (#964): the shown session's terminal, read-only and dimmed asleep, or why there is none here. */
export function PanelTerminal({ activity, chip, fontFamily, fileLinks, showTask }: PanelTerminalProps) {
  const key = activityKey(activity);
  const { focused, keysRequest } = useMonitorFocus();
  const { prefixes } = useContext(TaskRefContext);
  const body = bodyOf(chip, useDetachedTabs(), key);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const isFocused = focused === key;
  // In organizar the terminals are inert (#967): a request spent on one would be lost, so it waits for the way out
  const grant = useCallback(() => !readIsOrganizing() && takeKeys(key), [key]);
  // A live terminal takes the keyboard itself, and an unknown body leaves the request for what comes next. A note or a sleeping terminal takes it
  // here, so it is never granted later to a session that wakes
  const holdsKeys = body.kind === 'run' ? body.isAsleep : body.kind !== 'unknown';
  useEffect(() => {
    if (keysRequest === 0 || !holdsKeys || !isFocused || !grant()) return;
    if (box.current?.contains(document.activeElement)) return; // a click in a sleeping terminal: it reads copy and find only with the focus (#965)
    (button.current ?? box.current)?.focus();
  }, [keysRequest, holdsKeys, isFocused, grant]);
  return (
    <div ref={box} tabIndex={holdsKeys ? -1 : undefined} className="flex min-h-0 flex-1 flex-col overflow-hidden outline-none">
      {body.kind === 'none' && <NoOutput />}
      {body.kind === 'noOutput' && <NoOutput hasConversation />}
      {body.kind === 'detached' && <DetachedNote activityKey={key} ptyId={body.ptyId} button={button} />}
      {body.kind === 'run' && (
        <TaskRefContext.Provider value={{ prefixes, openTask: showTask }}>
          <PanelRun key={runKey(body)} activity={activity} body={body} panel={{ isFocused, request: keysRequest, takeKeys: grant }} fontFamily={fontFamily} fileLinks={fileLinks} />
        </TaskRefContext.Provider>
      )}
    </div>
  );
}
