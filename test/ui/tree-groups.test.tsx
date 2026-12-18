import { expect, test } from 'vitest';
import { collapseKey, groupTasks, hasTree, hiddenEpics, nodeRows, segmentTone, type TreeGroup } from '@/lib/tree-groups';
import type { HiddenEpics } from '@/lib/flow-view';
import type { Item, Task } from '../../src/types';
import { activityIdOf, taskPairOf } from '../fixtures/work';

type Links = Pick<Item, 'parent' | 'children' | 'closedChildren'>;
const task = (itemId: string, links: Links = {}, stage = 'Build'): Task => ({
  item: { itemId, id: itemId, title: itemId, body: '', url: '', ...links }, stage, boardColumn: '', auto: true,
});
// R lists A and B, B lists B1; S lists S1; X and Y are in no tree
const R = task('R', { children: ['A', 'B'] });
const A = task('A', { parent: 'R' });
const B = task('B', { parent: 'R', children: ['B1'] });
const B1 = task('B1', { parent: 'B' });
const S = task('S', { children: ['S1'] });
const S1 = task('S1', { parent: 'S' });
const X = task('X');
const Y = task('Y');
const ALL = [X, B1, R, Y, A, B, S, S1];
// Each group as its root's id (none for "no tree") and its cards as id:depth
const shape = (groups: TreeGroup[]): Array<[string, string[]]> =>
  groups.map((g) => [g.root?.item.itemId ?? 'none', g.tasks.map(({ task: t, depth }) => `${t.item.itemId}:${depth}`)]);

test('groupTasks puts a root, its two children and a grandchild in one group, depth first, then the tasks in no tree under "no tree" (#34)', () => {
  expect(shape(groupTasks(ALL, [X, B1, R, Y, A, B]))).toEqual([['R', ['R:0', 'A:1', 'B:1', 'B1:2']], ['none', ['X:0', 'Y:0']]]);
});

test('groupTasks names the real root for a node holding only a deep child or missing its root, and orders trees by their first task in the node (#34)', () => {
  expect(shape(groupTasks(ALL, [B1]))).toEqual([['R', ['B1:2']]]);
  expect(shape(groupTasks(ALL, [A, B]))).toEqual([['R', ['A:1', 'B:1']]]);
  expect(shape(groupTasks(ALL, [S1, Y, A, S]))).toEqual([['S', ['S:0', 'S1:1']], ['R', ['A:1']], ['none', ['Y:0']]]);
});

test('hasTree is true only with a parent or a child task in the list; segmentTone reads done, empty or the child\'s state; collapseKey joins the stage and the root or none (#34)', () => {
  expect(hasTree([X, Y, task('Q', { parent: 'gone' })])).toBe(false);
  expect(hasTree([X, A, R])).toBe(true);
  // D sits in the last stage, C is at work, N has no activity, E has no task and is closed, F has no task and is open
  const P = task('P', { children: ['D', 'C', 'N', 'E', 'F'], closedChildren: ['E'] });
  const pair = taskPairOf('C');
  const state = {
    tasks: [P, task('D', { parent: 'P' }, 'Done'), task('C', { parent: 'P' }), task('N', { parent: 'P' })],
    workers: [{ id: 'w', status: 'working' as const, activityId: activityIdOf('C'), runId: 'W' }],
    activities: [pair.activity], activityRecords: [pair.record],
  };
  expect(['D', 'C', 'N', 'E', 'F'].map((id) => segmentTone(state, P, id, 'Done'))).toEqual(['done', 'working', 'new', 'done', 'empty']);
  expect([collapseKey('Build', R), collapseKey('Build')]).toEqual(['Build\u0000R', 'Build\u0000none']);
});

test('nodeRows gives each group row the itemIds of its tasks in the node, a collapsed group\'s included (#35)', () => {
  const rows = nodeRows(ALL, [X, B1, R, Y, A, B], 'Build', [collapseKey('Build', R)]);
  const groups = rows.flatMap((row) => (row.kind === 'group' ? [[row.root?.item.itemId ?? 'none', row.itemIds]] : []));
  expect(groups).toEqual([['R', ['R', 'A', 'B', 'B1']], ['none', ['X', 'Y']]]);
});

test('hiddenEpics: none hides nothing; middle the epics with a parent task, each tree keeping its root; all every task with a child task, stamped item.epic or not; a leaf never (#576)', () => {
  const ids = (mode: HiddenEpics): string[] => [...hiddenEpics(ALL, mode)].sort();
  expect(ids('none')).toEqual([]);
  expect(ids('middle')).toEqual(['B']);
  expect(ids('all')).toEqual(['B', 'R', 'S']);
});

test('after hiding, a stage whose only tree tasks were hidden epics has no group for that tree; a group whose root is hidden keeps its header, found through the whole list (#576)', () => {
  const hidden = hiddenEpics(ALL, 'all');
  const left = (shown: Task[]): Task[] => shown.filter((t) => !hidden.has(t.item.itemId));
  expect(shape(groupTasks(ALL, left([R, B, X])))).toEqual([['none', ['X:0']]]);
  expect(shape(groupTasks(ALL, left([B, B1])))).toEqual([['R', ['B1:2']]]);
});
