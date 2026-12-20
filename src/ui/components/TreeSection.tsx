import { useContext, useEffect, useState } from 'react';
import { taskLabel } from '../../tasks';
import type { State, Task, TreeMember } from '../../types';
import { DetailSection } from '@/components/DetailSection';
import { SEGMENT } from '@/components/TreeProgress';
import { TreeHoverContext } from '@/components/tree-hover';
import { statusText, t } from '@/i18n';
import { readFlowView, toggleOutline } from '@/lib/flow-view';
import { stateWord } from '@/lib/state-word';
import { isExhausted, taskState } from '@/lib/task-state';
import { countOf, type TreeRow, type TreeSegment, type TreeView, treeView } from '@/lib/tree-view';

const ROW_BASE_PX = 8; // the handoff's indent: 8 + depth × 16
const ROW_STEP_PX = 16;

// The summary (handoff §4, #958): the bar's segments, done over all, so the count and the bar are one number (#1213); the tasks waiting for the
// user and those out of tries, apart, each only when some are, over every task of the tree, an epic included; the bar on its own row
function TreeSummary({ view, state }: { view: TreeView; state: State }) {
  const { done, total } = countOf(view.segments);
  const waiting = view.tasks.filter((task) => taskState(task, state) === 'waiting').length;
  const exhausted = view.tasks.filter((task) => isExhausted(task, state)).length;
  return (
    <>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{t('detail.tree.count', { n: total, done })}</span>
      <span className="flex shrink-0 items-center gap-1.5">
        {waiting > 0 && <span className="text-waiting" title={statusText('waiting')}>{`● ${waiting}`}</span>}
        {exhausted > 0 && <span className="text-destructive" title={t('tries.exhausted.title')}>{`● ${exhausted}`}</span>}
      </span>
      <TreeBar segments={view.segments} />
    </>
  );
}

// The bar: one segment per node the Hive runs, in the tree card's colours (#34)
function TreeBar({ segments }: { segments: TreeSegment[] }) {
  return (
    <div data-tree-bar className="mt-1 flex h-1 basis-full gap-0.5">
      {segments.map(({ id, tone }) => <span key={id} className={`h-1 flex-1 rounded-[2px] ${SEGMENT[tone]}`} />)}
    </div>
  );
}

const BADGE = 'shrink-0 rounded border border-border px-1.5 text-muted-foreground leading-[18px]'; // a row's stage, or a member's Status
const memberLabel = (member: TreeMember): string => `#${member.id} ${member.title}`;

// A task's two lines: its stage and its state. The click opens its details, and the pointer on it lights its card in the flow
function TaskLines({ task, state, isOpen, onOpenTask }: { task: Task; state: State; isOpen: boolean; onOpenTask(itemId: string): void }) {
  const { setHoveredId } = useContext(TreeHoverContext);
  const id = task.item.itemId;
  const word = stateWord(task, state);
  return (
    <button
      type="button" aria-current={isOpen ? 'true' : undefined} className="flex min-w-0 flex-1 flex-col gap-0.5 text-left"
      onClick={() => onOpenTask(id)} onMouseEnter={() => setHoveredId(id)} onMouseLeave={() => setHoveredId(undefined)}
    >
      <span className="truncate text-[13px] leading-4">{taskLabel(task)}</span>
      <span className="flex min-w-0 items-center gap-2 text-xs">
        <span className={BADGE}>{task.stage}</span>
        <span className={`min-w-0 truncate ${word.className}`} title={word.title}>{word.text}</span>
      </span>
    </button>
  );
}

// A member's two lines (#1213): done reads as a finished task does, in the last stage with no mark; else its Status and why it is no task, the
// card's own words. It has no details and no card, so it is a link to its issue, which the window hands to the browser
function MemberLines({ member, lastStage }: { member: TreeMember; lastStage: string }) {
  const badge = member.closed ? lastStage : (member.status ?? '');
  return (
    <a href={member.url} target="_blank" rel="noreferrer" className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
      <span className="truncate text-[13px] leading-4">{memberLabel(member)}</span>
      <span className="flex min-w-0 items-center gap-2 text-xs">
        {badge !== '' && <span className={BADGE}>{badge}</span>}
        {!member.closed && <span className="min-w-0 truncate text-muted-foreground">{`◌ ${t(`tasks.listing.${member.reason}`)}`}</span>}
      </span>
    </a>
  );
}

interface OutlineItemProps { row: TreeRow; state: State; lastStage: string; isOpen: boolean; onOpenTask(itemId: string): void; onToggle(itemId: string): void }

// One row of the outline: ⌄ / › on a parent, an empty slot of its width otherwise so the labels line up, then the task's or the member's lines.
// The slot's 14px and the 4px gap put line 2 at the handoff's 18px; the 2px around each row is the only space between rows, which keeps a row
// at the handoff's ~40px (#116)
function OutlineItem({ row, state, lastStage, isOpen, onOpenTask, onToggle }: OutlineItemProps) {
  const { id, depth, hasChildren, isCollapsed } = row;
  const label = row.task === undefined ? memberLabel(row.member) : taskLabel(row.task);
  return (
    <li className={`flex items-start gap-1 rounded-md py-0.5 pr-1.5 ${isOpen ? 'bg-muted text-foreground' : 'text-foreground/85'}`} style={{ paddingLeft: ROW_BASE_PX + depth * ROW_STEP_PX }}>
      {hasChildren
        ? (
          <button
            type="button" aria-expanded={!isCollapsed} aria-label={`${t(isCollapsed ? 'flow.tree.expand' : 'flow.tree.collapse')} ${label}`}
            className="w-3.5 shrink-0 text-[10px] text-muted-foreground leading-4" onClick={() => onToggle(id)}
          >
            {isCollapsed ? '›' : '⌄'}
          </button>
        )
        : <span aria-hidden="true" className="w-3.5 shrink-0" />}
      {row.task === undefined ? <MemberLines member={row.member} lastStage={lastStage} /> : <TaskLines task={row.task} state={state} isOpen={isOpen} onOpenTask={onOpenTask} />}
    </li>
  );
}

interface TreeSectionProps { task: Task; state: State; onOpenTask(itemId: string): void }

/** The details' tree section (#36, handoff §4): on a task with a parent or a child, a task or a member (#1213), its whole tree from the root over
 * the whole task list (the flow's source and filters aside), as a section open by default (#958): its summary holds the count, the marks and
 * the bar, its note the click hint; the outline's rows open their task and light its card in the flow. Nothing on a task in no tree. */
export function TreeSection({ task, state, onOpenTask }: TreeSectionProps) {
  // Seeded from flowView and replaced by what toggleOutline wrote: one collapse per parent, shared by every task's details of that tree
  const [collapsed, setCollapsed] = useState(() => readFlowView().outline);
  const { setHoveredId } = useContext(TreeHoverContext);
  // A row that unmounts under the pointer fires no mouseleave: clear the mark, or its card would stay lit
  useEffect(() => () => setHoveredId(undefined), [setHoveredId]);
  const view = treeView(state, task, collapsed);
  if (view.size < 2) return null; // the task alone
  const onToggle = (itemId: string): void => setCollapsed(toggleOutline(itemId));
  return (
    <DetailSection name={t('detail.tree')} note={t('detail.tree.hint')} summary={<TreeSummary view={view} state={state} />} defaultOpen>
      <ul className="-mx-1.5 mt-0.5 flex flex-col">
        {view.rows.map((row) => (
          <OutlineItem key={row.id} row={row} state={state} lastStage={view.lastStage} isOpen={row.id === task.item.itemId} onOpenTask={onOpenTask} onToggle={onToggle} />
        ))}
      </ul>
    </DetailSection>
  );
}
