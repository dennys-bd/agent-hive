import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LegacyStage } from '../src/config-migrate.js';
import { FRESH_READ_MS, startReadSource } from '../src/fresh-blockers.js';
import { initialState, reduce, type Reduced } from '../src/orchestrator.js';
import { SIGNALS_DEFAULTS, type Item, type SourceItem, type State, type Task } from '../src/types.js';
import { chained, move } from './fakes.js';

// #1256: a task of a source whose blockers can be stale between full passes is read live before the fill starts it.

const STAGES: LegacyStage[] = [
  { name: 'spec', from: { board: ['Backlog'] }, onFinish: { board: [move('Ready')] }, prompt: '/hive-spec {url}' },
  { name: 'build', from: { board: ['Ready'] }, prompt: '/hive-build {url}' },
];
const item = (n: number, extra: Partial<Item> = {}): Item => ({ itemId: `board:item${n}`, id: String(n), title: `Task ${n}`, body: '', url: `https://app.clickup.com/t/${n}`, source: 'board', ...extra });
const waiting = (n: number, extra: Partial<Task> = {}): Task => ({ item: item(n), stage: 'build', boardColumn: 'Ready', auto: true, ...extra });
const now = (): string => new Date().toISOString();
const hive = (tasks: Task[], { max = 1, readBeforeStart = ['board'] }: { max?: number; readBeforeStart?: string[] } = {}): State =>
  ({ ...initialState(max), signal: 'green', signals: SIGNALS_DEFAULTS, workspaces: ['hive'], syncs: { board: {} }, ...chained(STAGES), tasks, readBeforeStart });
const filled = (state: State): Reduced => reduce(state, { type: 'setBudget', budget: state.budget }); // any event that fills
const spawned = ({ effects }: Reduced): string[] => effects.flatMap((e) => (e.type === 'spawn' ? [e.task.item.id] : []));
const asked = ({ effects }: Reduced): string[] => effects.flatMap((e) => (e.type === 'readBlockers' ? [`${e.source} ${e.itemId}`] : []));
const listed = (n: number, extra: Partial<Item> = {}): SourceItem => ({ item: item(n, extra), column: 'Ready' });
const taskOf = (state: State, n: number): Task | undefined => state.tasks.find((c) => c.item.itemId === `board:item${n}`);
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

test('setWorkspaces carries the read-before-start sources into state; the initial state has none (#1256)', () => {
  assert.deepEqual(initialState(1).readBeforeStart, []);
  const next = reduce(initialState(1), { type: 'setWorkspaces', workspaces: ['hive'], sourceWorkspaces: {}, commands: { hive: [] }, workspaceColors: {}, workspaceMachines: {}, readBeforeStart: ['sprint'] }).state;
  assert.deepEqual(next.readBeforeStart, ['sprint']);
});

test('startReadSource: a task of a read-before-start source needs a read unless it was read FRESH_READ_MS ago or less; a created task or another source never does (#1256)', () => {
  const at = Date.parse('2026-12-20T12:00:00.000Z');
  const state = { readBeforeStart: ['board'] };
  assert.equal(startReadSource(state, waiting(1), at), 'board');
  assert.equal(startReadSource(state, waiting(1, { blockersReadAt: new Date(at - FRESH_READ_MS).toISOString() }), at), undefined);
  assert.equal(startReadSource(state, waiting(1, { blockersReadAt: new Date(at - FRESH_READ_MS - 1).toISOString() }), at), 'board');
  assert.equal(startReadSource(state, waiting(1, { created: true }), at), undefined);
  assert.equal(startReadSource({ readBeforeStart: [] }, waiting(1), at), undefined);
});

test('the fill reads a stale task of a read-before-start source instead of starting it, and keeps its worker free; the next worker takes a fresh task (#1256)', () => {
  const reduced = filled(hive([waiting(1), waiting(2, { blockersReadAt: now() })], { max: 2 }));
  assert.deepEqual(asked(reduced), ['board board:item1']);
  assert.deepEqual(spawned(reduced), ['2']);
  assert.equal(reduced.state.workers.filter((w) => w.status === 'empty').length, 1, 'the worker the read is for stays free');
});

test('the fill starts a fresh task of a read-before-start source as before (#1256)', () => {
  const reduced = filled(hive([waiting(1, { blockersReadAt: now() })]));
  assert.deepEqual([asked(reduced), spawned(reduced)], [[], ['1']]);
});

test('a source not read before a start (GitHub, Jira) starts as before, with no read (#1256)', () => {
  const reduced = filled(hive([waiting(1)], { readBeforeStart: [] }));
  assert.deepEqual([asked(reduced), spawned(reduced)], [[], ['1']]);
});

test('one reduction asks for one read of a task, however many workers are free (#1256)', () => {
  assert.deepEqual(asked(filled(hive([waiting(1)], { max: 3 }))), ['board board:item1']);
});

test('blockersRead with an open dependency stamps the task, puts the blocker on it and does not start it (#1256)', () => {
  const reduced = reduce(hive([waiting(1)]), { type: 'blockersRead', source: 'board', itemId: 'board:item1', entry: listed(1, { blockedBy: ['CU-9'] }) });
  assert.deepEqual(taskOf(reduced.state, 1)?.item.blockedBy, ['CU-9']);
  assert.ok(taskOf(reduced.state, 1)?.blockersReadAt !== undefined);
  assert.deepEqual([spawned(reduced), asked(reduced)], [[], []]);
});

test('blockersRead with no open blocker stamps the task, and the fill starts it in the free worker (#1256)', () => {
  const reduced = reduce(hive([waiting(1)]), { type: 'blockersRead', source: 'board', itemId: 'board:item1', entry: listed(1) });
  assert.deepEqual(spawned(reduced), ['1']);
});

test('blockersRead with no entry stamps the task and keeps its stored blockers: a free one starts, a blocked one waits (#1256)', () => {
  assert.deepEqual(spawned(reduce(hive([waiting(1)]), { type: 'blockersRead', source: 'board', itemId: 'board:item1' })), ['1']);
  const blocked = waiting(1, { item: item(1, { blockedBy: ['CU-9'] }) });
  const reduced = reduce(hive([blocked]), { type: 'blockersRead', source: 'board', itemId: 'board:item1' });
  assert.deepEqual([spawned(reduced), taskOf(reduced.state, 1)?.item.blockedBy], [[], ['CU-9']]);
  assert.ok(taskOf(reduced.state, 1)?.blockersReadAt !== undefined);
});

test('blockersRead with fill false applies the entry and stamps the task but starts nothing: a manual start\'s read (#1256)', () => {
  const reduced = reduce(hive([waiting(1)]), { type: 'blockersRead', source: 'board', itemId: 'board:item1', entry: listed(1, { title: 'Renamed' }), fill: false });
  assert.equal(taskOf(reduced.state, 1)?.item.title, 'Renamed');
  assert.ok(taskOf(reduced.state, 1)?.blockersReadAt !== undefined);
  assert.deepEqual([spawned(reduced), asked(reduced)], [[], []]);
});

test('blockersRead for an unknown task or another source\'s leaves the state as it is (#1256)', () => {
  const before = hive([waiting(1, { blockersReadAt: now() })], { max: 0 });
  assert.equal(reduce(before, { type: 'blockersRead', source: 'board', itemId: 'board:item9' }).state, before);
  assert.equal(reduce(before, { type: 'blockersRead', source: 'other', itemId: 'board:item1' }).state, before);
});

test('the gate and blockersRead never mutate the state they are given (#1256)', () => {
  const frozen = deepFreeze(hive([waiting(1), waiting(2, { blockersReadAt: now() })], { max: 2 }));
  filled(frozen);
  reduce(frozen, { type: 'blockersRead', source: 'board', itemId: 'board:item1', entry: listed(1, { blockedBy: ['CU-9'] }) });
  reduce(frozen, { type: 'blockersRead', source: 'board', itemId: 'board:item1' });
});
