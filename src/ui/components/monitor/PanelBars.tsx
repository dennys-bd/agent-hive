import { type ReactNode, useState } from 'react';
import { openFeedbackSession } from '../../../task-runs';
import type { Activity as LiveActivity, State, Task } from '../../../types';
import { FeedbackDialog } from '@/components/ApprovalActions';
import { ApproveButton } from '@/components/ApproveButton';
import type { PanelActions } from '@/components/monitor/panel-actions';
import { diffScopeOf } from '@/components/NewRunButton';
import { useOpenDiff } from '@/components/terminal-tabs';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { activityKey, type TaskActivity } from '@/lib/activities';
import { takesFeedback } from '@/lib/approve';
import { focusPanel } from '@/lib/monitor-focus';
import { type PanelChip, sleepingFor } from '@/lib/monitor-panel';
import { answerableActivity } from '@/lib/task-state';

// The bar under a panel's terminal, one at most
const Bar = ({ children }: { children: ReactNode }) => <div className="flex shrink-0 flex-wrap items-center gap-2 border-t px-2.5 py-2 text-xs">{children}</div>;

/** Under a sleeping session or terminal (#966): how long, and continuar, the only thing in the panel that wakes it. aria-disabled and not disabled,
 * so it keeps the focus while it waits. */
export function SleepingBar({ chip, actions }: { chip: PanelChip; actions: PanelActions }) {
  const text = sleepingFor(chip, Date.now());
  return (
    <Bar>
      <span title={text} className="min-w-0 flex-1 truncate text-muted-foreground">{text}</span>
      <Button
        type="button" size="xs" variant="outline" aria-disabled={actions.isWaking || undefined} onClick={actions.wake}
        className="aria-disabled:cursor-default aria-disabled:opacity-60"
      >
        {t('session.continue')}
      </Button>
    </Bar>
  );
}

interface ApprovalProps { task: Task; state: State; live: LiveActivity; panel: string }

function Approval({ task, state, live, panel }: ApprovalProps) {
  const [isWriting, setIsWriting] = useState(false);
  const openDiff = useOpenDiff();
  const scope = diffScopeOf(task, live);
  const close = (): void => {
    setIsWriting(false);
    focusPanel(panel); // the dialog has no trigger to give the keyboard back to
  };
  return (
    <>
      <Bar>
        <ApproveButton task={task} state={state} size="xs" />
        <Button type="button" size="xs" variant="outline" disabled={!takesFeedback(task, state)} onClick={() => setIsWriting(true)}>{t('task.sendFeedback')}</Button>
        {scope !== undefined && openDiff !== undefined && (
          <Button type="button" size="xs" variant="ghost" className="ml-auto" title={t('monitor.panel.diffHint')} onClick={() => openDiff(task, scope)}>
            {t('monitor.panel.diff')}
          </Button>
        )}
      </Bar>
      {isWriting && <FeedbackDialog activity={live} openSession={openFeedbackSession(task, state) !== undefined} onClose={close} />}
    </>
  );
}

/** Under a task whose approval is the user's to answer (#966): the status box's button, the feedback dialog and the diff; `otherwise` with none to
 * answer. Keyed by the approval, so a dialog left open never reopens on the next one. */
export function ApprovalBar({ activity, state, otherwise }: { activity: TaskActivity; state: State; otherwise: ReactNode }) {
  const live = answerableActivity(activity.task, state);
  if (live?.approval === undefined) return otherwise;
  return <Approval key={live.approval.since} task={activity.task} state={state} live={live} panel={activityKey(activity)} />;
}
