import { PinIcon, XIcon } from 'lucide-react';
import { workersIn } from '../../../activities';
import { displayBinding } from '../../../shortcuts';
import type { Worker } from '../../../types';
import { barTitle } from '@/components/ActivityBar';
import { ButtonKeyHint } from '@/components/KeyHint';
import { OrganizeHandle, SizePicker } from '@/components/monitor/Organize';
import type { PanelActions } from '@/components/monitor/panel-actions';
import { PanelMenu } from '@/components/monitor/PanelMenu';
import type { PanelOrganize } from '@/components/monitor/use-organize-grid';
import { Button } from '@/components/ui/button';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';
import { statusText, t } from '@/i18n';
import { type Activity, activityKey } from '@/lib/activities';
import { focusPanel } from '@/lib/monitor-focus';
import { panelStatus } from '@/lib/monitor-panel';
import { type PanelSize, updateMonitorView, withPin } from '@/lib/monitor-view';
import { fixedKeyAt, isMac } from '@/lib/shortcut-bindings';
import type { StateWord } from '@/lib/state-word';
import { STATUS_DOT, STATUS_TEXT } from '@/lib/status';
import { backoffLabel } from '@/lib/usage';

/** position: from 1, the grid's order. organize: there only in organizar (#967). */
interface PanelHeadProps { activity: Activity; workers: Worker[]; position: number; isPinned: boolean; isExpanded: boolean; size: PanelSize; actions: PanelActions; organize?: PanelOrganize }

/** The sidebar's own word for a task that waits (#1313), then dormindo, then the status. A wait after an API error says how long is left (#805).
 * detalhes says it too (#968). */
export function wordOf(activity: Activity, workers: Worker[]): StateWord {
  if (activity.kind === 'task' && activity.word !== undefined) return activity.word;
  if (activity.sleeping) return { text: t('session.sleeping'), className: STATUS_TEXT.empty, dot: STATUS_DOT.empty }; // a commands stage may work meanwhile
  const status = panelStatus(activity);
  const until = workersIn(workers, activity.activity.id).find((worker) => worker.status === 'backoff')?.backoff?.until;
  return { text: statusText(status), className: STATUS_TEXT[status], dot: STATUS_DOT[status], ...(status === 'backoff' ? { title: backoffLabel(until, Date.now()) } : {}) };
}

// Hidden from a screen reader, which hears the panel's aria-keyshortcuts
function Position({ position }: { position: number }) {
  const key = fixedKeyAt('focusPanel', position - 1);
  const title = key === undefined ? undefined : `${t('monitor.panel.focus')} · ${displayBinding(key, isMac())}`;
  return <span aria-hidden="true" title={title} className="shrink-0 font-mono text-[11px] text-muted-foreground">{position}</span>;
}

function PinButton({ activity, name }: { activity: string; name: string }) {
  const pin = (): void => {
    updateMonitorView((view) => withPin(view, activity));
    focusPanel(activity); // the button goes away, and the keyboard would fall on nothing
  };
  return (
    <button
      type="button" title={t('monitor.pin')} aria-label={t('monitor.pinName', { name })} onClick={pin}
      className="flex size-[22px] shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
    >
      <PinIcon aria-hidden="true" className="size-3" />
    </button>
  );
}

const ROW = 'flex h-9 shrink-0 items-center gap-2 pr-1.5 pl-2.5 text-[13px]';

function Title({ activity, title }: { activity: Activity; title: string }) {
  const { workspace } = activity.activity;
  return (
    <>
      <WorkspaceSquare name={workspace} title={workspace} />
      <span title={title} className="min-w-0 flex-1 truncate font-medium">{title}</span>
    </>
  );
}

// In organizar: what arranges the panel in place of what it says and does
function OrganizeHead({ activity, position, size, organize }: Pick<PanelHeadProps, 'activity' | 'position' | 'size'> & { organize: PanelOrganize }) {
  const title = barTitle(activity);
  return (
    <div className={ROW}>
      <OrganizeHandle name={title} position={position} organize={organize} />
      <Title activity={activity} title={title} />
      <SizePicker activity={activityKey(activity)} size={size} />
      <button
        type="button" title={t('monitor.unpin')} aria-label={t('monitor.organize.unpinName', { name: title })} onClick={organize.unpin}
        className="flex size-[22px] shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
      >
        <XIcon aria-hidden="true" className="size-3.5" />
      </button>
    </div>
  );
}

/** A panel's title row (#964): its position, its workspace, its activity and its status, then the pin while it is not pinned (#965), then its menu. In a
 * narrow panel the word goes and its dot stays. On the expanded panel, last, the way back to the grid (#966). */
export function PanelHead({ activity, workers, position, isPinned, isExpanded, size, actions, organize }: PanelHeadProps) {
  if (organize !== undefined) return <OrganizeHead activity={activity} position={position} size={size} organize={organize} />;
  const title = barTitle(activity);
  const word = wordOf(activity, workers);
  return (
    <div className={ROW}>
      <Position position={position} />
      <Title activity={activity} title={title} />
      <span title={word.title ?? word.text} className={`flex max-w-[60%] shrink-0 items-center gap-[5px] text-xs ${word.className}`}>
        {word.dot !== undefined && <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${word.dot}`} />}
        <span className={`min-w-0 truncate ${word.dot === undefined ? '' : '@max-[270px]:sr-only'}`}>{word.text}</span>
      </span>
      {!isPinned && <PinButton activity={activityKey(activity)} name={title} />}
      <PanelMenu activity={activityKey(activity)} name={title} isPinned={isPinned} isExpanded={isExpanded} size={size} actions={actions} />
      {isExpanded && (
        <Button type="button" size="xs" variant="outline" className="shrink-0" onClick={actions.toggleExpand}>
          {t('monitor.panel.backToGrid')}<ButtonKeyHint id="monitorExpand" />
        </Button>
      )}
    </div>
  );
}
