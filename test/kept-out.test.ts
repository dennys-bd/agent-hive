import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityOf, recordsOf, withActivity } from '../src/activities.js';
import { followEpics } from '../src/epic-follow.js';
import { keptOutFor } from '../src/kept-out.js';
import { initialState, reduce } from '../src/orchestrator.js';
import { loadState, saveState } from '../src/state-store.js';
import type { Activity, Item, KeptOutTask, SourceItem, SourceTree, Stage, State, Task, TreeMember } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { withWork } from './fixtures/work.js';
import { tempDir } from './temp-dir.js';

// #1392: the source's tasks the user deleted and kept out: left out of every poll, shown as members of their tree, let back in by hand
const FLOW: Stage[] = [{ name: 'dev', from: { board: ['Ready'] }, prompt: '/hive-build {url}' }, { name: 'done', from: { board: ['Done'] } }];
const node = (id: string, extra: Partial<Item> = {}): Item =>
  ({ itemId: `board:${id}`, id, title: `Task ${id}`, body: '', url: `https://github.com/acme/r/issues/${id}`, source: 'board', ...extra });
const listed = (id: string, extra: Partial<Item> = {}, column = 'Ready'): SourceItem => ({ item: node(id, extra), column });
const kept = (...ids: string[]): KeptOutTask[] => ids.map((id) => ({ itemId: `board:${id}`, id }));
const base = (keptOut?: State['keptOut']): State =>
  ({ ...initialState(0), workspaces: ['hive'], syncs: { board: {}, notes: {} }, ...flowed(FLOW, []), ...(keptOut === undefined ? {} : { keptOut }) });
const poll = (state: State, items: SourceItem[], tree?: SourceTree): State =>
  reduce(state, { type: 'poll', source: 'board', items, ...(tree === undefined ? {} : { tree }) }).state;
const ids = (state: State): string[] => state.tasks.map((task) => task.item.id);
const member = (id: string, extra: Partial<TreeMember> = {}): TreeMember =>
  ({ itemId: `board:${id}`, id, title: `Task ${id}`, url: `https://github.com/acme/r/issues/${id}`, closed: false, reason: 'keptOut', status: 'Ready', ...extra });

test('a poll leaves a kept-out item out of the tasks and of the source order; a state that keeps none out stores its tree as before', () => {
  const state = poll(base({ board: kept('1') }), [listed('1'), listed('2')]);
  assert.deepEqual([ids(state), state.sourceOrder], [['2'], ['board:2']]);
  const tree: SourceTree = { members: [member('9', { reason: 'project' })], children: {} };
  assert.deepEqual(poll(base(), [listed('1')], tree).trees, { board: tree });
  assert.deepEqual(poll(base(), [listed('1')]).trees, {}, 'no tree read and nothing kept out: nothing written');
});

test('a kept-out child is a member under its parent; a kept-out parent stays between its own parent and its children', () => {
  const items = [listed('1', { children: ['board:2'] }), listed('2', { parent: 'board:1', children: ['board:3'] }), listed('3', { parent: 'board:2' })];
  const state = poll(base({ board: kept('2') }), items, { members: [], children: { 'board:1': ['board:2'] } });
  assert.deepEqual(ids(state), ['1', '3']);
  assert.deepEqual(state.trees.board, { members: [member('2')], children: { 'board:1': ['board:2'], 'board:2': ['board:3'] } });
});

test('a kept-out item is closed when a listed parent says so, is an epic when stamped as one, and replaces the member the adapter gave for it', () => {
  const epic: Item['epic'] = { follows: 'behind', switchAt: 'dev', deleteActivity: false };
  const items = [listed('1', { children: ['board:2'], closedChildren: ['board:2'] }), listed('2', { epic }, 'Done')];
  const state = poll(base({ board: kept('2') }), items, { members: [member('2', { reason: 'project' }), member('8', { reason: 'filter' })], children: {} });
  assert.deepEqual(state.trees.board.members, [member('8', { reason: 'filter' }), member('2', { closed: true, status: 'Done', epic: true })]);
});

test('a poll with no tree rebuilds the kept-out members on the stored one: none stale, none twice', () => {
  const first = poll(base({ board: kept('1', '2') }), [listed('1'), listed('2')], { members: [member('9', { reason: 'project' })], children: {} });
  const second = poll(first, [listed('2')]);
  assert.deepEqual(second.trees.board.members, [member('9', { reason: 'project' }), member('2')]);
});

test('letBackIn drops the entry and its member, and the next poll adds the task as new; an unknown one leaves the state as it is', () => {
  const out = poll(base({ board: kept('1', '2') }), [listed('1', { children: ['board:7'] }), listed('2')]);
  const back = reduce(out, { type: 'letBackIn', source: 'board', itemId: 'board:1' }).state;
  assert.deepEqual(back.keptOut, { board: kept('2') });
  assert.deepEqual(back.trees.board, { members: [member('2')], children: {} });
  assert.deepEqual(ids(back), [], 'the next poll brings it, not this event');
  assert.deepEqual(ids(poll(back, [listed('1'), listed('2')])), ['1']);
  const none = reduce(back, { type: 'letBackIn', source: 'board', itemId: 'board:2' }).state;
  assert.deepEqual(none.keptOut, {}, 'an empty list leaves no key');
  for (const [source, itemId] of [['board', 'board:9'], ['nope', 'board:2']]) assert.equal(reduce(back, { type: 'letBackIn', source, itemId }).state, back);
});

test('an open kept-out child holds its epic\'s end; once the parent\'s closedChildren names it, it does not', () => {
  const epicOf = (closed: Partial<Item>): Task =>
    ({ item: node('E', { children: ['board:a', 'board:b'], epic: { follows: 'behind', switchAt: 'dev', deleteActivity: false }, ...closed }), stage: 'dev', boardColumn: 'Ready', auto: true });
  const done: Task = { item: node('a', { parent: 'board:E' }), stage: 'done', boardColumn: 'Done', auto: true };
  const closesEpic = (closed: Partial<Item>): boolean =>
    followEpics({ ...base({ board: kept('b') }), tasks: [epicOf(closed), done], trees: { board: { members: [member('b')], children: {} } } })
      .effects.some((e) => e.type === 'sourceAction' && e.action.type === 'close');
  // the epic's stage follows the children that are tasks; its end, the close of its issue, is what the kept-out one holds
  assert.equal(closesEpic({}), false);
  assert.equal(closesEpic({ closedChildren: ['board:b'] }), true);
});

test('a renamed source takes its entries along under the new ids; a removed one drops them, on a save and on boot', () => {
  const state = base({ board: kept('1'), notes: [{ itemId: 'notes:4', id: '4' }] });
  const renamed = reduce(state, { type: 'renameSources', renames: { board: 'work' } }).state;
  assert.deepEqual(renamed.keptOut, { work: [{ itemId: 'work:1', id: '1' }], notes: [{ itemId: 'notes:4', id: '4' }] });
  assert.deepEqual(reduce(state, { type: 'setSources', sources: ['notes'] }).state.keptOut, { notes: [{ itemId: 'notes:4', id: '4' }] });
  assert.deepEqual(keptOutFor(state, ['board']), { keptOut: { board: kept('1') } }, 'what boot spreads');
  assert.deepEqual(keptOutFor(base(), ['board']), {}, 'no list, no key');
});

test('keptOut survives a save and a load with its members; a malformed entry or list is dropped alone', async (t) => {
  const dir = await tempDir(t, '');
  const trees = { board: { members: [member('1')], children: {} } };
  await saveState(dir, { ...initialState(1), keptOut: { board: kept('1', '2') }, trees });
  const loaded = await loadState(dir);
  assert.deepEqual([loaded.keptOut, loaded.trees], [{ board: kept('1', '2') }, trees]);
  const load = async (keptOut: unknown): Promise<State> => {
    await writeFile(join(dir, 'state.json'), JSON.stringify({ ...initialState(1), keptOut }));
    return loadState(dir);
  };
  assert.deepEqual((await load({ board: [...kept('1'), { itemId: 3, id: '3' }, null, { itemId: 'x' }], notes: 'x' })).keptOut, { board: kept('1') });
  for (const wrong of [undefined, null, 5, []]) assert.equal('keptOut' in (await load(wrong)), false, JSON.stringify(wrong));
});

const WORKTREE = '/repo/.hive/worktrees/hive-1-task-1';
const del = (state: State, id: string, keepOut?: true): State => reduce(state, { type: 'taskDeleted', taskId: `board:${id}`, ...(keepOut ? { keepOut } : {}) }).state;
const marking = (state: State, id = '1'): State => reduce(state, { type: 'deletingTask', taskId: `board:${id}` }).state;
const workOn = (state: State, work: Partial<Activity>): State => withWork(state, 'board:1', work, { sessions: [{ id: 'a1b2c3d4-0000-4000-8000-000000000001', startedAt: '2026-12-30T10:00:00.000Z', stages: ['dev'], agent: 'claude', lastUsedAt: '2026-12-30T10:00:00.000Z' }] });

test('taskDeleted with keepOut drops the task, its activity and its records, and records the entry and the member at once; the next poll adds nothing', () => {
  const state = workOn(poll(base(), [listed('1'), listed('2')]), { worktree: WORKTREE });
  const gone = del(marking(state), '1', true);
  assert.deepEqual([ids(gone), activityOf(gone, 'board:1'), recordsOf(gone, 'board:1')], [['2'], undefined, []]);
  assert.deepEqual([gone.keptOut, gone.trees.board.members], [{ board: kept('1') }, [member('1')]]);
  assert.deepEqual(ids(poll(gone, [listed('1'), listed('2')])), ['2'], 'a poll read before the delete is no different');
});

test('without keepOut nothing is recorded, and the next poll adds the task as new with none of its old work', () => {
  const gone = del(marking(workOn(poll(base(), [listed('1')]), { worktree: WORKTREE })), '1');
  assert.deepEqual([ids(gone), 'keptOut' in gone, gone.trees], [[], false, {}]);
  const back = poll(gone, [listed('1')]);
  assert.deepEqual([ids(back), activityOf(back, 'board:1'), recordsOf(back, 'board:1')], [['1'], undefined, []]);
});

test('the last deleted comes first, once per item, and its member reads closed from its parent', () => {
  const state = poll(base({ board: kept('9', '1') }), [listed('2')]);
  assert.deepEqual(del(state, '2', true).keptOut, { board: kept('2', '9', '1') });
  const listedAgain: State = { ...state, tasks: [{ item: node('1'), boardColumn: 'Ready', auto: true }] };
  assert.deepEqual(del(listedAgain, '1', true).keptOut, { board: kept('1', '9') });
  const family = poll(base(), [listed('3', { children: ['board:4'], closedChildren: ['board:4'] }), listed('4', { parent: 'board:3' })]);
  assert.deepEqual(del(family, '4', true).trees.board.members, [member('4', { closed: true })]);
});

test('keepOut on a created task or on one whose source is gone records nothing; the task still goes', () => {
  const made: Task = { item: { itemId: 'local:1', id: 'HIVE-1', title: 'Local', body: '', url: '' }, boardColumn: '', auto: true, created: true };
  const orphan: Task = { item: node('1'), boardColumn: 'Ready', auto: true, outOfListing: 'gone' };
  for (const task of [made, orphan]) {
    const gone = reduce({ ...base(), tasks: [task] }, { type: 'taskDeleted', taskId: task.item.itemId, keepOut: true }).state;
    assert.deepEqual([ids(gone), 'keptOut' in gone], [[], false], task.item.id);
  }
});

test('deletingTask and an unmarked taskDeleted are no-ops on a task a run holds, being set up or leaving; a worktree with no mark is never dropped', () => {
  const own = workOn(poll(base(), [listed('1')]), { worktree: WORKTREE });
  const bare = workOn(poll(base(), [listed('1')]), {});
  const on = (state: State, work: Partial<Activity>): State => withActivity(state, { ...activityOf(state, 'board:1')!, ...work });
  const leaving = (state: State): State => ({ ...state, tasks: state.tasks.map((task) => ({ ...task, leaving: true as const })) });
  const setup: Partial<Activity> = { setup: { consoleId: 'C1', rows: [] } };
  for (const held of [on(own, { workerId: 's1' }), on(own, setup), on(own, { deleting: true }), leaving(own)]) assert.equal(marking(held), held);
  for (const held of [on(bare, { workerId: 's1' }), on(bare, setup), leaving(bare), own]) assert.equal(del(held, '1', true), held);
  assert.deepEqual(ids(del(on(own, { local: true }), '1')), [], 'a local activity needs no mark: no git runs');
});

test('a poll or a leaving action between the mark and the answer does not keep the task', () => {
  const marked = marking(workOn(poll(base(), [listed('1')]), { worktree: WORKTREE }));
  assert.deepEqual(ids(del(poll(marked, [listed('1')]), '1', true)), []);
  assert.deepEqual(ids(del({ ...marked, tasks: marked.tasks.map((task) => ({ ...task, leaving: true as const })) }, '1', true)), []);
});
