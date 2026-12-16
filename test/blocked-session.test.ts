import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityOf } from '../src/activities.js';
import { initialState, reduce, type Reduced } from '../src/orchestrator.js';
import { keptMarks } from '../src/reducer-kit.js';
import { sessionsOf } from '../src/tasks.js';
import type { Activity, Effect, Item, RunPick, Session, Stage, State } from '../src/types.js';
import { flowed } from './fixtures/main-flow.js';
import { withWork } from './fixtures/work.js';

// hive_stop's block (#294) and the session it stopped (#1196): the mark the stop leaves and what takes it off.

const ID = 'board:1';
const ITEM: Item = { itemId: ID, id: '1', title: 'Task 1', body: '', url: 'https://github.com/o/r/issues/1', source: 'board' };
// Spec starts a new session and Build continues one: the two policies a block interrupts. Wait waits for the user
const STAGES: Stage[] = [
  { name: 'Spec', from: { board: ['Backlog'] }, prompt: '/spec {url}' },
  { name: 'Build', from: { board: ['Ready'] }, prompt: '/build {url}', session: 'continue' },
  { name: 'Wait', from: { board: ['Review'] }, action: 'wait', conditions: ['approval'] },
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

test('a blocked stop of a free session, of a held approval or of a wait\'s handoff run (#1191) names no session (#1196)', () => {
  const running = polled('Backlog');
  const marked = (patch: Partial<State['workers'][number]>): State => ({ ...running, workers: running.workers.map((w) => ({ ...w, ...patch })) });
  for (const patch of [{ freeSession: true as const }, { status: 'approval' as const }]) {
    assert.equal(live(halted(marked(patch)).state)?.blockedSession, undefined, JSON.stringify(patch));
  }
  const waiting: State = { ...running, tasks: running.tasks.map((t) => ({ ...t, stage: 'Wait' })) };
  assert.equal(live(halted(waiting).state)?.blockedSession, undefined, 'a wait');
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

const OTHER = 'bbbbbbbb-2222-4222-8222-222222222222';
const spawnOf = ({ effects }: Reduced): Extract<Effect, { type: 'spawn' }> | undefined => effects.find((e) => e.type === 'spawn');
/** The blocker gone, on an event that fills. */
const unblocked = (state: State): Reduced => reduce(gate(state, []), { type: 'setBudget', budget: state.budget });
const ran = (reduced: Reduced) => { const s = spawnOf(reduced); return [s?.session, s?.run, s?.activity.sessionId, s?.worker.agent]; };
const idOf = (state: State): string => live(state)?.sessionId ?? 'none';
// The task's one session as the record keeps it, patched
const recorded = (state: State, patch: Partial<Session>): State => ({ ...state, activityRecords: state.activityRecords.map((r) => ({ ...r, sessions: r.sessions.map((s) => ({ ...s, ...patch })) })) });

test('once unblocked, the fill resumes the blocked session whatever the stage\'s policy, told that nothing blocks it; the mark is taken (#1196)', () => {
  for (const column of ['Backlog', 'Ready']) {
    const held = polled(column);
    const waiting = blocked(held);
    assert.equal(spawnOf(reduce(waiting, { type: 'setBudget', budget: waiting.budget })), undefined, 'still blocked');
    const resumed = unblocked(waiting);
    assert.deepEqual(ran(resumed), ['continue', 'unblocked', idOf(held), 'claude'], column);
    assert.equal(live(resumed.state)?.blockedSession, undefined);
    assert.equal(sessionsOf(resumed.state, ID).length, 1, 'no second session');
  }
});

test('the run after the resumed one follows the stage\'s policy again (#1196)', () => {
  const resumed = unblocked(blocked(polled('Backlog'))).state;
  const ptyId = runIn(resumed);
  const stopped = reduce(reduce(resumed, { type: 'stop', ptyId }).state, { type: 'exit', ptyId }).state;
  const again = reduce(stopped, { type: 'start', itemId: ID });
  assert.deepEqual(ran(again).slice(0, 2), ['new', 'stage']);
});

test('a blocked session that cannot be resumed leaves the run to the stage: never written, kept from a removed worktree, or last run in another stage (#1196)', () => {
  const running = polled('Backlog');
  const unwritten = reduce(halted(running).state, { type: 'exit', ptyId: runIn(running), noTranscript: true }).state;
  const held = blocked(running);
  for (const [state, why] of [[unwritten, 'no transcript at the exit (#586)'], [recorded(held, { repo: true }), 'repo'], [recorded(held, { stages: ['Spec', 'Build'] }), 'another stage']] as const) {
    const run = ran(unblocked(state));
    assert.deepEqual(run.slice(0, 2), ['new', 'stage'], why);
    assert.notEqual(run[2], idOf(running), why);
  }
});

test('a blocked session a live run holds is not resumed by a start (#1196)', () => {
  const free = gate({ ...blocked(polled('Backlog')), signal: 'red' }, []);
  const held = withWork(free, ID, { ...live(free), worktree: '/wt/hive-1' }, { sessions: sessionsOf(free, ID) }); // a session opens only in a worktree
  const open = reduce(held, { type: 'openSession', activityId: live(held)!.id, continueId: idOf(held) }).state;
  assert.deepEqual(ran(reduce(open, { type: 'start', itemId: ID })).slice(0, 2), ['new', 'stage']);
});

test('the blocked session goes on under its own agent when the stage\'s changed meanwhile (#1196)', () => {
  const held = blocked(polled('Backlog'));
  const changed: State = { ...held, stages: held.stages.map((s) => (s.name === 'Spec' ? { ...s, agent: 'codex' as const } : s)) };
  assert.deepEqual(ran(unblocked(changed)), ['continue', 'unblocked', idOf(held), 'claude']);
});

test('a start\'s picks win over the blocked session: a new one, another session or another agent; a pick of only a model resumes it with that model (#290, #1196)', () => {
  const held = gate({ ...blocked(polled('Backlog')), signal: 'red' }, []);
  const started = (runPick?: RunPick): Reduced => reduce(held, { type: 'start', itemId: ID, ...(runPick ? { runPick } : {}) });
  assert.deepEqual(ran(started()), ['continue', 'unblocked', idOf(held), 'claude']);
  assert.deepEqual(ran(started({ resume: null })).slice(0, 2), ['new', 'stage']);
  assert.deepEqual(ran(started({ resume: OTHER })), ['continue', 'stage', OTHER, 'claude']);
  assert.deepEqual(ran(started({ agent: 'codex' })), ['new', 'stage', undefined, 'codex']);
  const model = started({ launch: { model: 'sonnet' } });
  assert.deepEqual([...ran(model), spawnOf(model)?.worker.launch], ['continue', 'unblocked', idOf(held), 'claude', { model: 'sonnet' }]);
});

test('Continue by hand resumes the blocked session with the same prompt (#1196)', () => {
  const held = gate({ ...blocked(polled('Backlog')), signal: 'red' }, []);
  assert.deepEqual(ran(reduce(held, { type: 'continue', activityId: live(held)!.id })), ['continue', 'unblocked', idOf(held), 'claude']);
});

test('a handover beats the blocked session (#134, #1196)', () => {
  const held = blocked(polled('Backlog'));
  const handed = withWork(held, ID, { ...live(held), handover: { prompt: 'from the transition' } }, { sessions: sessionsOf(held, ID) });
  const spawn = spawnOf(unblocked(handed));
  assert.deepEqual([spawn?.session, spawn?.run, spawn?.prompt], ['new', 'stage', 'from the transition']);
});

test('a Quit between the kill and the exit keeps the mark: the next boot\'s fill resumes the blocked session (#1196)', () => {
  const running = polled('Backlog');
  const quit = reduce(halted(running).state, { type: 'quit' }).state;
  const ignored = reduce(quit, { type: 'exit', ptyId: runIn(running) }).state;
  const booted = reduce(ignored, { type: 'boot' }).state;
  assert.deepEqual(ran(unblocked({ ...booted, signal: 'green' })), ['continue', 'unblocked', idOf(running), 'claude']);
});

test('a task moved on while blocked runs its new stage\'s own prompt and policy (#1196)', () => {
  const moved = reduce(blocked(polled('Backlog')), { type: 'moveToStage', taskId: ID, stage: 'Build' }).state;
  assert.equal(spawnOf(unblocked(moved))?.run, 'stage');
});
