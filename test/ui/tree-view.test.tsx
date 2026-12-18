import { expect, test } from 'vitest';
import { childSegments, countOf, treeView } from '@/lib/tree-view';
import type { Item, SourceTree, State, Task, TreeMember } from '../../src/types';
import { initialState } from '../../src/orchestrator';
import { activityIdOf, taskPairOf } from '../fixtures/work';

// #1213: one walk gives the rows, the bar and the count of a task's tree, the members past the tasks included
const FLOWS: State['flows'] = [
  { name: 'feature', stages: [{ name: 'Build', from: {} }, { name: 'Done', from: {} }], transitions: [] },
  { name: 'bug', stages: [{ name: 'Triage', from: {} }, { name: 'Fixed', from: {} }], transitions: [] },
];
type Links = Pick<Item, 'parent' | 'children' | 'closedChildren' | 'epic'>;
const EPIC = { epic: { follows: 'behind' as const, switchAt: 'Build', deleteActivity: false } };
const task = (itemId: string, links: Links = {}, stage = 'Build'): Task =>
  ({ item: { itemId, id: itemId, title: itemId, body: '', url: '', source: 'board', ...links }, stage, boardColumn: '', auto: true });
const member = (itemId: string, extra: Partial<TreeMember> = {}): TreeMember =>
  ({ itemId, id: itemId, title: itemId, url: `https://example.test/${itemId}`, closed: true, reason: 'project', ...extra });
const state = (tasks: Task[], tree?: SourceTree): State => ({ ...initialState(0), flows: FLOWS, tasks, trees: tree === undefined ? {} : { board: tree } });
// Each row as id:depth, a member in brackets, then ⌄ on a parent, › on a collapsed one; each segment as id=tone
const view = (s: State, open: string, collapsed: string[] = []) => {
  const { rows, segments, size, lastStage } = treeView(s, s.tasks.find((t) => t.item.itemId === open)!, collapsed);
  const named = rows.map((r) => `${r.member ? `[${r.id}]` : r.id}:${r.depth}${r.hasChildren ? (r.isCollapsed ? '›' : '⌄') : ''}`);
  return { rows: named, bar: segments.map(({ id, tone }) => `${id}=${tone}`), count: countOf(segments), size, lastStage };
};

// R lists A and N; N lists N1 and N2. A and N1 are done
const family = (epic: Links): Task[] => [
  task('R', { children: ['A', 'N'], ...epic }, 'Done'), task('A', { parent: 'R' }, 'Done'), task('N', { parent: 'R', children: ['N1', 'N2'], ...epic }),
  task('N1', { parent: 'N' }, 'Done'), task('N2', { parent: 'N' }),
];

test('under show the root and a nested epic have a row and no segment; under run both are segments, the root counted done in the last stage (#1213)', () => {
  const rows = ['R:0⌄', 'A:1', 'N:1⌄', 'N1:2', 'N2:2'];
  expect(view(state(family(EPIC)), 'N2')).toEqual({ rows, bar: ['A=done', 'N1=done', 'N2=new'], count: { done: 2, total: 3 }, size: 5, lastStage: 'Done' });
  expect(view(state(family({})), 'N2')).toEqual({ rows, bar: ['R=done', 'A=done', 'N=new', 'N1=done', 'N2=new'], count: { done: 3, total: 5 }, size: 5, lastStage: 'Done' });
});

test('a collapsed parent hides its rows, never a segment nor the size; a collapse of a node with no row under it is none (#36)', () => {
  const whole = view(state(family({})), 'A');
  expect(view(state(family({})), 'A', ['N', 'A'])).toEqual({ ...whole, rows: ['R:0⌄', 'A:1', 'N:1›'] });
  expect(view(state(family({})), 'A', ['R'])).toEqual({ ...whole, rows: ['R:0›'] });
});

test('a task at work gives its segment its own state (#34)', () => {
  const pair = taskPairOf('N2');
  const s: State = { ...state(family({})), workers: [{ id: 'w', status: 'working', activityId: activityIdOf('N2'), runId: 'W' }], activities: [pair.activity], activityRecords: [pair.record] };
  expect(view(s, 'R').bar.at(-1)).toBe('N2=working');
});

test('a closed member is a done segment and an open one an empty one, whatever its Status, each in its sub-issue place (#1213)', () => {
  const tree: SourceTree = { members: [member('M1', { status: 'In progress' }), member('M2', { closed: false, status: 'Done' })], children: { R: ['M1', 'A', 'M2'] } };
  expect(view(state([task('R', { children: ['A'] }), task('A', { parent: 'R' })], tree), 'A'))
    .toMatchObject({ rows: ['R:0⌄', '[M1]:1', 'A:1', '[M2]:1'], bar: ['R=new', 'M1=done', 'A=new', 'M2=empty'], count: { done: 1, total: 4 } });
});

test('an archived root joins its children into one tree and an archived middle parent keeps its own below it, an epic member with no segment (#1213)', () => {
  const tree: SourceTree = { members: [member('R', { epic: true }), member('N', { epic: true })], children: { R: ['N', 'A'], N: ['N2', 'N1'] } };
  expect(view(state([task('A'), task('N1'), task('N2')], tree), 'N1'))
    .toEqual({ rows: ['[R]:0⌄', '[N]:1⌄', 'N2:2', 'N1:2', 'A:1'], bar: ['N2=new', 'N1=new', 'A=new'], count: { done: 0, total: 3 }, size: 5, lastStage: 'Done' });
});

test('the last stage is the root task\'s flow\'s, else the open task\'s, else the first flow\'s (#723, #1213)', () => {
  const tree: SourceTree = { members: [member('R')], children: { R: ['A', 'B'] } };
  const s = state([task('A', {}, 'Triage'), { ...task('B'), stage: undefined } as Task], tree);
  expect([view(s, 'A').lastStage, view(s, 'B').lastStage]).toEqual(['Fixed', 'Done']);
});

test('a task wins over a member with its itemId, another source\'s tree is never read, and a cycle ends (#1213)', () => {
  const tree: SourceTree = { members: [member('A'), member('M')], children: { R: ['A', 'M'], M: ['R', 'M'] } };
  const s = state([task('R', { children: ['A'] }), task('A', { parent: 'R' })], tree);
  expect(view(s, 'A').rows.map((r) => r.replace(/:.*/, '')).sort()).toEqual(['A', 'R', '[M]']);
  expect(view({ ...s, trees: { other: tree } }, 'A').rows).toEqual(['R:0⌄', 'A:1']);
});

test('a child that is neither a task nor a member keeps its segment, done by the parent\'s closed list, and has no row; a task in no tree has size 1 (#28)', () => {
  expect(view(state([task('R', { children: ['X', 'Y'], closedChildren: ['X'] })]), 'R')).toMatchObject({ rows: ['R:0'], bar: ['R=new', 'X=done', 'Y=empty'], size: 1 });
  expect(view(state([task('A', { parent: 'gone' })]), 'A')).toMatchObject({ rows: ['A:0'], size: 1 });
});

test('childSegments lists the direct children alone, members and nested epics included, against the parent\'s own flow; none for a leaf (#34, #1213)', () => {
  const tasks = family(EPIC);
  const tree: SourceTree = { members: [member('M')], children: { R: ['A', 'M', 'N'] } };
  expect(childSegments(state(tasks, tree), tasks[0])).toEqual([{ id: 'A', tone: 'done' }, { id: 'M', tone: 'done' }, { id: 'N', tone: 'new' }]);
  expect(childSegments(state(tasks, tree), tasks[1])).toEqual([]);
});
