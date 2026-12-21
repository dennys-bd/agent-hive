import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LegacyStage } from '../src/config-migrate.js';
import { initialState, reduce } from '../src/orchestrator.js';
import { blockedMessage, freshBeforeStart } from '../src/server-start.js';
import type { LiveView } from '../src/server-tasks.js';
import type { BlockersRead } from '../src/start-reads.js';
import { SIGNALS_DEFAULTS, type HiveEvent, type Item, type State, type Task } from '../src/types.js';
import { chained } from './fakes.js';

// #1256: a manual start of a task of a read-before-start source reads it live before its refusals run.

const STAGES: LegacyStage[] = [{ name: 'build', from: { board: ['Ready'] }, prompt: '/hive-build {url}' }];
const item = (n: number, extra: Partial<Item> = {}): Item => ({ itemId: `board:I${n}`, id: `CU-${n}`, title: `T${n}`, body: '', url: `https://app.clickup.com/t/${n}`, source: 'board', ...extra });
const task = (n: number): Task => ({ item: item(n), stage: 'build', boardColumn: 'Ready', auto: false });

/** A live view over a reducing state; dispatch applies each event, as the server's does. */
function live(readBeforeStart: string[], answer: BlockersRead | undefined, tasks: Task[] = [task(1)]) {
  let state: State = { ...initialState(1), signal: 'green', signals: SIGNALS_DEFAULTS, workspaces: ['hive'], syncs: { board: {} }, ...chained(STAGES), tasks, readBeforeStart };
  const reads: string[] = [];
  const view = (): LiveView => ({ state, runtime: { config: {}, sources: new Map([['board', { item: async () => ({ reason: 'gone' }) }]]), promptsDir: '' } }) as unknown as LiveView;
  const deps = {
    dispatch: async (event: HiveEvent) => { state = reduce(state, event).state; return []; },
    startReads: { forStart: async (name: string, _source: unknown, t: Task): Promise<BlockersRead> => { reads.push(`${name} ${t.item.itemId}`); return answer ?? { type: 'blockersRead', source: name, itemId: t.item.itemId }; } },
  };
  return { deps, view, reads };
}

test('a task whose live read has an open dependency comes back blocked, so the route refuses it naming the blocker (#1256)', async () => {
  const blocked: BlockersRead = { type: 'blockersRead', source: 'board', itemId: 'board:I1', entry: { item: item(1, { blockedBy: ['CU-9'] }), column: 'Ready' } };
  const hive = live(['board'], blocked);
  const fresh = await freshBeforeStart(hive.deps, hive.view(), 'board:I1', hive.view);
  assert.notEqual(fresh, 'started');
  const found = (fresh as LiveView).state.tasks.find((c) => c.item.itemId === 'board:I1')!;
  assert.equal(blockedMessage(found), 'task bloqueado por CU-9');
  assert.deepEqual(hive.reads, ['board board:I1']);
});

test('a task whose live read is clean comes back free to start; a failed read (no entry) too, on its stored blockers (#1256)', async () => {
  const clean: BlockersRead = { type: 'blockersRead', source: 'board', itemId: 'board:I1', entry: { item: item(1, { autoOnEntry: false }), column: 'Ready' } }; // an unstarted task follows its source's auto on a re-read (#688): off here, so the read alone does not start it
  for (const answer of [clean, undefined]) {
    const hive = live(['board'], answer);
    const fresh = await freshBeforeStart(hive.deps, hive.view(), 'board:I1', hive.view);
    assert.notEqual(fresh, 'started');
    assert.deepEqual((fresh as LiveView).state.tasks[0]?.item.blockedBy ?? [], []);
    assert.ok((fresh as LiveView).state.tasks[0]?.blockersReadAt !== undefined);
  }
});

test('a manual start\'s read never lets the fill take the task, so the route\'s start keeps its picks; a fill of another event that took it meanwhile answers started (#1256)', async () => {
  const hive = live(['board'], undefined, [{ ...task(1), auto: true }]);
  const fresh = await freshBeforeStart(hive.deps, hive.view(), 'board:I1', hive.view);
  assert.notEqual(fresh, 'started');
  assert.ok((fresh as LiveView).state.workers.every((w) => w.status === 'empty'), 'the read started nothing');
  const other = live(['board'], undefined, [{ ...task(1), auto: true }]);
  const deps = { ...other.deps, dispatch: async (event: HiveEvent) => { await other.deps.dispatch(event); return other.deps.dispatch({ type: 'setBudget', budget: initialState(1).budget }); } };
  assert.equal(await freshBeforeStart(deps, other.view(), 'board:I1', other.view), 'started');
});

test('a task of a source not read before a start makes no read and comes back as it was (#1256)', async () => {
  const hive = live([], undefined);
  const current = hive.view();
  assert.equal(await freshBeforeStart(hive.deps, current, 'board:I1', hive.view), current);
  assert.deepEqual(hive.reads, []);
});

test('no live view after the read (the Hive went to setup) answers undefined: requireLive already answered (#1256)', async () => {
  const hive = live(['board'], undefined);
  assert.equal(await freshBeforeStart(hive.deps, hive.view(), 'board:I1', () => undefined), undefined);
});
