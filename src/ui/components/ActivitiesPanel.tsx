import { ChevronDownIcon, GitBranchIcon, PlusIcon } from 'lucide-react';
import { type ReactNode, type Ref, type RefObject, useEffect, useRef, useState } from 'react';
import { taskTotals } from '../../record-kit';
import { taskLabel, resolveWorkspace } from '../../tasks';
import { localWorker } from '../../local-sessions.js';
import { displayBinding } from '../../shortcuts';
import type { Task, Session, Worker, Flow } from '../../types';
import { ActivityGroupList } from '@/components/ActivityGroups';
import { useBranches } from '@/components/QuickDialogs';
import { LocalRunLine, LocalSessionLines, localLines, TaskSessionLine } from '@/components/SessionLines';
import { StatusWord } from '@/components/StatusWord';
import { TerminalLines } from '@/components/TerminalLines';
import { WorkspaceMenu } from '@/components/WorkspaceMenu';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { t } from '@/i18n';
import { type Activity, isTask, type LocalActivity, localKey, mergedRuns, type TaskActivity, type TaskActivitySession } from '@/lib/activities';
import { useWorkspaceView, type WorkspaceView } from '@/lib/activities-view';
import { groupActivities, workspaceSummary } from '@/lib/activity-groups';
import { CutTitle } from '@/lib/cut-title';
import { binding, isMac } from '@/lib/shortcut-bindings';
import type { StateWord } from '@/lib/state-word';
import { compact } from '@/lib/usage';
import { useWorktreeStates, type WorktreeState, worktreeText } from '@/lib/worktree-states';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';

/** What the sidebar reaches beyond its list (redesign 03): the Start dialog (in a workspace from its +), Settings on workspaces, and each
 * activity's right-click menu, a task's and a local activity's (#590) (absent in the terminal's harness: the row alone). */
export interface ActivitiesNav {
  newActivity(workspace?: string): void; addWorkspace?(): void;
  menu?(task: Task, row: ReactNode): ReactNode; localMenu?(activity: LocalActivity, row: ReactNode): ReactNode;
}

export interface ActivitiesPanelProps {
  activities: Activity[]; workspaces: string[]; sourceWorkspaces?: Record<string, string>; workers: Worker[];
  flows: Flow[]; // the comb's flows (#586, #723): the stages a workspace groups its activities by, and each task's own flow's last stage, which one is done
  selected?: string; onSelect(key: string): void; // activityKey's: a task's item id, or local/<workspace> (#590)
  shown?: string; // the run the center's focused group shows (#492), handed only while the center is Atividades'
  onOpenRun(key: string, ptyId: string): void; // a session's click: that run in its activity (#492)
  nav: ActivitiesNav;
  isShown?: boolean; // the tab is on screen: the checkouts' branches and the worktree states are read then, and again each time it shows
}

// The guide line the session lines hang on, under an activity's row and under a workspace's local entry alike
const GUIDE = 'flex flex-col gap-px border-empty border-l pl-[9px]';

// ⌘N as the user bound it, or nothing once unbound
function NewKey() {
  const current = binding('newActivity');
  if (current === null) return null;
  return <span className="ml-auto text-muted-foreground text-xs tracking-widest">{displayBinding(current, isMac())}</span>;
}

/** The + of the sidebar's header and of each workspace (redesign 03): nova atividade… opens the Start dialog, a task created there running
 * in the + 's workspace, and adicionar workspace… opens Settings on workspaces. With no workspace yet (#657), nova atividade… is disabled with
 * the reason. */
export function PlusMenu({ nav, label, workspace, hasWorkspace = true }: { nav: ActivitiesNav; label: string; workspace?: string; hasWorkspace?: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="icon-xs" variant="ghost" aria-label={label}><PlusIcon /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[260px]">
        <DropdownMenuItem disabled={!hasWorkspace} onSelect={() => nav.newActivity(workspace)} className="flex-col items-stretch gap-0.5">
          <span className="flex items-center">{t('activities.new')}<NewKey /></span>
          <span className="text-muted-foreground text-xs">{t(hasWorkspace ? 'activities.newHint' : 'workspace.addFirst')}</span>
        </DropdownMenuItem>
        {nav.addWorkspace && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={nav.addWorkspace}>{t('activities.addWorkspaceMenu')}</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// The activity's branch and its worktree's state (#586): no branch yet, the state alone; neither, no line
function WorktreeLine({ branch, state }: { branch?: string; state?: WorktreeState }) {
  if (branch === undefined && state === undefined) return null;
  return (
    <span className="flex w-full min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
      <GitBranchIcon className="size-3 shrink-0" />
      <span className="min-w-0 flex-1 truncate font-mono">{branch ?? ''}</span>
      {state && <span className="shrink-0 whitespace-nowrap">{worktreeText(state)}</span>}
    </span>
  );
}

// The activity's own line (#663, #696, #1268), between the worktree line and the sessions: review, an external wait or an open PR in the card's
// words and colour (#1313), cut ones in full on hover; sleeping muted (it is not a status), both as `<word> · sleeping`; none, no line
function StatusLine({ word, isSleeping }: { word?: StateWord; isSleeping: boolean }) {
  const wordRef = useRef<HTMLSpanElement>(null);
  if (word === undefined && !isSleeping) return null;
  return (
    <span className="flex w-full min-w-0 items-center gap-1.5 text-xs">
      {word && (
        <CutTitle text={word.text} cutRef={wordRef}>
          <span className="flex min-w-0 items-center gap-[5px]">
            {word.dot !== undefined && <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${word.dot}`} />}
            <span ref={wordRef} title={word.title} className={`min-w-0 truncate ${word.className}`}>{word.text}</span>
          </span>
        </CutTitle>
      )}
      {word && isSleeping && <span className="shrink-0 text-muted-foreground">·</span>}
      {isSleeping && <span className="shrink-0 text-muted-foreground">{t('session.sleeping')}</span>}
    </span>
  );
}

type RowsProps = Pick<ActivitiesPanelProps, 'workers' | 'selected' | 'shown' | 'onSelect' | 'onOpenRun' | 'nav'> & { worktrees: Record<string, WorktreeState> };
type EntryProps = Omit<RowsProps, 'selected' | 'worktrees'> & {
  activity: TaskActivity; isSelected: boolean; worktree?: WorktreeState; showWorktree: boolean; isCollapsed: boolean; onToggle?(): void;
  entryRef?: Ref<HTMLDivElement>; // the selected entry's block, which a reveal scrolls to (#913)
};

// The sessions a task's guide line lists: a terminal running one of its live sessions draws it in its place, so it is not listed again (#347)
function listedSessions(activity: TaskActivity): TaskActivitySession[] {
  const merged = mergedRuns(activity.terminals);
  return activity.sessions.filter((entry) => entry.run === undefined || !merged.has(entry.run.ptyId));
}

// What TaskLines draws, counted (#913): a collapsed task's marker says this many, and expanding shows this many. Each terminal is one line,
// its own or the session's in its place
const lineCount = (activity: TaskActivity): number => listedSessions(activity).length + (activity.terminals ?? []).length;

// The guide line under a task's row (#614, #696): its sessions, then its kept terminals. A terminal running one of its live sessions is drawn
// as that session's line in its place, and the session is not listed again (#347)
function TaskLines({ activity, shown, onOpenRun }: { activity: TaskActivity; shown?: string; onOpenRun(ptyId: string): void }) {
  const line = (entry: TaskActivitySession): ReactNode => (
    <TaskSessionLine key={entry.session?.id ?? entry.run?.ptyId} activity={activity} entry={entry} shown={shown} onOpenRun={onOpenRun} />
  );
  const inTerminal = (runId: string): ReactNode => {
    const entry = activity.sessions.find((e) => e.run?.ptyId === runId);
    return entry === undefined ? undefined : line(entry);
  };
  return (
    <>
      {listedSessions(activity).map(line)}
      <TerminalLines terminals={activity.terminals ?? []} shown={shown} onOpen={onOpenRun} sessionLine={inTerminal} />
    </>
  );
}

// A collapsed task's marker (#913): how many lines it hides, then waiting in its colour. Approval and review are already on the status line,
// which never collapses (#663). The count is read as a sentence, not a bare number
function HiddenMarker({ count, isWaiting }: { count: number; isWaiting: boolean }) {
  return (
    <span className="flex shrink-0 items-center gap-1 text-muted-foreground text-xs">
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">{t(count === 1 ? 'activities.taskHiddenOne' : 'activities.taskHidden', { n: count })}</span>
      {isWaiting && <span aria-hidden="true">·</span>}
      {isWaiting && <StatusWord status="waiting" />}
    </span>
  );
}

// A task's own collapse (#913): the headers' chevron, in the row's gutter. A sibling of the row, since a button holds no button. Its name
// is fixed and leaves the task's title out, so a search for the row by its title finds the row alone; aria-expanded says the state
function TaskChevron({ isCollapsed, onToggle }: { isCollapsed: boolean; onToggle(): void }) {
  return (
    <button
      type="button" aria-expanded={!isCollapsed} aria-label={t('activities.taskLines')}
      onClick={onToggle} className="absolute top-[9px] left-1.5 flex cursor-pointer text-muted-foreground hover:text-foreground"
    >
      <ChevronDownIcon className={`size-3 shrink-0 ${isCollapsed ? '-rotate-90' : ''}`} />
    </button>
  );
}

// An activity as one block (#586): the row (its title, then the worktree line) picks the activity (#457), and its sessions sit inside the
// block on a guide line, each opening its run (#492). Siblings, never nested: a button holds no button. The selected block takes the muted
// fill whole. Only the selected activity's sessions can be the shown one, since the center shows the selected activity. Collapsed (#913), the
// guide line goes and the row's marker says how many lines it hid
function ActivityEntry({ activity, isSelected, worktree, showWorktree, isCollapsed, onToggle, entryRef, workers, shown, onSelect, onOpenRun, nav }: EntryProps) {
  const { task } = activity;
  const id = task.item.itemId;
  const lines = lineCount(activity);
  const isHidden = isCollapsed && lines > 0;
  // the detail's total: the working time, the waiting left out (#248); its own activity is what its workers point at (#629)
  const total = taskTotals({ workers, activities: [activity.activity], activityRecords: activity.records }, task, Date.now());
  const row = (
    <button
      type="button" aria-current={isSelected ? 'true' : undefined} onClick={() => onSelect(id)}
      className="flex w-full min-w-0 cursor-pointer flex-col gap-0.5 text-left"
    >
      <span className="flex w-full min-w-0 items-center gap-2 text-[13px]">
        <span className="min-w-0 flex-1 truncate">{taskLabel(task)}</span>
        {activity.worker && <span className="shrink-0 rounded-[4px] border px-1 font-medium text-[11px]">{t('activities.worker')}</span>}
        {isHidden && <HiddenMarker count={lines} isWaiting={activity.status === 'waiting'} />}
        <span className="shrink-0 whitespace-nowrap text-muted-foreground text-xs">{compact(total.ms - total.waitingMs)}</span>
      </span>
      {showWorktree && <WorktreeLine branch={activity.activity.branch} state={worktree} />}
      {/* approval, the external wait and an open PR are the task's state once no session works (#663, #1268): no session line says them */}
      <StatusLine word={activity.word} isSleeping={activity.sleeping === true} />
    </button>
  );
  return (
    <div ref={entryRef} className={`relative flex flex-col rounded-md py-1.5 pr-2 pl-5 ${isSelected ? 'bg-muted' : 'hover:bg-accent/50'}`}>
      {lines > 0 && onToggle && <TaskChevron isCollapsed={isCollapsed} onToggle={onToggle} />}
      {nav.menu ? nav.menu(task, row) : row}
      {lines > 0 && !isHidden && (
        <div className={`mt-1 ml-[2px] ${GUIDE}`}>
          <TaskLines activity={activity} shown={isSelected ? shown : undefined} onOpenRun={(ptyId) => onOpenRun(id, ptyId)} />
        </div>
      )}
    </div>
  );
}

// How a list draws its entries: the worktree line per the route (#586); collapsed per the workspace's view (#913), which the no-workspace
// list has none of, so its entries get no chevron; and the ref a reveal scrolls to, on the selected entry only
interface EntryView { showWorktree: boolean; collapsedTasks?: readonly string[]; onToggleTask?(id: string): void; selectedRef?: Ref<HTMLDivElement> }

// One activity's block as its list renders it: selected per the tab, its worktree state per the route (#586)
function entryOf({ selected, worktrees, ...rest }: RowsProps, { showWorktree, collapsedTasks = [], onToggleTask, selectedRef }: EntryView): (activity: TaskActivity) => ReactNode {
  return (activity) => {
    const id = activity.task.item.itemId;
    const isSelected = id === selected;
    return (
      <ActivityEntry
        key={id} activity={activity} isSelected={isSelected} worktree={worktrees[id]} showWorktree={showWorktree} isCollapsed={collapsedTasks.includes(id)}
        onToggle={onToggleTask && (() => onToggleTask(id))} entryRef={isSelected ? selectedRef : undefined} {...rest}
      />
    );
  };
}

interface HeaderProps {
  name: string; isOpen: boolean; summary: string; onToggle(): void; nav: ActivitiesNav; view: WorkspaceView; onView(patch: Partial<WorkspaceView>): void;
  onCollapseTasks(): void; onExpandTasks(): void;
}

// The workspace's header: collapse, its colour, its name (never wrapped), the collapsed workspace's summary (#586), then + and ⋯
function WorkspaceHeader({ name, isOpen, summary, onToggle, nav, view, onView, onCollapseTasks, onExpandTasks }: HeaderProps) {
  return (
    <div className="flex items-center gap-1 px-1.5 py-1 font-medium text-xs">
      <button type="button" aria-expanded={isOpen} onClick={onToggle} className="flex min-w-0 cursor-pointer items-center gap-1.5 text-left">
        <ChevronDownIcon className={`size-3 shrink-0 text-muted-foreground ${isOpen ? '' : '-rotate-90'}`} />
        <WorkspaceSquare name={name} />
        <span className="truncate">{name}</span>
      </button>
      <span className="min-w-0 flex-1 truncate text-right font-normal text-muted-foreground">{isOpen ? '' : summary}</span>
      <PlusMenu nav={nav} label={t('activities.newIn', { name })} workspace={name} />
      <WorkspaceMenu
        name={name} view={view} onView={onView} onCollapseTasks={onCollapseTasks} onExpandTasks={onExpandTasks} onSettings={nav.addWorkspace}
      />
    </div>
  );
}

type LocalProps = Omit<RowsProps, 'worktrees'> & {
  name: string; branch?: string | null; local?: LocalActivity; sessions: Session[]; lines: LocalLineState; isCollapsed: boolean; onToggle(): void;
};
type LocalLinesArgs = Pick<LocalProps, 'name' | 'local' | 'sessions' | 'workers'>;
interface LocalLineState { count: number; isWaiting: boolean }

// What the local entry's collapse needs (#1033): the lines expanding draws, as LocalSessionLines and TerminalLines draw them, and whether
// one of its sessions waits on the user, a kept one by its worker or a live one not kept yet by its run
function localLineState({ name, local, sessions, workers }: LocalLinesArgs): LocalLineState {
  const terminals = local?.terminals ?? [];
  const { listed, unkept } = localLines({ workspace: name, sessions, workers, runs: local?.sessions ?? [], except: mergedRuns(terminals) });
  const isWaiting = sessions.some((s) => localWorker(workers, name, s.id)?.status === 'waiting') || (local?.sessions ?? []).some((r) => r.status === 'waiting');
  return { count: listed.length + unkept.length + terminals.length, isWaiting };
}

// A workspace's local activity (#590): its row, selectable like any activity, with its checkout's branch, and under it its local sessions
// (#587), a live one opening its run and a stopped one continued. No time, no worker badge, no delete: it holds no task and never goes. A
// block like a task's (#1033): its chevron hides its lines, and the row's marker says how many it hid
function LocalEntry({ name, branch, local, sessions, workers, selected, shown, onSelect, onOpenRun, nav, lines, isCollapsed, onToggle }: LocalProps) {
  const key = localKey(name);
  const isSelected = key === selected;
  const { count, isWaiting } = lines;
  const isHidden = isCollapsed && count > 0;
  const lineProps = { workspace: name, sessions, workers, runs: local?.sessions ?? [], shown: isSelected ? shown : undefined, onOpenRun: (ptyId: string) => onOpenRun(key, ptyId) };
  const row = (
    <button
      type="button" aria-current={isSelected ? 'true' : undefined} onClick={() => onSelect(key)}
      className="flex w-full min-w-0 cursor-pointer items-center gap-2 text-left text-[13px]"
    >
      <span className="shrink-0">{t('activities.local')}</span>
      {branch && <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground text-xs">{branch}</span>}
      {isHidden && <HiddenMarker count={count} isWaiting={isWaiting} />}
    </button>
  );
  return (
    <div className={`relative flex flex-col rounded-md py-1.5 pr-2 pl-5 ${isSelected ? 'bg-muted' : 'hover:bg-accent/50'}`}>
      {count > 0 && <TaskChevron isCollapsed={isCollapsed} onToggle={onToggle} />}
      {local && nav.localMenu ? nav.localMenu(local, row) : row}
      {count > 0 && !isHidden && (
        <div className={`mt-1 ml-[2px] ${GUIDE}`}>
          <LocalSessionLines {...lineProps} except={mergedRuns(local?.terminals)} />
          <TerminalLines terminals={local?.terminals ?? []} shown={lineProps.shown} onOpen={lineProps.onOpenRun} sessionLine={(runId) => <LocalRunLine {...lineProps} runId={runId} />} />
        </div>
      )}
    </div>
  );
}

type GroupProps = RowsProps & { name: string; branch?: string | null; activities: TaskActivity[]; flows: Flow[]; localSessions: Session[]; local?: LocalActivity };

interface RevealArgs { activities: TaskActivity[]; flows: Flow[]; view: WorkspaceView; setView(patch: Partial<WorkspaceView>): void }

/** Selecting a task this workspace hides (#913), from ⌘P or a focus, opens the workspace and the task's group, never the task, then scrolls
 * its row into view. Only a change of the selected id reveals: a mount does not, nor a change of the view or the list, so the selected task's
 * workspace or group still collapses. Returns the ref the selected entry's block takes. */
function useRevealSelected(selected: string | undefined, { activities, flows, view, setView }: RevealArgs): RefObject<HTMLDivElement | null> {
  const entry = useRef<HTMLDivElement>(null);
  const last = useRef(selected);
  const [reveals, setReveals] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: selected is the only trigger (#913): a change of the view or the list must not reveal again
  useEffect(() => {
    if (selected === last.current) return;
    last.current = selected;
    const key = groupActivities(activities, view.mode, flows).find((g) => g.items.some((a) => a.task.item.itemId === selected))?.key;
    if (key === undefined || (view.isOpen && !view.collapsed.includes(key))) return;
    setView({ isOpen: true, collapsed: view.collapsed.filter((k) => k !== key) });
    setReveals((n) => n + 1);
  }, [selected]);
  // after the render that mounted the revealed row, so the ref holds it; jsdom has no scrollIntoView
  useEffect(() => {
    if (reveals > 0) entry.current?.scrollIntoView?.({ block: 'nearest' });
  }, [reveals]);
  return entry;
}

const toggled = (keys: string[], key: string): string[] => (keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]);

// A workspace: its local activity first (#590), outside any stage or status group, then its task activities in the groups its ⋯ picks (#586)
function WorkspaceGroup({ name, branch, activities, flows, localSessions, local, ...rows }: GroupProps) {
  const [view, setView] = useWorkspaceView(name);
  const selectedRef = useRevealSelected(rows.selected, { activities, flows, view, setView });
  const toggle = (key: string): void => setView({ collapsed: toggled(view.collapsed, key) });
  // a task's collapse is part of the saved view too (#913), under its item id
  const toggleTask = (id: string): void => setView({ collapsedTasks: toggled(view.collapsedTasks, id) });
  // every block with lines to hide (#913), the local entry's under its local key (#1033): one with none has no chevron to show it collapsed
  const localState = localLineState({ name, local, sessions: localSessions, workers: rows.workers });
  const hasLocalLines = localState.count > 0;
  const collapseTasks = (): void => setView({
    collapsedTasks: [...(hasLocalLines ? [localKey(name)] : []), ...activities.filter((a) => lineCount(a) > 0).map((a) => a.task.item.itemId)],
  });
  return (
    <section aria-label={name} className="flex flex-col gap-0.5">
      {/* open or closed is part of the workspace's saved view, so a restart or a remount keeps it (#779) */}
      <WorkspaceHeader
        name={name} isOpen={view.isOpen} summary={workspaceSummary(activities)} onToggle={() => setView({ isOpen: !view.isOpen })}
        nav={rows.nav} view={view} onView={setView} onCollapseTasks={collapseTasks} onExpandTasks={() => setView({ collapsedTasks: [] })}
      />
      {view.isOpen && (
        <>
          <LocalEntry
            name={name} branch={branch} local={local} sessions={localSessions} lines={localState} isCollapsed={view.collapsedTasks.includes(localKey(name))}
            onToggle={() => toggleTask(localKey(name))} {...rows}
          />
          <ActivityGroupList
            groups={groupActivities(activities, view.mode, flows)} isFlat={view.mode === 'none'} collapsed={view.collapsed}
            onToggle={toggle} entry={entryOf(rows, { showWorktree: view.showWorktree, collapsedTasks: view.collapsedTasks, onToggleTask: toggleTask, selectedRef })}
          />
        </>
      )}
    </section>
  );
}

/** The Activities tab (#457, redesign 03): one group per workspace, each with its local entry and its activities grouped by stage, by status
 * or not at all (#586), and the activities that resolve to no workspace after them, a flat list with no menu. An activity shows with nothing
 * running while its worktree is on disk: its title, worker on the automation's, its total time, its worktree line, and under it one line per
 * session of its task with its own status, sleeping while no run holds it (#614); its status line (#696), and after its sessions one line per
 * terminal it keeps. Plain buttons, never list items: the main window's tasks are the page's own. */
export function ActivitiesPanel({ activities: all, workspaces, sourceWorkspaces, flows, isShown = true, ...rest }: ActivitiesPanelProps) {
  const activities = all.filter(isTask); // a local activity is its workspace's first row, in no group (#590)
  // ponytail: read when the tab shows and when the workspaces change; a checkout switched while it stays on screen waits for the next one
  const branches = useBranches(isShown, workspaces.join('\n'));
  // A Stop is when a worktree changes (#586): read again when the set of activities or any of their statuses changes, never on a timer
  const worktrees = useWorktreeStates(isShown, activities.map((a) => `${a.task.item.itemId}:${a.status}`).join('\n'));
  const rows: RowsProps = { ...rest, worktrees };
  const of = (name?: string): TaskActivity[] => activities.filter((a) => resolveWorkspace(a.task, workspaces, sourceWorkspaces) === name);
  const localOf = (name: string): LocalActivity | undefined => all.find((a): a is LocalActivity => a.kind === 'local' && a.workspace === name);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <nav aria-label={t('dock.activities')} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1.5 py-1">
        {workspaces.map((name) => (
          <WorkspaceGroup key={name} name={name} branch={branches[name]} activities={of(name)} flows={flows} localSessions={localOf(name)?.record.sessions ?? []} local={localOf(name)} {...rows} />
        ))}
        <div className="flex flex-col gap-0.5 empty:hidden">{of(undefined).map(entryOf(rows, { showWorktree: true }))}</div>
      </nav>
      {rest.nav.addWorkspace && (
        <button
          type="button" onClick={rest.nav.addWorkspace}
          className="flex shrink-0 cursor-pointer items-center gap-1.5 border-t px-3 py-2 text-muted-foreground text-xs hover:text-foreground"
        >
          <PlusIcon className="size-3" />
          {t('activities.addWorkspace')}
        </button>
      )}
    </div>
  );
}
