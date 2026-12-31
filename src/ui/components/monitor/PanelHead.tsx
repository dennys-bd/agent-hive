import { workersIn } from '../../../activities';
import type { Worker } from '../../../types';
import { barTitle } from '@/components/ActivityBar';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';
import { statusText, t } from '@/i18n';
import type { Activity } from '@/lib/activities';
import { panelStatus } from '@/lib/monitor-panel';
import type { StateWord } from '@/lib/state-word';
import { STATUS_DOT, STATUS_TEXT } from '@/lib/status';
import { backoffLabel } from '@/lib/usage';

interface PanelHeadProps { activity: Activity; workers: Worker[] }

// The sidebar's own word for a task that waits (#1313), then dormindo, then the status. A wait after an API error says how long is left (#805)
function wordOf(activity: Activity, workers: Worker[]): StateWord {
  if (activity.kind === 'task' && activity.word !== undefined) return activity.word;
  if (activity.sleeping) return { text: t('session.sleeping'), className: STATUS_TEXT.empty, dot: STATUS_DOT.empty }; // a commands stage may work meanwhile
  const status = panelStatus(activity);
  const until = workersIn(workers, activity.activity.id).find((worker) => worker.status === 'backoff')?.backoff?.until;
  return { text: statusText(status), className: STATUS_TEXT[status], dot: STATUS_DOT[status], ...(status === 'backoff' ? { title: backoffLabel(until, Date.now()) } : {}) };
}

/** A panel's title row (#964): its workspace, its activity and its status. In a narrow panel the word goes and its dot stays. */
export function PanelHead({ activity, workers }: PanelHeadProps) {
  const { workspace } = activity.activity;
  const title = barTitle(activity);
  const word = wordOf(activity, workers);
  return (
    <div className="flex h-9 shrink-0 items-center gap-2 pr-1.5 pl-2.5 text-[13px]">
      <WorkspaceSquare name={workspace} title={workspace} />
      <span title={title} className="min-w-0 flex-1 truncate font-medium">{title}</span>
      <span title={word.title ?? word.text} className={`flex max-w-[60%] shrink-0 items-center gap-[5px] text-xs ${word.className}`}>
        {word.dot !== undefined && <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${word.dot}`} />}
        <span className={`min-w-0 truncate ${word.dot === undefined ? '' : '@max-[270px]:sr-only'}`}>{word.text}</span>
      </span>
    </div>
  );
}
