// A task's tree as the details and the parent's card show it (#1213): the tasks and the members past them (state.trees) in one walk, so the
// rows, the bar and the count always agree. Pure. The flow's grouping (tree-groups.ts) and the reducer (task-tree.ts) read tasks alone.
import { lastStageOf } from '../../flows.js';
import { onSource } from '../../tasks.js';
import type { State, Task, TreeMember } from '../../types.js';
import type { TaskState } from './status.js';
import { type TaskStateInput, taskState } from './task-state.js';

/** A node of a tree: a task, or a member when no task has its itemId. */
export type TreeNode = { task: Task; member?: undefined } | { member: TreeMember; task?: undefined };
/** A row of the details' outline (#36). */
export type TreeRow = TreeNode & { id: string; depth: number; hasChildren: boolean; isCollapsed: boolean };
/** One segment of a tree's bar (#36): a node and its colour. */
export interface TreeSegment { id: string; tone: TaskState | 'done' }
/** A whole tree: its outline less what is collapsed, its bar, its tasks, its size whatever is collapsed, and its flow's last stage. */
export interface TreeView { rows: TreeRow[]; segments: TreeSegment[]; tasks: Task[]; size: number; lastStage: string }

/** How many of a bar's segments are done, out of how many (#28). */
export interface TreeCount { done: number; total: number }

type TreeState = Pick<State, 'tasks' | 'trees' | 'flows'> & TaskStateInput;
interface TreeIndex { nodeOf(id: string): TreeNode | undefined; childrenOf(id: string): string[]; parentOf(id: string): string | undefined }

// The tree of the task's source: GitHub's and Jira's links never leave it. A task wins over a member a late answer still holds
function indexOf(state: TreeState, source: string | undefined): TreeIndex {
  const tree = onSource(state.trees, source);
  const tasks = new Map(state.tasks.map((task) => [task.item.itemId, task]));
  const members = new Map((tree?.members ?? []).map((member) => [member.itemId, member]));
  const below = new Map(Object.entries(tree?.children ?? {}));
  const above = new Map([...below].flatMap(([id, under]) => under.map((child): [string, string] => [child, id])));
  const nodeOf = (id: string): TreeNode | undefined => {
    const task = tasks.get(id);
    if (task !== undefined) return { task };
    const member = members.get(id);
    return member && { member };
  };
  return {
    nodeOf,
    childrenOf: (id) => [...new Set([...(below.get(id) ?? []), ...(tasks.get(id)?.item.children ?? [])])],
    parentOf: (id) => [tasks.get(id)?.item.parent, above.get(id)].find((parent) => parent !== undefined && nodeOf(parent) !== undefined),
  };
}

// Done by the node's own rule: a task in the last stage, a member whose issue is closed, or, for a child that is neither (a task that left the
// Hive), what its parent's closed list says. A task not done shows its state; anything else not done reads as empty
function toneOf(state: TreeState, node: TreeNode | undefined, id: string, parent: Task | undefined, lastStage: string): TreeSegment['tone'] {
  if (node?.task !== undefined) return node.task.stage === lastStage ? 'done' : taskState(node.task, state);
  const isClosed = node === undefined ? (parent?.item.closedChildren ?? []).includes(id) : node.member.closed;
  return isClosed ? 'done' : 'empty';
}

const isEpic = (node: TreeNode | undefined): boolean => (node?.task?.item.epic ?? node?.member?.epic) !== undefined;

// A repeat ends the climb: the sources forbid cycles, but the wire is not trusted (#28)
function rootId(index: TreeIndex, id: string): string {
  const seen = new Set([id]);
  let root = id;
  for (let up = index.parentOf(id); up !== undefined && !seen.has(up); up = index.parentOf(up)) {
    seen.add(up);
    root = up;
  }
  return root;
}

/** The whole tree of `task`, from its topmost ancestor, depth first in sub-issue order, each node once. A segment stands for what the Hive
 * runs, so an epic, which `epics: show` never runs, has a row and no segment. A child that is neither a task nor a member has a segment and
 * no row: there is nothing to open. `collapsed` takes rows out, never a segment. */
export function treeView(state: TreeState, task: Task, collapsed: readonly string[]): TreeView {
  const index = indexOf(state, task.item.source);
  const root = rootId(index, task.item.itemId);
  // #723: the root's own flow, as the reducer reads it; a root in no flow, or no task, takes the open task's, else the first
  const stages = [index.nodeOf(root)?.task?.stage, task.stage].map((stage) => lastStageOf(state.flows, stage)?.name);
  const lastStage = stages.find((name) => name !== undefined) ?? state.flows[0]?.stages.at(-1)?.name ?? '';
  const seen = new Set<string>();
  const view: TreeView = { rows: [], segments: [], tasks: [], size: 0, lastStage };
  const walk = (id: string, parent: Task | undefined, depth: number, isHidden: boolean): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const node = index.nodeOf(id);
    if (!isEpic(node)) view.segments.push({ id, tone: toneOf(state, node, id, parent, lastStage) });
    if (node === undefined) return;
    const under = index.childrenOf(id).filter((child) => !seen.has(child));
    const hasChildren = under.some((child) => index.nodeOf(child) !== undefined);
    const isCollapsed = hasChildren && collapsed.includes(id);
    view.size += 1;
    if (node.task !== undefined) view.tasks.push(node.task);
    if (!isHidden) view.rows.push({ ...node, id, depth, hasChildren, isCollapsed });
    for (const child of under) walk(child, node.task, depth + 1, isHidden || isCollapsed);
  };
  walk(root, undefined, 0, false);
  return view;
}

/** A parent's card (#34): one segment per direct child, a nested epic too, whatever the mode: the card counts children, not what runs. Done is
 * read against the parent's own flow (#723). Empty for a leaf. */
export function childSegments(state: TreeState, task: Task): TreeSegment[] {
  const index = indexOf(state, task.item.source);
  const lastStage = lastStageOf(state.flows, task.stage)?.name ?? '';
  return index.childrenOf(task.item.itemId).map((id) => ({ id, tone: toneOf(state, index.nodeOf(id), id, task, lastStage) }));
}

/** The count a bar stands for, read off its segments. */
export const countOf = (segments: readonly TreeSegment[]): TreeCount => ({ done: segments.filter((s) => s.tone === 'done').length, total: segments.length });
