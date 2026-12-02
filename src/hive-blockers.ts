import type { BlockerChange, BlockerRef, HiveEvent, Item, ItemBlockers, State, Task } from './types.js';

/** Why a hive relation cannot be written (#56): the route answers each with its code, the reducer leaves the state as it is. */
export type BlockerProblem = 'unknownItem' | 'unknownRef' | 'crossSource' | 'self' | 'cycle';

type Kind = BlockerChange['kind'];
const NONE: ItemBlockers = { blockedBy: [], blocking: [] };
const MIRROR: Record<Kind, Kind> = { blockedBy: 'blocking', blocking: 'blockedBy' }; // A blocked by B is B blocking A

const isHive = (task: Task): boolean => task.item.source === undefined;
const hasRef = (task: Task, kind: Kind, id: string): boolean => (task.item.blockers ?? NONE)[kind].some((r) => r.id === id);
// A hive task as the other end of a relation: open while it is in the state and not closed (#1086)
const refTo = (task: Task): BlockerRef => ({ id: task.item.id, title: task.item.title, state: task.item.closed === true ? 'closed' : 'open' });

// The item by its itemId; the ref by display id, a hive task first, so a source's task shown under the same id never shadows it
function pairOf(tasks: readonly Task[], itemId: string, ref: string): { task?: Task; other?: Task } {
  return { task: tasks.find((t) => t.item.itemId === itemId), other: tasks.find((t) => isHive(t) && t.item.id === ref) ?? tasks.find((t) => t.item.id === ref) };
}

/** What stops a hive relation (#56), undefined when it can be written. A cycle is only the reverse of an existing relation: two tasks that
 * each wait for the other would never start, and GitHub refuses the same. */
export function blockerProblem(tasks: readonly Task[], itemId: string, change: BlockerChange): BlockerProblem | undefined {
  const { task, other } = pairOf(tasks, itemId, change.ref);
  if (task === undefined || !isHive(task)) return 'unknownItem';
  // A closed ref to a task that left the Hive is still removable, from this end only, as GitHub removes a closed blocker
  if (other === undefined) return change.action === 'remove' && hasRef(task, change.kind, change.ref) ? undefined : 'unknownRef';
  if (!isHive(other)) return 'crossSource';
  if (other === task) return 'self';
  return change.action === 'add' && hasRef(task, MIRROR[change.kind], other.item.id) ? 'cycle' : undefined;
}

// The task with these relations. Its start gate is the ids of its open blocked-by refs, absent when none, as the GitHub adapter leaves it
function withRelations(task: Task, blockers: ItemBlockers): Task {
  const { blockedBy: _gate, ...item } = task.item;
  const open = blockers.blockedBy.filter((r) => r.state === 'open').map((r) => r.id);
  return { ...task, item: { ...item, blockers, ...(open.length > 0 ? { blockedBy: open } : {}) } };
}

// One end of the relation: `ref` added to or removed from the task's `kind` list
function edited(task: Task, kind: Kind, ref: BlockerRef, action: BlockerChange['action']): Task {
  const current = task.item.blockers ?? NONE;
  const kept = current[kind].filter((r) => r.id !== ref.id);
  const next = action === 'add' ? [...kept, ref] : kept;
  return withRelations(task, kind === 'blockedBy' ? { ...current, blockedBy: next } : { ...current, blocking: next });
}

/** blockerSet (#56): the relation written on both hive tasks, A blocked by B as B blocking A. A problem, or a relation already as asked,
 * returns the state itself: the route checked first, so here it is a race or a double click. */
export function blockerSet(state: State, { itemId, change }: Extract<HiveEvent, { type: 'blockerSet' }>): State {
  const { task, other } = pairOf(state.tasks, itemId, change.ref);
  if (task === undefined || blockerProblem(state.tasks, itemId, change) !== undefined) return state;
  if (other === undefined) { // the closed ref of a task that left: only this end remains to edit
    const kept = edited(task, change.kind, { id: change.ref, title: '', state: 'closed' }, 'remove');
    return { ...state, tasks: state.tasks.map((t) => (t === task ? kept : t)) };
  }
  if (hasRef(task, change.kind, other.item.id) === (change.action === 'add')) return state;
  const swapped = new Map([
    [task, edited(task, change.kind, refTo(other), change.action)],
    [other, edited(other, MIRROR[change.kind], refTo(task), change.action)],
  ]);
  return { ...state, tasks: state.tasks.map((t) => swapped.get(t) ?? t) };
}

/** #56: a hive task that left the state stays on the other end of each of its relations as a closed ref, its title kept, as GitHub shows a
 * closed blocker; the start gates it held drop it. A source's task is never a hive ref: the tasks come back as they are. */
export function closeRefsTo(tasks: Task[], dropped: Task): Task[] {
  if (!isHive(dropped)) return tasks;
  const id = dropped.item.id;
  const closed = (list: BlockerRef[]): BlockerRef[] => list.map((r): BlockerRef => (r.id === id ? { ...r, state: 'closed' } : r));
  return tasks.map((t) => {
    const b = t.item.blockers;
    if (!isHive(t) || b === undefined || ![...b.blockedBy, ...b.blocking].some((r) => r.id === id)) return t;
    return withRelations(t, { blockedBy: closed(b.blockedBy), blocking: closed(b.blocking) });
  });
}

/** #1086 decision 5: a ref between hive tasks reads the other task's closed mark, closed while that task is closed or gone from the state, as
 * GitHub shows a closed issue's blocker; the gates the refs feed are recomputed. Only an open ref can change, since nothing reopens a task.
 * Nothing to settle: `tasks` itself, which reduce's identity check relies on. */
export function settleRefs(tasks: Task[]): Task[] {
  const open = new Set(tasks.filter((t) => isHive(t) && t.item.closed !== true).map((t) => t.item.id));
  const stale = (r: BlockerRef): boolean => r.state === 'open' && !open.has(r.id);
  const settle = (list: BlockerRef[]): BlockerRef[] => list.map((r): BlockerRef => (stale(r) ? { ...r, state: 'closed' } : r));
  const settled = tasks.map((t) => {
    const b = t.item.blockers;
    if (!isHive(t) || b === undefined || ![...b.blockedBy, ...b.blocking].some(stale)) return t;
    return withRelations(t, { blockedBy: settle(b.blockedBy), blocking: settle(b.blocking) });
  });
  return settled.some((t, i) => t !== tasks[i]) ? settled : tasks;
}

/** #782: a new hive task's item with its parent, when that parent is a task in the state, and the tasks with a hive parent listing it last
 * among its children, once: the order progress, descendants and the tree card read. A source's parent is linked from the child only: its
 * poll replaces the item whole (namespaced), so a hive child written there would be erased. No such task: the item and tasks as they came. */
export function linkParent(tasks: Task[], item: Item, parent: string | undefined): { tasks: Task[]; item: Item } {
  const found = parent === undefined ? undefined : tasks.find((t) => t.item.itemId === parent);
  if (found === undefined) return { tasks, item };
  const linked: Item = { ...item, parent: found.item.itemId };
  const children = found.item.children ?? [];
  if (!isHive(found) || children.includes(item.itemId)) return { tasks, item: linked };
  const listed: Task = { ...found, item: { ...found.item, children: [...children, item.itemId] } };
  return { tasks: tasks.map((t) => (t === found ? listed : t)), item: linked };
}

/** #782: a hive task that left the state, by any path (dropTask, a transition's END, the epic pass's own), closed on its hive parent still in
 * the state, once, as GitHub closes a sub-issue: what isDone and allDone count a child with no task by. A source's parent is its source's to
 * write. Nothing to mark: `after` itself, which reduce's identity check relies on. */
export function closeLeftChildren(before: readonly Task[], after: Task[]): Task[] {
  if (before === after) return after;
  const kept = new Set(after.map((t) => t.item.itemId));
  const left = before.filter((t) => isHive(t) && t.item.parent !== undefined && !kept.has(t.item.itemId));
  if (left.length === 0) return after;
  const marked = after.map((t) => {
    const closed = t.item.closedChildren ?? [];
    const added = isHive(t) ? left.filter((c) => c.item.parent === t.item.itemId && !closed.includes(c.item.itemId)) : [];
    return added.length === 0 ? t : { ...t, item: { ...t.item, closedChildren: [...closed, ...added.map((c) => c.item.itemId)] } };
  });
  return marked.some((t, i) => t !== after[i]) ? marked : after;
}

const CANDIDATES_MAX = 8; // the add row's list (#57), as the GitHub search's first: 8

/** The blockers add row's suggestions on a hive task (#57): the other hive tasks whose id or title holds the text, case-blind, at most 8,
 * each an open ref as a relation would store it. */
export function hiveCandidates(tasks: readonly Task[], itemId: string, text: string): BlockerRef[] {
  const needle = text.toLowerCase();
  const matches = (t: Task): boolean => t.item.id.toLowerCase().includes(needle) || t.item.title.toLowerCase().includes(needle);
  return tasks.filter((t) => isHive(t) && t.item.itemId !== itemId && matches(t)).slice(0, CANDIDATES_MAX).map(refTo);
}
