import { ChevronRightIcon, PinIcon } from 'lucide-react';
import { taskLabel } from '../../../tasks.js';
import { useBranches } from '@/components/QuickDialogs';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';
import { t } from '@/i18n';
import { type Activity, activityKey, isTask } from '@/lib/activities';
import { focusPanel, useMonitorFocus } from '@/lib/monitor-focus';
import { byWorkspace, rowStatus, type WorkspaceActivities } from '@/lib/monitor-sidebar';
import { updateMonitorView, useMonitorView, withoutPin, withPin, withWorkspaceOpen } from '@/lib/monitor-view';

// The name, then cpu, ram and processes. In a narrow sidebar the name takes a line of its own and the three go under it
const COLUMNS = 'grid grid-cols-[minmax(0,1fr)_36px_52px_32px] gap-1';
const NARROW = '@max-[280px]:grid-cols-[minmax(0,1fr)_52px_26px]';

const nameOf = (activity: Activity, branch: string | null | undefined): string => {
  if (isTask(activity)) return taskLabel(activity.task);
  return branch ? t('monitor.sidebar.local', { branch }) : t('activities.local');
};

function ListHead() {
  return (
    <div className={`sticky top-0 z-[1] bg-background pr-8 pb-0.5 pl-1.5 text-right text-[11px] text-muted-foreground @max-[280px]:hidden ${COLUMNS}`}>
      <span />
      <span>{t('monitor.sidebar.cpu')}</span>
      <span>{t('monitor.sidebar.ram')}</span>
      <span>{t('monitor.sidebar.proc')}</span>
    </div>
  );
}

function PinButton({ activity, name }: { activity: string; name: string }) {
  const isPinned = useMonitorView().pins.some((pin) => pin.activity === activity);
  return (
    <button
      type="button" role="switch" aria-checked={isPinned} aria-label={t('monitor.pinName', { name })} title={t(isPinned ? 'monitor.unpin' : 'monitor.pin')}
      onClick={() => updateMonitorView((view) => (isPinned ? withoutPin(view, activity) : withPin(view, activity)))}
      className={`mr-0.5 ml-1.5 flex size-6 flex-none items-center justify-center rounded-sm hover:text-foreground ${isPinned ? 'text-foreground' : 'text-muted-foreground'}`}
    >
      <PinIcon aria-hidden="true" className={`size-3 ${isPinned ? 'fill-current' : ''}`} />
    </button>
  );
}

// Two buttons side by side, since a button holds no button: the name and its numbers focus the panel, the pin pins. The numbers are health's (#985).
// The name gives way first, down to 32px, then the open PR: just over 280px the two do not fit. Its 54px are the dot, the two gaps and those 32px;
// a flex-shrink on it would cut a fraction of a pixel off, enough for an ellipsis where the whole label fits
function ActivityRow({ activity, branch, isFocused }: { activity: Activity; branch?: string | null; isFocused: boolean }) {
  const key = activityKey(activity);
  const name = nameOf(activity, branch);
  const { text, dot, isPrOpen } = rowStatus(activity);
  const soft = isFocused ? 'text-soft' : 'text-muted-foreground group-hover:text-soft';
  return (
    <div className={`group flex items-center rounded-md pl-[18px] hover:bg-accent ${isFocused ? 'bg-accent' : ''}`}>
      <button
        type="button" data-monitor-row={key} aria-current={isFocused ? 'true' : undefined} title={`${name} · ${text}`} onClick={() => focusPanel(key)}
        className={`min-w-0 flex-1 whitespace-nowrap py-[5px] text-left ${COLUMNS} ${NARROW}`}
      >
        <span className="flex min-w-0 items-center gap-2 @max-[280px]:col-span-full">
          <span aria-hidden="true" title={text} className={`size-1.5 flex-none rounded-full ${dot}`} />
          <span className={`min-w-8 truncate ${activity.runs.length === 0 ? soft : ''}`}>{name}</span>
          <span className="sr-only">, {text}</span>
          {isPrOpen && <span className="max-w-[calc(100%-54px)] flex-none truncate text-[11px] text-external @max-[280px]:hidden">{t('task.prOpen')}</span>}
        </span>
        <span title={t('monitor.sidebar.cpu')} className={`text-right ${soft}`}>—</span>
        <span title={t('monitor.sidebar.ram')} className={`text-right ${soft}`}>—</span>
        <span title={t('monitor.sidebar.processes')} className={`text-right ${soft}`}>—</span>
      </button>
      <PinButton activity={key} name={name} />
    </div>
  );
}

function WorkspaceGroup({ group, branch, focused }: { group: WorkspaceActivities; branch?: string | null; focused?: string }) {
  const { workspace, activities } = group;
  const isOpen = !useMonitorView().collapsedWorkspaces.includes(workspace);
  return (
    <section aria-label={workspace}>
      <div className="flex items-center gap-1.5 pt-1.5 pb-1 font-medium">
        <button
          type="button" aria-expanded={isOpen} aria-label={t('monitor.sidebar.workspace', { name: workspace })}
          onClick={() => updateMonitorView((view) => withWorkspaceOpen(view, workspace, !isOpen))}
          className="flex h-5 w-[18px] flex-none items-center justify-center text-muted-foreground"
        >
          <ChevronRightIcon aria-hidden="true" className={`size-3 transition-transform motion-reduce:transition-none ${isOpen ? 'rotate-90' : ''}`} />
        </button>
        <WorkspaceSquare name={workspace} />
        <span className="truncate">{workspace}</span>
      </div>
      {isOpen && activities.map((activity) => {
        const key = activityKey(activity);
        return <ActivityRow key={key} activity={activity} branch={branch} isFocused={key === focused} />;
      })}
    </section>
  );
}

/** The sidebar's atividades (#969): every activity by workspace, running or not. A name focuses its panel when it is in view. */
export function SidebarActivities({ activities }: { activities: readonly Activity[] }) {
  const { focused } = useMonitorFocus();
  const groups = byWorkspace(activities);
  const branches = useBranches(true, groups.map((group) => group.workspace).join('\n'));
  return (
    <>
      <ListHead />
      {groups.map((group) => <WorkspaceGroup key={group.workspace} group={group} branch={branches[group.workspace]} focused={focused} />)}
    </>
  );
}
