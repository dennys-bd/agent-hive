import { GitPullRequestIcon } from 'lucide-react';
import { createContext, type MouseEvent, useContext, useRef, useState } from 'react';
import { activityOf, prsOf, workIdOf } from '../../activities';
import { isApprovalMerging, isMergeUnderway } from '../../on-approve';
import { prGroups, repoName } from '../../pull-requests';
import { liveRuns, resumableSession, startMode } from '../../task-runs';
import { taskLabel, removalBlocker, resolveWorkspace, workersOf, stageOf, inAction, canDismissError, canOpenSession, inFlow, isBlocked } from '../../tasks';
import { parentOf } from '../../task-tree';
import type { Task, State } from '../../types';
import { act, actThen, continueTaskSession, focusRun } from '@/components/actions';
import { taskAutoBadge } from '@/lib/auto-badge';
import { type TaskDragHandlers, dragHint } from '@/components/task-drag';
import { ApproveButton } from '@/components/ApproveButton';
import { TaskMenu } from '@/components/TaskMenu';
import { SyncLine } from '@/components/ForkSyncNotice';
import { commandsProgress, evaluateProgress, isStartFailure, StageOutputButton, taskError } from '@/components/CommandsProgress';
import { inheritedIds } from '@/components/BlockersSection';
import { TreeProgress } from '@/components/TreeProgress';
import { TreeHoverContext } from '@/components/tree-hover';
import { StartDialog } from '@/components/StartDialog';
import { runTab, useOpenRun, useOpenStarted } from '@/components/terminal-tabs';
import { Button } from '@/components/ui/button';
import { useTaskNavKeys } from '@/hooks/use-task-keys';
import { type MessageKey, statusText, t } from '@/i18n';
import { childSegments, countOf } from '@/lib/tree-view';
import { mergeWord } from '@/lib/merge-words';
import { viaTries } from '@/lib/tries';
import { STATUS_BORDER, STATUS_TEXT, type TaskState } from '@/lib/status';
import { answerableActivity, backoffUntil, isExhausted, isPrOpen, semaphoreWait, taskState } from '@/lib/task-state';
import { waitText } from '@/lib/wait-text';
import { SemaphoreLine } from '@/components/SemaphoreLine';
import { NextPlace } from '@/components/NextPlace';
import { backoffLabel } from '@/lib/usage';
import { progressLine } from '@/lib/progress-line';
import { ordinal, PicksContext } from '@/lib/picks';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';
import { CutTitle } from '@/lib/cut-title';
import { shownSize } from '@/lib/xterm-setup';

/** abrir (#542) and the O key (#585): the task's activity, on its agent session; outside the flow (#1393) its asleep session, else the details
 * through `onOpen`, as the button does. Undefined while there is nothing to open. */
export function useOpenActivity(task: Task, state: State, onOpen?: (taskId: string) => void): (() => void) | undefined {
  const openRun = useOpenRun();
  const run = liveRuns(task, state, { commands: false }).find((r) => r.kind !== 'terminal');
  if (run !== undefined) return () => focusRun(runTab(task, run), openRun);
  const action = inFlow(task) ? undefined : taskAction(task, state);
  const live = activityOf(state, task.item.itemId);
  const asleep = resumableSession(task, state);
  if (action === 'resume' && live && asleep) return () => continueTaskSession(task, { activityId: live.id, sessionId: asleep.id }, openRun);
  return action === 'details' && onOpen ? () => onOpen(task.item.itemId) : undefined;
}

/** The task's one button (#542). */
export type TaskAction = 'details' | 'approve' | 'open' | 'resume' | 'continue' | 'delete' | 'start' | 'retry';

/** Whether the effective signal's row runs workerless stages (#727): a wait starts on its own only then (#304). Dashboard provides it
 * from the effective limits the server sends; true, green's fixed row, where nothing provides it. */
export const WorkerlessContext = createContext(true);

type ActionState = Pick<State, 'stages' | 'workers' | 'terminals' | 'deleteActivity' | 'activities' | 'activityRecords' | 'workspaces' | 'sourceWorkspaces' | 'tasks'>;

// #304, #1189: a wait stage starts on its own on the next tick, auto on or off, while the task is neither stopped nor failed, has a workspace
// (dueActions skips one without) and the signal's row runs workerless stages; otherwise a start is a retry
function workerlessAction(task: Task, state: ActionState, workerless: boolean): TaskAction | undefined {
  const live = activityOf(state, task.item.itemId);
  // #1191: the wait ended and its handoff is not written: a start runs the queued one, else begins the wait again; a blocked task runs neither
  if (live?.handoffPending !== undefined) return live.handover === undefined ? 'retry' : isBlocked(task.item) ? undefined : 'start';
  const placed = resolveWorkspace(task, state.workspaces, state.sourceWorkspaces, state.tasks) !== undefined;
  return workerless && placed && !live?.stopped && live?.error === undefined ? undefined : 'retry';
}

/** Which button the task shows (#542), by priority: out of tries → abrir, to its details (#913); an approval no live session holds back → aprovar (#829), none while its merge runs (#1289), abrir to its details while that waits for checks (#1240); a live session (aguardando você
 * among them, an approval pending or not) → abrir; the stage already ran and stopped → continuar; a delete-activity stage → excluir, while
 * removalBlocker lets it run (#228); a wait in flight with no worker → abrir, to its details (#1189); a wait stage holding no wait → none while the wait will start by itself, else tentar de novo (#304), and iniciar while the handoff its end asked for is queued (#1191); it can start →
 * iniciar. Outside the flow (#577, #578): none while canOpenSession refuses or on a show epic; with an activity, abrir on its asleep session (#1393),
 * to the details with none (no stage to continue), else iniciar. None for a blocked one and one with nothing to run. */
export function taskAction(task: Task, state: ActionState, workerless = true): TaskAction | undefined {
  if (isExhausted(task, state)) return 'details';
  const answerable = answerableActivity(task, state);
  if (answerable !== undefined) {
    if (isMergeUnderway(answerable)) return undefined; // #1289: the card keeps its colour and shows no button while the merge runs
    return isApprovalMerging(answerable) ? 'details' : 'approve'; // #1240: a wait for checks is followed in the details
  }
  if (workersOf(state, task).length > 0) return 'open';
  if (activityOf(state, task.item.itemId)?.wait !== undefined) return 'details'; // #1189: a wait in flight has nothing to start; abrir shows its details
  // #577, #578: startMode has no stage to read outside the flow. /continue refuses a stageless task, so one with an activity opens its asleep
  // session (#1393), or its details with none; iniciar opens the Start dialog, whose destination block (#580) asks where it goes. A show epic never runs
  if (!inFlow(task)) {
    const activity = activityOf(state, task.item.itemId);
    if (task.item.epic !== undefined || !canOpenSession(task, activity)) return undefined;
    if (activity === undefined) return 'start';
    return resumableSession(task, state) === undefined ? 'details' : 'resume'; // #1393
  }
  const mode = startMode(task, state);
  if (typeof mode === 'object' && mode.continue) return 'continue';
  if (mode !== 'start' && typeof mode !== 'object') return undefined; // #812: { continue: false } offers iniciar; reiniciar etapa… is in the menu
  const action = stageOf(state.stages, task.stage)?.action;
  if (action === 'wait') return workerlessAction(task, state, workerless);
  if (action !== 'deleteActivity') return 'start';
  return removalBlocker(task, state) === undefined ? 'delete' : undefined;
}

// details and open both read abrir on purpose (#913): the first opens the details panel, where continuar stays, the second the session
const ACTION_LABEL: Record<Exclude<TaskAction, 'approve'>, MessageKey> = { // approve says its own (ApproveButton, #1240)
  details: 'task.open', open: 'task.open', resume: 'task.open', continue: 'task.continue', delete: 'activity.delete.button', start: 'task.start',
  retry: 'task.retry',
};

export type Tone = Exclude<TaskState, 'new'> | 'destructive';
const TONE_BORDER: Record<Tone, string> = { ...STATUS_BORDER, destructive: 'border-destructive' };
export const TONE_TEXT: Record<Tone, string> = { ...STATUS_TEXT, destructive: 'text-destructive' };
// The selected task's ring (redesign 10): its status colour at 35%, ring's with none. Literal per tone, so Tailwind's scanner finds each
const TONE_RING: Record<Tone, string> = {
  empty: 'ring-ring/35', working: 'ring-working/35', waiting: 'ring-waiting/35', approval: 'ring-review/35', external: 'ring-external/35', backoff: 'ring-backoff/35', destructive: 'ring-destructive/35',
};

export interface TaskStatus { tone?: Tone; text?: string; title?: string; isPrOpen?: true } // isPrOpen (#1268): light blue words, no tone, so no border

// #54: the blockers the ⊘ line names. An epic's blockedBy holds its open sub-issues too, and its footer already counts its children, so
// those are left out; a sub-issue off the Project is not a task here and still shows, until #55's Item.blockers tells them apart
function shownBlockers(task: Task, state: State): string[] {
  const blockers = task.item.blockedBy ?? [];
  if (task.item.epic === undefined) return blockers;
  const children = new Set(task.item.children ?? []);
  const childIds = new Set(state.tasks.filter((c) => children.has(c.item.itemId)).map((c) => c.item.id));
  return blockers.filter((id) => !childIds.has(id));
}

// #54: the blocker's own line between the title and the footer, in every state; #424: the inherited ones after the task's own
function BlockedLine({ task, state }: { task: Task; state: State }) {
  const ids = [...shownBlockers(task, state), ...inheritedIds(task.item)];
  if (ids.length === 0) return null;
  const text = `⊘ ${t('task.blockedBy', { ids: ids.join(', ') })}`;
  return <span className="truncate text-muted-foreground text-xs" title={text}>{text}</span>;
}

// #576 decision 8: started and out of the source's listing (#568). The ◌ line here, the dashed border on the card: the two go together; the list's row shows the line too (#577)
export function ListingLine({ task }: { task: Task }) {
  if (task.outOfListing === undefined) return null;
  return <div className="text-muted-foreground text-xs" title={t(`tasks.listing.${task.outOfListing}.tip`)}>{`◌ ${t(`tasks.listing.${task.outOfListing}`)}`}</div>;
}

// #31: a show epic's line: its direct children done over all of them, as its bar counts them (#1213)
function waitingText(task: Task, state: State): string {
  const { done, total } = countOf(childSegments(state, task));
  return t('task.waitingChildren', { done, total });
}

// What the footer says (#542): a show epic's wait for its children (#31: it never runs, so
// no other state is its own), then out of tries (#913), then a failed start (#945), then how far the approval's merge is (#1240), then what an
// external wait still waits for (#1268), then the task's state (#663: its sessions' worst at work, else review), the precedence the border always
// had (#229, #268, #279); in muted the worktree setup (#351) or a spawn error; last, in words alone, its open PR. Nothing otherwise
export function taskStatus(task: Task, state: State): TaskStatus {
  const live = activityOf(state, task.item.itemId); // the run fields are the live activity's (#629)
  const error = live?.error;
  if (task.item.epic !== undefined) { // #31: a refused end action freezes the epic (followEpics skips it), so its error must show over the wait
    return error === undefined ? { text: waitingText(task, state) } : { tone: 'destructive', text: taskError(error) };
  }
  if (error !== undefined && isExhausted(task, state)) return { tone: 'destructive', text: taskError(error) }; // #913: halted, worse than a question
  if (isStartFailure(error) && workersOf(state, task).length === 0) return { tone: 'destructive', text: taskError(error) }; // #945: a failed start, red; a live worker's status wins
  const current = taskState(task, state);
  const merge = answerableActivity(task, state)?.approval?.merge;
  const merging = mergeWord(merge); // #1240: merging, waiting for checks, or refused, over any wait's words
  if (merging !== undefined) return { tone: merge?.state === 'refused' ? 'destructive' : isMergeUnderway(answerableActivity(task, state)) ? 'approval' : 'external', text: merging }; // #1289
  if (current === 'external') {
    if (error !== undefined) return { text: taskError(error) }; // #1189: a refused onStart action leaves the wait running: its reason must show over it
    const { text, title, isFailed } = waitText(task, state);
    return { tone: isFailed ? 'destructive' : 'external', text, title };
  }
  const byAction = current === 'working' && workersOf(state, task).length === 0 && inAction(live); // #15: working is the stage action's, its progress below says which
  const reported = current === 'working' && !byAction ? progressLine(workersOf(state, task), Date.now()) : undefined; // F5F62API-3: the worker's own line, only while it works
  if (reported) return { tone: 'working', ...reported };
  if (current !== 'empty' && current !== 'new' && !byAction) {
    const text = current === 'backoff' ? backoffLabel(backoffUntil(task, state), Date.now()) : statusText(current); // #805: with the time left
    return { tone: current, text, title: current === 'approval' && live?.wait !== undefined ? t('wait.foot.approvalTitle') : undefined };
  }
  const setup = live?.setup;
  if (setup) return { text: setup.step === undefined ? t('event.starting') : t('task.setupStep', { detail: setup.step }) };
  const progress = commandsProgress(task, state) ?? evaluateProgress(task, state); // #755, #877: a held stage's line, after the setup's own
  if (progress !== undefined) return { text: progress };
  if (error !== undefined) return { text: taskError(error) }; // #755, #834: a stage action's failure in the viewer's language
  if (byAction) return { tone: 'working', text: statusText('working') }; // an action whose progress has nothing to say yet
  if (current === 'new') return { text: statusText('new') }; // #727: new, muted; #54: a blocker has its own line, not the footer
  return isPrOpen(task, state) ? { text: t('task.prOpen'), isPrOpen: true } : {};
}

// The title (#134, 1b): the workspace's colour square before the id, its name as the square's title, two lines at most. No square when no rule
// resolves a workspace (#179). A child's ↳ after the square, whether the tree toggle is on or off; a root has none (#34). A cut title shows in
// full on hover (#91), in a tooltip over the card's drag hint while the pointer is on it; not selectable, so the card keeps its grab cursor (#284)
export function TaskTitle({ task, state }: { task: Task; state: State }) {
  const titleRef = useRef<HTMLSpanElement>(null);
  const workspace = resolveWorkspace(task, state.workspaces, state.sourceWorkspaces, state.tasks);
  const isChild = parentOf(state.tasks, task.item.itemId) !== undefined;
  return (
    <CutTitle text={taskLabel(task)} cutRef={titleRef}>
      <span ref={titleRef} className="line-clamp-2 select-none font-medium text-xs leading-4">
        {workspace !== undefined && <WorkspaceSquare name={workspace} title={workspace} className="mr-1.5 inline-block size-2 rounded-[2px] align-middle" />}
        {isChild && <span aria-hidden="true" className="mr-1 font-mono font-normal text-muted-foreground">↳</span>}
        {taskLabel(task)}
      </span>
    </CutTitle>
  );
}

// The tries the transition the task came through took (#134), `falhou · 1/3`; nothing on an arrow with no limit
function triesText(task: Task, state: State): string | undefined {
  const tries = viaTries(state, activityOf(state, task.item.itemId));
  return tries === undefined ? undefined : t('task.tries', tries);
}

// The task's PRs at a glance (#698): the own repository's stack and how much of it merged, then the PRs of other repositories. Only with a
// slice PR or PRs in several repositories: a lone PR already shows as the footer's status
function PrLine({ task, state }: { task: Task; state: State }) {
  const [own, ...others] = prGroups(prsOf(state, task.item.itemId), task.item.facets?.repository);
  if (own === undefined || (others.length === 0 && own.type === undefined)) return null;
  const stack = own.type === undefined ? [] : [`${t(`prs.type.${own.type}`)} ${t('prs.mergedShort', { x: own.merged, y: own.slices })}`];
  const more = others.length === 0 ? [] : [others.length === 1 ? t('prs.moreRepo', { n: others[0].lines.length, repo: repoName(others[0].repo) }) : t('prs.moreRepos', { n: others.length })];
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
      <GitPullRequestIcon aria-hidden="true" className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{[...stack, ...more].join(' · ')}</span>
    </div>
  );
}

// #354: ✕ beside the status while the task carries an error, refused as the route is while a run holds the task or it is leaving. The card's
// click-to-open skips any click inside a button, so pressing it never opens the task. An epic's card has none: its error is dismissed from
// its details only (the user's call)
function DismissErrorButton({ task, state }: { task: Task; state: State }) {
  if (task.item.epic !== undefined || activityOf(state, task.item.itemId)?.error === undefined) return null;
  const label = t('task.dismissError');
  return (
    <Button
      type="button" variant="ghost" size="xs" aria-label={label} title={label} disabled={!canDismissError(task, state)} className="shrink-0 px-1"
      onClick={() => void act(`/tasks/${encodeURIComponent(task.item.itemId)}/dismiss-error`)}
    >
      ✕
    </Button>
  );
}

interface TaskButtonProps {
  task: Task; state: State; onOpen?(taskId: string): void;
  variant?: 'default' | 'outline'; // #577 decision 9: the list fills it only while the task needs you; the card keeps default
}

// The one button (#542) and the Start dialog iniciar opens on executar etapas (#543). The dialog outlives the button: its start takes a worker
// at once, so iniciar turns into abrir while the dialog still shows the worktree's setup (#351). The list's row renders it too (#577)
export function TaskButton({ task, state, onOpen, variant = 'default' }: TaskButtonProps) {
  const [isStarting, setIsStarting] = useState(false);
  const opener = useOpenStarted();
  const openActivity = useOpenActivity(task, state);
  const workerless = useContext(WorkerlessContext);
  const action = taskAction(task, state, workerless);
  const id = encodeURIComponent(task.item.itemId);
  const work = `/activities/${encodeURIComponent(workIdOf(state, task.item.itemId) ?? '')}`; // the live activity, else a deleted one's record a continue resumes from (#629)
  const started = (): void => opener?.(task.item.itemId); // a run is coming: its task goes to the center once it shows (#457)
  const press: Record<Exclude<TaskAction, 'approve'>, () => void> = {
    details: () => onOpen?.(task.item.itemId),
    open: () => openActivity?.(),
    resume: () => openActivity?.(),
    continue: () => void actThen(`${work}/continue`, started, { size: shownSize() }),
    delete: () => void act(`/tasks/${id}/start`), // the stage's own git: no run to show
    start: () => setIsStarting(true),
    retry: () => setIsStarting(true), // #304: what start did in a CI stage, under the name that says it
  };
  return (
    <>
      {action === 'approve' && <ApproveButton task={task} state={state} isShort size="xs" variant={variant} />}
      {action !== undefined && action !== 'approve' && (
        <Button type="button" size="xs" variant={action === 'delete' ? 'destructive' : variant} onClick={press[action]}>{t(ACTION_LABEL[action])}</Button>
      )}
      {isStarting && <StartDialog state={state} taskId={task.item.itemId} initialMode="stages" onStarted={started} onClose={() => setIsStarting(false)} />}
    </>
  );
}

// A click on the task's free area opens it in the panel. Its buttons keep doing only their own thing, and a click inside a dialog one of them
// opened (portaled out of the element, yet still bubbling through React) is not the task's either. A drag fires no click. The list's row shares it (#577)
export const openOnClick = (itemId: string, onOpen?: (taskId: string) => void) => (e: MouseEvent<HTMLElement>): void => {
  const target = e.target as Element;
  if (!onOpen || !e.currentTarget.contains(target) || target.closest('button, a')) return;
  onOpen(itemId);
};

// #1268: nothing for the user to press while something outside holds the wait; the card's own click opens the details, whose stop ends it. A merge
// the approval started keeps its abrir only while it waits for checks (#1240, #1289)
const isHeldOutside = (task: Task, state: State): boolean =>
  taskState(task, state) === 'external' && !isApprovalMerging(activityOf(state, task.item.itemId));

interface FlowTaskProps {
  task: Task; state: State; dragHandlers: TaskDragHandlers; isDimmed: boolean; isDropBefore: boolean;
  isSelected: boolean; // the task the detail panel shows (redesign 10)
  onOpen?(taskId: string): void;
  indent?: number; // #34: the tree grouping's left margin, in px
  onFocusTree?(itemId: string): void; // #34: focus › on a parent's card; #35 passes it
  isFaded?: boolean; // #35: outside the flow's focus
}

// #1268: what an external wait waits for wraps between its conditions instead of being cut, so a count never parts from its name
const unbroken = (text: string): string => text.replaceAll(' · ', '\u00a0·\u00a0');

// #719: the status and what follows it clip between the auto badge and the button, so the button never crosses the card's border at any
// column width; clipped, the status and the tries show in full on hover
function FooterStatus({ task, state, status, tries }: { task: Task; state: State; status: TaskStatus; tries: string | undefined }) {
  const groupRef = useRef<HTMLSpanElement>(null);
  const statusRef = useRef<HTMLSpanElement>(null); // an ellipsized status leaves the group unclipped, so it is measured on its own
  const waitFor = status.tone === 'backoff' && backoffUntil(task, state) === undefined ? semaphoreWait(task, state)?.semaphore : undefined; // only on the wait's own aguardando, never on a question's or an API backoff's word
  const isWaiting = status.tone === 'external';
  const colour = status.isPrOpen ? 'text-external' : status.tone ? TONE_TEXT[status.tone] : 'text-muted-foreground';
  // #1394: a place replaces the word new; any other word (an open PR) stays before it
  const place = useContext(PicksContext).picks.places[task.item.itemId];
  const text = place !== undefined && taskState(task, state) === 'new' ? undefined : status.text;
  const full = [text, place === undefined ? undefined : `${t('pick.next')} · ${ordinal(place)}`, tries].filter((part) => part !== undefined).join(' · ');
  return (
    <CutTitle text={full} cutRef={[groupRef, statusRef]}>
      <span ref={groupRef} className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
        {text !== undefined && (
          <span ref={statusRef} title={status.title ?? (waitFor === undefined ? undefined : t('semaphore.waitTitle', { sem: waitFor }))} className={`min-w-0 ${isWaiting ? 'whitespace-normal' : 'truncate'} ${colour}`}>
            {isWaiting ? unbroken(text) : text}
          </span>
        )}
        <NextPlace task={task} state={state} />
        <DismissErrorButton task={task} state={state} />
        {tries !== undefined && <span className="shrink-0 text-muted-foreground">{tries}</span>}
        <StageOutputButton task={task} state={state} />
      </span>
    </CutTitle>
  );
}

/** A task of the flow (redesign 10, #542): the title with the workspace square, and a footer with the auto badge, the status and one button. The
 * border and the selected ring take the status colour, the details' hovered tree row's highlight over both (#36). A child shows ↳ and a parent
 * its children's progress, with no auto badge (#34). Out of the flow's focus it reads at .3, under a drag's .5, which marks the card in hand
 * (#35). Drag, click-to-open and the right-click menu stay. */
export function FlowTask({ task, state, dragHandlers, isDimmed, isDropBefore, isSelected, onOpen, indent = 0, onFocusTree, isFaded = false }: FlowTaskProps) {
  const status = taskStatus(task, state);
  const tries = triesText(task, state);
  const { tone } = status;
  const ring = isSelected ? `ring-2 ${TONE_RING[tone ?? 'empty']}` : '';
  // #34: a parent never runs while it waits, so it carries no auto badge; the highlight wins over the status border and the selected ring.
  // #36: the highlight is the details' tree row under the pointer, one source for every card, the list panel's included
  const isParent = childSegments(state, task).length > 0; // #1213: an archived child still makes a parent
  const isHighlighted = useContext(TreeHoverContext).hoveredId === task.item.itemId;
  const frame = isHighlighted ? 'border-foreground ring-2 ring-foreground/25' : `${tone ? TONE_BORDER[tone] : ''} ${ring}`;
  const openActivity = useOpenActivity(task, state);
  const onKeyDown = useTaskNavKeys(task, state, onOpen, openActivity); // #585
  const isUnderway = isMergeUnderway(answerableActivity(task, state));
  const item = (
    <li
      {...dragHandlers}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable so the search's focus operations act on it (#584); a click focuses it too
      tabIndex={0}
      data-task-id={task.item.itemId}
      data-drop={isDropBefore ? 'before' : undefined}
      aria-current={isSelected ? 'true' : undefined}
      style={indent > 0 ? { marginLeft: indent } : undefined}
      onClick={openOnClick(task.item.itemId, onOpen)}
      onKeyDown={onKeyDown}
      title={t(dragHint(task, state))} // what a drag may do with it (#366)
      className={`relative flex cursor-grab outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 flex-col gap-[5px] rounded-lg border bg-background px-2 py-[7px] before:absolute before:inset-x-0 before:-top-1 before:hidden before:h-0.5 before:content-[''] before:bg-primary data-[drop=before]:before:block ${frame}${task.outOfListing === undefined ? '' : ' border-dashed'} ${isDimmed ? 'opacity-50' : isFaded ? 'opacity-30' : ''}`}
    >
      <TaskTitle task={task} state={state} />
      {isParent && <TreeProgress task={task} state={state} onFocusTree={onFocusTree} />}
      <PrLine task={task} state={state} />
      <SyncLine task={task} state={state} /> {/* #854 */}
      <BlockedLine task={task} state={state} />
      <ListingLine task={task} />
      <SemaphoreLine task={task} state={state} />
      <div className={`flex min-w-0 items-center gap-1.5 text-xs${isUnderway ? ' min-h-6' : ''}`}>{/* min-h-6: the height of the button it hides, so the card keeps its height (#1289) */}
        {task.auto && !isParent && task.item.epic === undefined && <span className={`shrink-0 rounded-sm border px-1 font-medium ${taskAutoBadge(task, state)}`}>{t('flow.auto')}</span>}
        <FooterStatus task={task} state={state} status={status} tries={tries} />
        {!isHeldOutside(task, state) && !isUnderway && <span className="ml-auto flex shrink-0 items-center gap-1.5"><TaskButton task={task} state={state} onOpen={onOpen} /></span>}
      </div>
    </li>
  );
  return <TaskMenu task={task} state={state}>{item}</TaskMenu>;
}
