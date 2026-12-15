import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityOf } from '../src/activities.js';
import { initialState, reduce, type Reduced } from '../src/orchestrator.js';
import { keptMarks } from '../src/reducer-kit.js';
import { sessionsOf } from '../src/tasks.js';
import type { Activity, Item, Stage, State } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { withWork } from './fixtures/work.js';

// hive_stop's block (#294) and the session it stopped (#1196): the mark the stop leaves and what takes it off.

const ID = 'board:1';
const ITEM: Item = { itemId: ID, id: '1', title: 'Task 1', body: '', url: 'https://github.com/o/r/issues/1', source: 'board' };
// Spec starts a new session and Build continues one: the two policies a block interrupts. Gate waits for the user
const STAGES: Stage[] = [
  { name: 'Spec', from: { board: ['Backlog'] }, prompt: '/spec {url}' },
  { name: 'Build', from: { board: ['Ready'] }, prompt: '/build {url}', session: 'continue' },
  { name: 'Gate', from: { board: ['Review'] }, approval: true },
];

const polled = (column: string, stages: Stage[] = STAGES): State =>
  reduce({ ...initialState(1), signal: 'green', workspaces: ['hive'], syncs: { board: {} }, ...flowed(stages, []) }, { type: 'poll', source: 'board', items: [{ item: ITEM, column }] }).state;
const live = (state: State): Activity | undefined => activityOf(state, ID);
const runIn = (state: State): string => state.workers.find((w) => w.status !== 'empty')?.runId ?? 'none';
// What relate's re-read leaves on the task: an open blocker, then none
const gate = (state: State, blockedBy: string[]): State => ({ ...state, tasks: state.tasks.map((t) => ({ ...t, item: { ...t.item, blockedBy } })) });
/** The running task stopped by hive_stop with a block, its process still dying. */
const halted = (running: State): Reduced => reduce(gate(running, ['9']), { type: 'stop', ptyId: runIn(running), block: true });
/** The same, its process gone: the task waits for its blocker. */
const blocked = (running: State): State => reduce(halted(running).state, { type: 'exit', ptyId: runIn(running) }).state;

test('a stop with block names the session it stopped on the activity, at once and past the exit; a plain stop names none (#1196)', () => {
  const running = polled('Backlog');
  const session = live(running)?.sessionId;
  assert.ok(session);
  assert.deepEqual([live(halted(running).state)?.blockedSession, live(blocked(running))?.blockedSession], [session, session]);
  assert.equal(live(reduce(running, { type: 'stop', ptyId: runIn(running) }).state)?.blockedSession, undefined);
});

test('a blocked stop of a free session, of a held approval or of a gate\'s own run names no session (#1196)', () => {
  const running = polled('Backlog');
  const marked = (patch: Partial<State['workers'][number]>): State => ({ ...running, workers: running.workers.map((w) => ({ ...w, ...patch })) });
  for (const patch of [{ freeSession: true as const }, { status: 'approval' as const }]) {
    assert.equal(live(halted(marked(patch)).state)?.blockedSession, undefined, JSON.stringify(patch));
  }
  const gated: State = { ...running, tasks: running.tasks.map((t) => ({ ...t, stage: 'Gate' })) };
  assert.equal(live(halted(gated).state)?.blockedSession, undefined, 'a gate');
});

test('a stage change, a Restart and an activity\'s delete each drop the blocked session; a delete that keeps nothing else leaves no activity (#1196)', () => {
  const held = blocked(polled('Backlog'));
  const moved = reduce(held, { type: 'moveToStage', taskId: ID, stage: 'Build' }).state;
  assert.equal(live(moved)?.blockedSession, undefined);
  const started: State = withWork(gate({ ...held, signal: 'red' }, []), ID, { ...live(held), stageStart: { stage: 'Spec', commit: 'abc1234' } }, { sessions: sessionsOf(held, ID) });
  const restarted = reduce(started, { type: 'restart', activityId: live(started)!.id });
  const spawn = restarted.effects.find((e) => e.type === 'spawn');
  assert.deepEqual([spawn?.session, live(restarted.state)?.blockedSession], ['new', undefined]);
  const deleted = { ...held, activities: [] };
  assert.equal(keptMarks(deleted, held.tasks[0], live(held)!), deleted, 'no activity born for the mark alone');
});
