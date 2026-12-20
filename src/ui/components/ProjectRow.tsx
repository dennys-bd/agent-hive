import { ChevronDownIcon, ChevronRightIcon, CornerDownRightIcon, GitForkIcon } from 'lucide-react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { prsOf } from '../../activities';
import { isReadOnly } from '../../field-values';
import { prNumber } from '../../pull-requests';
import { flowOf } from '../../flows';
import { HIVE_SOURCE, resolveWorkspace } from '../../tasks';
import type { Flow, ItemField, ProjectField, ProjectItem, ProjectPr, ProjectView, Signal, State, Task } from '../../types';
import type { ReactNode } from 'react';
import { BlockedByCell } from '@/components/BlockedByCell';
import { CreateTaskButton } from '@/components/CreateTaskButton';
import { FieldEditor } from '@/components/FieldEditor';
import { HiveStageMenu } from '@/components/HiveStageMenu';
import { ProjectStatusSelect } from '@/components/ProjectStatusSelect';
import { Button } from '@/components/ui/button';
import type { FieldAnswer } from '@/hooks/use-item-fields';
import { t } from '@/i18n';
import type { SubIssueCount } from '@/lib/project-tree';
import { type DateKey, DATES, type ProjectColumn } from '@/lib/project-columns';
import { stateWord } from '@/lib/state-word';
import { isPrOpen, taskState } from '@/lib/task-state';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';

// A PR's checks as handoff 01 marks them, in the status colours their signal stands for
const CHECK: Record<Signal, { mark: string; tone: string }> = {
  green: { mark: '✓', tone: 'text-working' }, yellow: { mark: '●', tone: 'text-waiting' }, red: { mark: '✕', tone: 'text-destructive' },
};
const CHIP = 'max-w-full shrink-0 truncate rounded-[4px] border px-1.5 text-muted-foreground text-xs';

const ASSIGNEES = 'Assignees'; // GitHub's built-in field: the view shows it as a fixed column, never by name (#686)
const LABELS = 'Labels'; // GitHub's built-in field, a fixed column as the assignees (#60)

// A field column's value as its editor takes it (#686): the options the view knows; a milestone's, an issue type's or the assignees' are read
// when the menu opens
function itemField(field: ProjectField, item: ProjectItem): ItemField {
  const value = Object.hasOwn(item.fields, field.name) ? item.fields[field.name] : null;
  return { name: field.name, type: field.type, value, ...(field.options === undefined ? {} : { options: field.options }), ...(isReadOnly(field.type) ? { readOnly: true as const } : {}) };
}

/** A row's PRs (#698, #757): a task's are its own, the ones its workers opened; any other row's are the PRs the source says close the issue. */
export function taskPrs(pullRequests: ProjectPr[], task: Task | undefined, state: State): ProjectPr[] {
  if (task === undefined) return pullRequests;
  return prsOf(state, task.item.itemId).map((pr) => ({ number: Number(prNumber(pr.url)), url: pr.url, state: pr.state }));
}

/** The PR cell (handoff 01, 02): one PR as its number in review blue and its checks' mark, a draft as #n draft in muted (#757); several as
 * how many merged; none as —. */
export function PrCell({ prs }: { prs: ProjectPr[] }) {
  const [pr] = prs;
  if (pr === undefined) return <span className="text-muted-foreground">—</span>;
  if (prs.length > 1) {
    return <span className="truncate text-muted-foreground text-xs">⇅ {t('prs.mergedShort', { x: prs.filter((p) => p.state === 'merged').length, y: prs.length })}</span>;
  }
  if (pr.draft) return <span className="truncate text-muted-foreground text-xs">{t('repos.prDraft', { n: pr.number })}</span>;
  const check = pr.checks === undefined ? undefined : CHECK[pr.checks];
  return (
    <span className="flex items-center gap-1 text-xs">
      <span className="text-review">#{pr.number}</span>
      {check && <span className={check.tone}>{check.mark}</span>}
    </span>
  );
}

/** A row's place in its list's tree (#584, #585): how deep it nests and, on a parent with a child in the same list, its fold and, in the
 * source table, its count (the repository list has none, #585 decision 3). */
export interface RowTree { depth: number; parent?: { count?: SubIssueCount; isExpanded: boolean; onToggle(): void } }

export const TREE_INDENT = 20; // px per level (handoff §5 Hierarquia), the repository list's too (#585 decision 6)

// Before the number (decision 11): a parent's 16px chevron, which folds without opening the row; a child's ↳. A child that is a parent
// keeps the chevron: it still folds
export function TreeMark({ tree }: { tree: RowTree }) {
  const { parent } = tree;
  if (parent === undefined) return tree.depth > 0 ? <CornerDownRightIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" /> : null;
  const Chevron = parent.isExpanded ? ChevronDownIcon : ChevronRightIcon;
  const onClick = (e: MouseEvent<HTMLButtonElement>): void => {
    e.stopPropagation();
    parent.onToggle();
  };
  return (
    <button
      type="button" aria-expanded={parent.isExpanded} aria-label={t(parent.isExpanded ? 'project.tree.collapse' : 'project.tree.expand')} onClick={onClick}
      className="flex size-4 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground hover:text-foreground"
    >
      <Chevron aria-hidden="true" className="size-3.5" />
    </button>
  );
}

// After the title (decision 12): ⑂ {n} sub-issues · {done}/{n}, 12px muted
function SubIssueBadge({ count }: { count: SubIssueCount }) {
  return (
    <span className="flex shrink-0 items-center gap-1 text-muted-foreground text-xs">
      <GitForkIcon aria-hidden="true" className="size-3" />
      {t('project.tree.subIssues', { n: count.n, done: count.done })}
    </span>
  );
}

const ALL_DIGITS = /^\d+$/;
/** A GitHub issue number (#827): shown as #12 and sorted as a number; a Jira or hive key (PROJ-12, HIVE-3) is shown and sorted as itself. */
export const isIssueNumber = (id: string): boolean => ALL_DIGITS.test(id);

// The issue cell (handoff 01): the workspace square (the task's, else the issue's hint when the Comb has it), the tree mark, the number, the title
// and, on a task, its state, or its open PR, in its colour; indented by its depth and, on a parent, followed by its sub-issue badge (#584)
function IssueCell({ item, task, state, tree }: { item: ProjectItem; task?: Task; state: State; tree: RowTree }) {
  const hint = item.workspaceHint !== undefined && state.workspaces.includes(item.workspaceHint) ? item.workspaceHint : undefined;
  const workspace = task ? resolveWorkspace(task, state.workspaces, state.sourceWorkspaces, state.tasks) : hint;
  const hasWord = task !== undefined && (taskState(task, state) !== 'empty' || isPrOpen(task, state));
  const word = hasWord ? stateWord(task, state) : undefined;
  return (
    <span className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: tree.depth * TREE_INDENT }}>
      <WorkspaceSquare name={workspace} />
      <TreeMark tree={tree} />
      <span className="shrink-0 font-medium">{isIssueNumber(item.id) ? `#${item.id}` : item.id}</span>
      <span className="min-w-0 truncate">{item.title}</span>
      {tree.parent?.count && <SubIssueBadge count={tree.parent.count} />}
      {word !== undefined && <span className={`shrink-0 text-xs ${word.className}`} title={word.title}>{word.text}</span>}
    </span>
  );
}

// resp. (handoff 01): the first assignee's initials on a 20px avatar, every login in its title; nobody, a dashed one
export function AssigneeCell({ logins }: { logins: string[] }) {
  const [first] = logins;
  if (first === undefined) return <span aria-hidden="true" className="block size-5 rounded-full border border-dashed" />;
  return <span title={logins.join(', ')} className="flex size-5 items-center justify-center rounded-full border font-semibold text-[10px]">{first.slice(0, 2).toUpperCase()}</span>;
}

const pad = (n: number): string => String(n).padStart(2, '0');

// An ISO day as dd/mm; a timestamp (an issue's own dates) by its local day; anything else as it came
function dayMonth(iso: string): string {
  const at = iso.includes('T') ? new Date(iso) : undefined;
  if (at !== undefined && !Number.isNaN(at.getTime())) return `${pad(at.getDate())}/${pad(at.getMonth() + 1)}`;
  const [, month, day] = iso.split('-');
  return day === undefined ? iso : `${day.slice(0, 2)}/${month}`;
}

// A project field's value by its kind (#756): single-select and issue type as a chip, number right-aligned, date dd/mm, the rest as text
// with an ellipsis. A kind the Hive does not know with no value reads —; any other empty cell stays blank, as before addendum 2
function FieldDisplay({ field, value }: { field: ProjectField; value?: string | number }) {
  if (value === undefined) return field.type === 'other' ? <span className="text-muted-foreground">—</span> : null;
  if (field.type === 'singleSelect' || field.type === 'issueType') return <span className={CHIP}>{value}</span>;
  if (field.type === 'number') return <span className="w-full text-right tabular-nums">{value}</span>;
  if (field.type === 'date') return <span className="tabular-nums">{dayMonth(String(value))}</span>;
  return <span className="truncate" title={String(value)}>{value}</span>;
}

// The task column (#583 decision 8, handoff §5): the row's task as {flow} · {stage} ›, the flow the one whose stages hold its stage (flowOf),
// or sem fluxo › outside the flow, cut with … and whole in its title. A click goes to the task
function TaskCell({ task, flows, onGoTo }: { task: Task; flows: readonly Flow[]; onGoTo(taskId: string): void }) {
  const { stage } = task;
  const flow = flowOf(flows, stage)?.name;
  const label = flow === undefined || stage === undefined ? t('project.task.outside') : t('project.task.inFlow', { flow, stage });
  return (
    <Button type="button" size="xs" variant="outline" title={label} className="max-w-full" onClick={() => onGoTo(task.item.itemId)}>
      <span className="min-w-0 truncate">{label}</span>
    </Button>
  );
}

export interface ProjectRowProps {
  item: ProjectItem; task?: Task; visible: ProjectColumn[]; columns: string; state: State; onGoTo(taskId: string): void;
  source: string; statuses: ProjectView['statuses']; onRow(row: ProjectItem): void; // #756, #686: a cell's write answers its re-read row, which replaces this one
  onOpenIssue(item: ProjectItem, task?: Task): void; // #757: the issue's page
  tree: RowTree; // #584: its place in its list's tree
}

// A visible column's cell (#756): its class and what it shows; a field's, the labels' and the assignees' through their editor (#686, #60), the blocked-by refs through theirs (#61)
function cellOf(column: ProjectColumn, { item, task, state, source, statuses, onRow }: ProjectRowProps): { className?: string; cell: ReactNode } {
  const { field } = column;
  const written = (answer: FieldAnswer): void => onRow(answer.row);
  if (field !== undefined) {
    const shown = <FieldDisplay field={field} value={Object.hasOwn(item.fields, field.name) ? item.fields[field.name] : undefined} />;
    // #583 decision 5: the hive's Workspace is read-only text: changing a task's workspace has its own rules (canSetWorkspace)
    if (source === HIVE_SOURCE) return { className: 'flex min-w-0', cell: shown };
    return { className: 'flex min-w-0', cell: <FieldEditor itemId={item.itemId} field={itemField(field, item)} display={shown} onWritten={written} /> };
  }
  if (Object.hasOwn(DATES, column.key)) {
    const at = item[DATES[column.key as DateKey]];
    return { className: 'min-w-0', cell: at === undefined ? null : <span className="tabular-nums">{dayMonth(at)}</span> };
  }
  switch (column.key) {
    case 'status':
      // #583 decision 4: a hive row's status is its task's stage, moved through the task routes
      if (source === HIVE_SOURCE && task !== undefined) return { className: 'min-w-0', cell: <HiveStageMenu task={task} flows={state.flows} /> };
      return { className: 'min-w-0', cell: <ProjectStatusSelect source={source} itemId={item.itemId} status={item.status} statuses={statuses} onRow={onRow} /> };
    case 'labels': {
      const labels: ItemField = { name: LABELS, type: 'labels', value: item.labels };
      const chips = item.labels.map((label) => <span key={label} className={CHIP}>{label}</span>);
      return { className: 'flex min-w-0', cell: <FieldEditor itemId={item.itemId} field={labels} display={chips} onWritten={written} /> };
    }
    case 'assignee': {
      const assignees: ItemField = { name: ASSIGNEES, type: 'assignees', value: item.assignees };
      return { cell: <FieldEditor itemId={item.itemId} field={assignees} display={<AssigneeCell logins={item.assignees} />} onWritten={written} /> };
    }
    case 'blockedBy':
      return { className: 'flex min-w-0', cell: <BlockedByCell source={source} item={item} onRow={onRow} /> };
    default: return { className: 'min-w-0', cell: <PrCell prs={taskPrs(item.pullRequests, task, state)} /> };
  }
}

/** One issue of the native view (#756, handoff 01), or one task of the hive's (#583). A source row opens its issue's page (#757); a hive row,
 * which has no source issue, goes to its task (decision 16), as the task column does; ⇧↵ on the focused row opens its link on GitHub. */
export function ProjectRow(props: ProjectRowProps) {
  const { item, task, visible, columns, state, onGoTo, source, onOpenIssue, tree } = props;
  // a click on a cell's own control or input (#686), or inside a menu or popover it portaled out (still bubbling through React), is not the row's
  const onClick = (e: MouseEvent<HTMLTableRowElement>): void => {
    const target = e.target as Element;
    if (!e.currentTarget.contains(target) || target.closest('button, a, input')) return;
    if (source === HIVE_SOURCE && task) onGoTo(task.item.itemId);
    else onOpenIssue(item, task);
  };
  // a hive task made from nothing has no link: ⇧↵ would open a blank window
  const onKeyDown = (e: KeyboardEvent<HTMLTableRowElement>): void => {
    if (e.key !== 'Enter' || !e.shiftKey || e.target !== e.currentTarget || item.url === '') return;
    e.preventDefault();
    window.open(item.url, '_blank', 'noreferrer');
  };
  return (
    <tr
      tabIndex={0}
      onClick={onClick} onKeyDown={onKeyDown} style={{ gridTemplateColumns: columns }}
      className="grid h-10 cursor-pointer items-center gap-3 border-b px-3 text-[13px] outline-none hover:bg-muted focus:bg-muted"
    >
      <td className="min-w-0"><IssueCell item={item} task={task} state={state} tree={tree} /></td>
      {visible.map((column) => {
        const { className, cell } = cellOf(column, props);
        return <td key={column.key} className={className}>{cell}</td>;
      })}
      {/* #583 decisions 8–10: the task column: the row's task, else + tarefa on every row with no task, in or out of the filter */}
      <td className="flex min-w-0 justify-end">
        {task ? <TaskCell task={task} flows={state.flows} onGoTo={onGoTo} /> : <CreateTaskButton item={item} state={state} />}
      </td>
    </tr>
  );
}
