// The source's tasks the user deleted and kept out (#1392): the list a poll leaves out, and their place in the source's tree. Pure; the
// reducer, the let-back-in route and Settings read it.
import { onSource } from './tasks.js';
import type { Item, KeptOutTask, SourceItem, SourceTree, State, Task, TreeMember } from './types.js';

const NO_TREE: SourceTree = { members: [], children: {} };

export const keptOutOf = (state: Pick<State, 'keptOut'>, source: string | undefined): readonly KeptOutTask[] => onSource(state.keptOut, source) ?? [];

/** The lists of the sources the Comb still has, for a spread: no key when the state has none, so an older state keeps its shape. */
export const keptOutFor = (state: Pick<State, 'keptOut'>, names: readonly string[]): Pick<State, 'keptOut'> =>
  (state.keptOut === undefined ? {} : { keptOut: Object.fromEntries(Object.entries(state.keptOut).filter(([name]) => names.includes(name))) });

const memberOf = (item: Item, column: string, closed: boolean): TreeMember => ({
  itemId: item.itemId, id: item.id, title: item.title, url: item.url, closed, reason: 'keptOut',
  ...(column === '' ? {} : { status: column }), ...(item.epic === undefined ? {} : { epic: true as const }),
});

// The members `drop` picks go with the children they held; the same object when it picks none
function withoutMembers(tree: SourceTree, drop: (member: TreeMember) => boolean): SourceTree {
  const gone = new Set(tree.members.filter(drop).map((m) => m.itemId));
  if (gone.size === 0) return tree;
  return { members: tree.members.filter((m) => !gone.has(m.itemId)), children: Object.fromEntries(Object.entries(tree.children).filter(([id]) => !gone.has(id))) };
}

// One member per entry, in place of any the tree had for the same item; its children too, so the branch below it is not cut
function replaceMembers(base: SourceTree, entries: readonly SourceItem[], closed: ReadonlySet<string>): SourceTree {
  const ids = new Set(entries.map((e) => e.item.itemId));
  const rest = withoutMembers(base, (m) => ids.has(m.itemId));
  const below = entries.flatMap(({ item }): [string, string[]][] => (item.children === undefined || item.children.length === 0 ? [] : [[item.itemId, item.children]]));
  return {
    members: [...rest.members, ...entries.map(({ item, column }) => memberOf(item, column, closed.has(item.itemId)))],
    children: { ...rest.children, ...Object.fromEntries(below) },
  };
}

/** A poll's items without the kept-out ones, and the tree to store: the poll's own, else the stored one, with a member per kept-out item the
 * source still lists. A source that keeps none out gets its poll back as it came. */
export function splitPoll(state: Pick<State, 'keptOut' | 'trees'>, source: string, listed: SourceItem[], tree?: SourceTree): { entering: SourceItem[]; tree?: SourceTree } {
  const ids = new Set(keptOutOf(state, source).map((k) => k.itemId));
  if (ids.size === 0) return { entering: listed, ...(tree === undefined ? {} : { tree }) };
  const isOut = (entry: SourceItem): boolean => ids.has(entry.item.itemId);
  const base = withoutMembers(tree ?? onSource(state.trees, source) ?? NO_TREE, (m) => m.reason === 'keptOut'); // an item no longer listed leaves no stale member
  const closed = new Set(listed.flatMap((entry) => entry.item.closedChildren ?? []));
  return { entering: listed.filter((entry) => !isOut(entry)), tree: replaceMembers(base, listed.filter(isOut), closed) };
}

/** The user lets a kept-out task back in: its entry and its member go, and the source's next poll adds it as new. */
export function letBackIn(state: State, source: string, itemId: string): State {
  const list = keptOutOf(state, source);
  const left = list.filter((k) => k.itemId !== itemId);
  if (left.length === list.length) return state;
  const others = Object.entries(state.keptOut ?? {}).filter(([name]) => name !== source);
  const tree = onSource(state.trees, source);
  return {
    ...state, keptOut: Object.fromEntries(left.length === 0 ? others : [...others, [source, left]]),
    ...(tree === undefined ? {} : { trees: { ...state.trees, [source]: withoutMembers(tree, (m) => m.reason === 'keptOut' && m.itemId === itemId) } }),
  };
}

/** A task a poll could bring back: one of a source that still has it. */
export const canKeepOut = (task: Task): boolean => task.item.source !== undefined && !task.created && task.outOfListing !== 'gone';

/** `state` with a deleted task kept out: at the head of its source's list, once, and in its tree at once, before any poll. `tasks` are the ones
 * before the delete: a parent there may say its issue is closed. A task canKeepOut refuses changes nothing. */
export function withKeptOut(state: State, task: Task, tasks: readonly Task[]): State {
  const { source, itemId, id } = task.item;
  if (source === undefined || !canKeepOut(task)) return state;
  const closed = new Set(tasks.flatMap((t) => t.item.closedChildren ?? []));
  const list = [{ itemId, id }, ...keptOutOf(state, source).filter((k) => k.itemId !== itemId)];
  return {
    ...state, keptOut: { ...state.keptOut, [source]: list },
    trees: { ...state.trees, [source]: replaceMembers(onSource(state.trees, source) ?? NO_TREE, [{ item: task.item, column: task.boardColumn }], closed) },
  };
}
