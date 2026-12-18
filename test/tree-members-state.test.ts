import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followEpics } from '../src/epic-follow.js';
import { initialState, reduce } from '../src/orchestrator.js';
import { namespaced } from '../src/source.js';
import { loadState, saveState } from '../src/state-store.js';
import type { Item, Source, SourceConfig, SourceTree, Stage, State, Task, TreeMember } from '../src/types.js';
import { GITHUB_ENTRY, goneItem } from './fakes.js';
import { flowed } from './fixtures/main-flow.js';
import { tempDir } from './temp-dir.js';

// #1213: the tree members a poll found, kept beside the tasks: stored, saved, renamed and dropped with their source, and read by no other rule
const FLOW: Stage[] = [{ name: 'dev', from: { board: ['Ready'] }, prompt: '/hive-build {url}' }, { name: 'done', from: { board: ['Done'] } }];
const member = (itemId: string, extra: Partial<TreeMember> = {}): TreeMember =>
  ({ itemId, id: '7', title: 'Old', url: 'https://github.com/acme/r/issues/7', closed: true, reason: 'project', ...extra });
const TREE: SourceTree = { members: [member('board:M', { status: 'Done', epic: true })], children: { 'board:E': ['board:c1', 'board:M'] } };
const node = (id: string, extra: Partial<Item> = {}): Item => ({ itemId: `board:${id}`, id, title: id, body: '', url: '', source: 'board', ...extra });
const base = (tasks: Task[] = []): State => ({ ...initialState(0), workspaces: ['hive'], syncs: { board: {}, notes: {} }, ...flowed(FLOW, []), tasks });

test('a poll stores its tree under its source; one without a tree keeps the last; a removed source takes its own away (#1213)', () => {
  const stored = reduce(base(), { type: 'poll', source: 'board', items: [], tree: TREE }).state;
  assert.deepEqual(stored.trees, { board: TREE });
  assert.deepEqual(reduce(stored, { type: 'poll', source: 'board', items: [] }).state.trees, { board: TREE }, 'a failed member read');
  const both = reduce(stored, { type: 'poll', source: 'notes', items: [], tree: { members: [], children: {} } }).state;
  assert.deepEqual(reduce(both, { type: 'setSources', sources: ['notes'] }).state.trees, { notes: { members: [], children: {} } });
});

test('a renamed source takes its tree along, every id in it under the new name; a stale one of that name gives way (#1213)', () => {
  const state: State = { ...base(), trees: { board: TREE, work: { members: [member('work:X')], children: {} } } };
  assert.deepEqual(reduce(state, { type: 'renameSources', renames: { board: 'work' } }).state.trees, {
    work: { members: [member('work:M', { status: 'Done', epic: true })], children: { 'work:E': ['work:c1', 'work:M'] } },
  });
});

test('an epic with an open archived child still finishes when its other children do (#1213)', () => {
  const epic: Task = { item: node('E', { children: ['board:c1'], epic: { follows: 'behind', switchAt: 'dev', deleteActivity: false } }), stage: 'dev', boardColumn: 'Ready', auto: true };
  const child: Task = { item: node('c1', { parent: 'board:E' }), stage: 'done', boardColumn: 'Done', auto: true };
  const open: SourceTree = { ...TREE, members: [member('board:M', { closed: false })] };
  const { state } = followEpics({ ...base([epic, child]), trees: { board: open } });
  assert.equal(state.tasks.find((t) => t.item.itemId === 'board:E')?.stage, 'done');
});

test('trees survive a save and a load; a malformed one, member or child list is dropped alone (#1213)', async (t) => {
  const dir = await tempDir(t, '');
  await saveState(dir, { ...initialState(1), trees: { board: TREE } });
  assert.deepEqual((await loadState(dir)).trees, { board: TREE });
  const load = async (trees: unknown): Promise<unknown> => {
    await writeFile(join(dir, 'state.json'), JSON.stringify({ ...initialState(1), trees }));
    return (await loadState(dir)).trees;
  };
  for (const trees of [undefined, null, 5, []]) assert.deepEqual(await load(trees), {}, JSON.stringify(trees));
  const broken = [{ ...member('a'), closed: 'yes' }, { ...member('b'), reason: 'gone' }, { ...member('c'), url: 'javascript:alert(1)' }, null];
  assert.deepEqual(await load({ bad: { members: 'x', children: {} }, board: { members: [...broken, member('M')], children: { E: ['M'], F: 'x' } } }), {
    board: { members: [member('M')], children: { E: ['M'] } },
  });
});

test('namespaced prefixes every id of the tree and qualifies id as a task\'s; no tree read yet stays undefined, and an adapter without one has none (#1213)', () => {
  let found: SourceTree | undefined;
  const bare: Source = { item: goneItem, resolveFields: async () => {}, settingsOptions: async () => [], listItems: async () => [], setColumn: async () => {}, apply: async () => {} };
  const entry = (qualifyId: boolean): SourceConfig => ({ ...GITHUB_ENTRY, name: 'work', qualifyId });
  const source = namespaced(entry(false), { ...bare, tree: () => found });
  assert.equal(source.tree?.(), undefined);
  found = { members: [member('M')], children: { E: ['c1', 'M'] } };
  assert.deepEqual(source.tree?.(), { members: [member('work:M')], children: { 'work:E': ['work:c1', 'work:M'] } });
  assert.equal(namespaced(entry(true), { ...bare, tree: () => found }).tree?.()?.members[0].id, 'work-7');
  assert.equal(namespaced(entry(false), bare).tree, undefined);
});
