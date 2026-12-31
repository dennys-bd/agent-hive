import { SquareTerminalIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { inFlow } from '../../../tasks';
import { barTitle } from '@/components/ActivityBar';
import { ButtonKeyHint } from '@/components/KeyHint';
import type { MonitorSlotProps } from '@/components/monitor/monitor-dock';
import { openInActivities } from '@/components/monitor/open-in-activities';
import { wordOf } from '@/components/monitor/PanelHead';
import { useBranches } from '@/components/QuickDialogs';
import { SessionName } from '@/components/SessionLabel';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { type Activity, activityKey } from '@/lib/activities';
import { panelChips, panelTime, shownChip } from '@/lib/monitor-panel';
import { useMonitorView } from '@/lib/monitor-view';

interface MonitorDetailsProps extends Pick<MonitorSlotProps, 'workers' | 'openActivity' | 'openRun'> { activity: Activity }

// A local activity has no branch of its own: its checkout's, once read
function useBranch({ kind, activity }: Activity): string | undefined {
  const { branch, workspace } = activity;
  const branches = useBranches(kind === 'local', workspace);
  return branch ?? branches[workspace] ?? undefined;
}

// A row of the summary, not drawn without a value
function Fact({ name, children }: { name: string; children: ReactNode }) {
  if (children === undefined) return null;
  return (
    <>
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="flex min-w-0">{children}</dd>
    </>
  );
}

function Facts({ activity, workers }: Pick<MonitorDetailsProps, 'activity' | 'workers'>) {
  const word = wordOf(activity, workers);
  const branch = useBranch(activity);
  return (
    <dl className="grid grid-cols-[56px_minmax(0,1fr)] gap-x-2 gap-y-1.5">
      <Fact name={t('monitor.side.status')}><span title={word.title ?? word.text} className={`truncate ${word.className}`}>{word.text}</span></Fact>
      <Fact name={t('monitor.side.stage')}>{activity.kind === 'task' && inFlow(activity.task) ? activity.task.stage : undefined}</Fact>
      <Fact name={t('monitor.side.time')}>{panelTime(activity, workers, Date.now())}</Fact>
      <Fact name={t('detail.branch')}>{branch === undefined ? undefined : <span title={branch} className="truncate font-mono">{branch}</span>}</Fact>
    </dl>
  );
}

// The panel's chips as lines. No button: the chips already switch the session, a panel away
function Sessions({ activity }: { activity: Activity }) {
  const stored = useMonitorView().shown[activityKey(activity)];
  const chips = panelChips(activity);
  const shown = shownChip(activity, chips, stored);
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-muted-foreground">{t('detail.sessions')}</span>
      <ul aria-label={t('detail.sessions')} className="flex flex-col gap-1.5">
        {chips.map((chip) => (
          <li key={chip.key} className="flex min-w-0 items-center gap-2">
            {chip.who === undefined
              ? <span className="inline-flex min-w-0 items-center gap-1.5"><SquareTerminalIcon aria-hidden="true" className="size-3.5 shrink-0" />{chip.label}</span>
              : <SessionName who={chip.who} />}
            {chip.key === shown?.key && <span className="ml-auto shrink-0 text-muted-foreground">{t('monitor.side.shown')}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The monitor's detalhes (#968): a summary of the focused panel's activity, not the task's whole detail, and the way to it in the activities
 * view. */
export function MonitorDetails({ activity, workers, openActivity, openRun }: MonitorDetailsProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col text-xs">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-2.5">
        <p className="break-words font-semibold text-sm">{barTitle(activity)}</p>
        <Facts activity={activity} workers={workers} />
        <Sessions activity={activity} />
      </div>
      <div className="shrink-0 border-t p-3">
        <Button type="button" variant="outline" size="xs" onClick={() => openInActivities(activity, { openActivity, openRun })}>
          {t('monitor.side.open')}<ButtonKeyHint id="monitorOpenActivity" />
        </Button>
      </div>
    </div>
  );
}
