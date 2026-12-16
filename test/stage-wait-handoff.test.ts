import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reduce, type Reduced } from '../src/orchestrator.js';
import { HANDOFF_PROMPT } from '../src/spawn.js';
import { resultOf } from '../src/activities.js';
import { sessionsOf } from '../src/tasks.js';
import { openFeedbackSession } from '../src/task-runs.js';
import { settle } from '../src/stage-wait.js';
import { transitionKey } from '../src/transitions.js';
import type { Effect, Stage, State, Transition, WaitCondition } from '../src/types.js';
import { approve, BUILD, feedback, ID, listed, live, WAIT } from './fixtures/stage-wait.js';
import { flowed } from './fixtures/main-flow.js';

// The handoff out of a wait (#1191): the stage after it asks for one, so the session the wait reviews writes it before the task moves.

const REVIEW: Stage = { name: 'Review', from: { board: ['Review'] }, prompt: '/review {url}', handoff: true };
const PASSED: Transition = { from: 'PR', to: 'Review', when: 'passed' };
const to = (when: Transition['when'], extra: Partial<Transition> = {}): Transition => ({ from: 'PR', to: 'Review', when, ...extra });

type SpawnEffect = Extract<Effect, { type: 'spawn' }>;
const spawned = (effects: Effect[]): SpawnEffect | undefined => effects.find((e): e is SpawnEffect => e.type === 'spawn');
const runId = (s: State): string => s.workers.find((w) => w.runId !== undefined && !w.freeSession)?.runId ?? 'none';
// hive_done, with its result, then the Stop
const stageEnd = (s: State, result?: Record<string, unknown>): Reduced => {
  const ptyId = runId(s);
  return reduce(reduce(s, { type: 'done', ptyId, ...(result ? { result } : {}) }).state, { type: 'hook', ptyId, gitlabHosts: [], payload: { hook_event_name: 'Stop' } });
};
// Build ran in the only worker and ended: the task waits in PR, its worker free, the signal green
function waiting(transitions: Transition[] = [PASSED], conditions: WaitCondition[] = ['approval'], stages?: Stage[]): State {
  const ci: Partial<Stage> = conditions.includes('ci') ? { ciChecks: 'all', rerunOnce: false } : {};
  const flow = flowed(stages ?? [BUILD, { ...WAIT, ...ci, conditions }, REVIEW], [{ from: 'Build', to: 'PR', when: 'done' }, ...transitions]);
  const first = reduce({ ...initialState(1), workspaces: ['hive'], syncs: { board: {} }, ...flow }, { type: 'poll', source: 'board', items: [listed('Build')] }).state;
  return stageEnd(first).state;
}
const buildSession = (s: State): string => sessionsOf(s, ID)[0].id;
const poll = (s: State): Reduced => reduce(s, { type: 'poll', source: 'board', items: [listed('Build')] });

test('approving a wait into a stage with handoff keeps the task there and resumes the reviewed session with HANDOFF_PROMPT; its hive_done moves the task with the handoff on the record (#1191)', () => {
  const before = waiting();
  assert.ok(live(before)?.wait, 'the wait is in flight');
  const asked = approve(before);
  const activity = live(asked.state);
  assert.deepEqual([asked.state.tasks[0].stage, activity?.wait, activity?.approval, activity?.handoffPending], ['PR', undefined, undefined, transitionKey(PASSED)]);
  const spawn = spawned(asked.effects);
  assert.deepEqual([spawn?.prompt, spawn?.run, spawn?.session, spawn?.activity.sessionId, spawn?.stage.name], [HANDOFF_PROMPT, 'continue', 'continue', buildSession(before), 'PR']);
  const moved = stageEnd(asked.state, { handoff: 'read src/a.ts first' });
  assert.deepEqual([moved.state.tasks[0].stage, live(moved.state)?.handoffPending], ['Review', undefined]);
  assert.deepEqual(resultOf(moved.state, ID)?.handoff, 'read src/a.ts first');
  assert.equal(spawned(moved.effects)?.stage.name, 'Review');
});

test('a wait into a stage without handoff moves the task at once (#1191)', () => {
  const { state } = approve(waiting([PASSED], ['approval'], [BUILD, WAIT, { ...REVIEW, handoff: undefined }]));
  assert.deepEqual([state.tasks[0].stage, live(state)?.handoffPending], ['Review', undefined]);
});

test('feedback waits for the handoff too, and its text reaches the destination\'s prompt after it (#1191)', () => {
  const asked = feedback(waiting([PASSED, to('feedback', { prompt: 'Fix: {feedback}' })]), 'rename it').state;
  assert.deepEqual([asked.tasks[0].stage, live(asked)?.handoffPending, live(asked)?.handoffFeedback], ['PR', transitionKey(to('feedback')), 'rename it']);
  const moved = stageEnd(asked, { handoff: 'h' });
  assert.equal(moved.state.tasks[0].stage, 'Review');
  assert.match(spawned(moved.effects)?.prompt ?? '', /Fix: rename it/);
});

test('merged asks for the handoff, and so does a wait that checks only CI (#1191)', () => {
  for (const [conditions, condition, outcome, when] of [[['merge'], 'merge', { trigger: 'merged' }, 'merged'], [['ci'], 'ci', 'passed', 'passed']] as const) {
    const before = waiting([to(when)], [...conditions]);
    const { state } = settle(before, live(before)?.id ?? 'none', condition, outcome);
    assert.deepEqual([state.tasks[0].stage, live(state)?.wait, live(state)?.handoffPending], ['PR', undefined, transitionKey(to(when))], when);
    assert.equal(live(state)?.handover?.prompt, HANDOFF_PROMPT);
  }
});

test('ciFailed and changesRequested move the task at once: no handoff on the way back (#1191)', () => {
  for (const [condition, trigger] of [['ci', 'ciFailed'], ['reviews', 'changesRequested']] as const) {
    const before = waiting([to(trigger)], [condition]);
    const { state } = settle(before, live(before)?.id ?? 'none', condition, { trigger });
    assert.deepEqual([state.tasks[0].stage, live(state)?.handoffPending], ['Review', undefined], trigger);
  }
});

// The user's own session open on the reviewed session while the wait is in flight
function opened(transitions?: Transition[]): { state: State; ptyId: string } {
  const before = waiting(transitions);
  const seen = { ...before, activities: before.activities.map((a) => ({ ...a, worktree: '/tmp/worktrees/hive-1-task-1' })) };
  const { state } = reduce(seen, { type: 'openSession', activityId: live(seen)?.id ?? 'none', continueId: buildSession(seen) });
  return { state, ptyId: state.workers.find((w) => w.freeSession)?.runId ?? 'none' };
}

test('with the reviewed session open in the user\'s own run the request is typed there, no worker starts, and its hive_done moves the task (#1191, #483)', () => {
  const { state: open, ptyId } = opened();
  assert.equal(openFeedbackSession(open.tasks[0], open), undefined, 'the feedback box never says its text goes to that session: it fires a transition');
  const asked = approve(open);
  assert.deepEqual(asked.effects, [{ type: 'input', ptyId, text: HANDOFF_PROMPT }]);
  assert.deepEqual([asked.state.tasks[0].stage, live(asked.state)?.handover], ['PR', undefined]);
  const moved = reduce(asked.state, { type: 'done', ptyId, result: { handoff: 'h' } }).state;
  assert.deepEqual([moved.tasks[0].stage, live(moved)?.handoffPending], ['Review', undefined]);
});

test('a session open at a prompt is never typed into, its Enter would answer it: the handoff queues, nothing starts beside the session, and it runs once that closes (#1191)', () => {
  const { state: open, ptyId } = opened([to('passed')]);
  const asking = reduce(open, { type: 'hook', ptyId, gitlabHosts: [], payload: { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Bash?' } }).state;
  const session = asking.workers.find((w) => w.freeSession);
  assert.deepEqual([session?.status, session?.lastEvent?.kind === 'turn'], ['waiting', false]);
  const asked = approve(asking);
  assert.deepEqual([asked.effects, live(asked.state)?.handover], [[], { prompt: HANDOFF_PROMPT, sessionId: buildSession(open) }]);
  const started = reduce(asked.state, { type: 'start', itemId: ID });
  assert.deepEqual([spawned(poll(asked.state).effects), spawned(started.effects), started.state.workers.length], [undefined, undefined, asked.state.workers.length], 'one process per session');
  const closed = reduce(asked.state, { type: 'exit', ptyId });
  assert.deepEqual([spawned(closed.effects)?.prompt, spawned(closed.effects)?.activity.sessionId], [HANDOFF_PROMPT, buildSession(open)]);
});

test('feedback sent to begin now keeps its text and the pending handoff while the open session writes it (#1191)', () => {
  const { state: open } = opened([PASSED, to('feedback', { prompt: 'Fix: {feedback}' })]);
  const { state } = reduce(open, { type: 'feedback', activityId: live(open)?.id ?? 'none', text: 'rename it', start: true });
  assert.deepEqual([state.tasks[0].stage, live(state)?.wait, live(state)?.handoffPending, live(state)?.handoffFeedback], ['PR', undefined, transitionKey(to('feedback')), 'rename it']);
});

test('that session closed with no hive_done leaves the handoff pending; a poll starts nothing and a manual start begins the wait again (#1191)', () => {
  const { state: open, ptyId } = opened();
  const closed = poll(reduce(approve(open).state, { type: 'exit', ptyId }).state).state;
  assert.deepEqual([closed.tasks[0].stage, live(closed)?.wait, live(closed)?.handoffPending], ['PR', undefined, transitionKey(PASSED)]);
  const again = reduce(closed, { type: 'start', itemId: ID }).state;
  assert.deepEqual([live(again)?.wait?.passed, live(again)?.approval !== undefined, live(again)?.handoffPending], [[], true, undefined]);
});

test('the reviewed session is the latest of the stage before the wait, else the task\'s latest, and runs under its own agent (#1191)', () => {
  const before = waiting();
  const [record] = before.activityRecords;
  const other = { ...record.sessions[0], id: 'other', agent: 'codex' as const, stages: ['Elsewhere'] };
  const both: State = { ...before, activityRecords: [{ ...record, sessions: [...record.sessions, other] }] };
  assert.equal(spawned(approve(both).effects)?.activity.sessionId, buildSession(before));
  const spawn = spawned(approve({ ...before, activityRecords: [{ ...record, sessions: [other] }] }).effects);
  assert.deepEqual([spawn?.activity.sessionId, spawn?.worker.agent, spawn?.session], ['other', 'codex', 'continue']);
});

test('with no session on the task there is nobody to write a handoff: it moves at once (#1191)', () => {
  const before = waiting();
  const { state } = approve({ ...before, activityRecords: before.activityRecords.map((r) => ({ ...r, sessions: [] })) });
  assert.deepEqual([state.tasks[0].stage, live(state)?.handoffPending], ['Review', undefined]);
});

test('with auto off the handoff is queued, the wait does not start over, and a manual start runs it (#1191)', () => {
  const off = reduce(waiting(), { type: 'setAuto', taskId: ID, auto: false }).state;
  const queued = poll(approve(off).state).state;
  assert.deepEqual([live(queued)?.wait, live(queued)?.handover?.prompt, queued.workers.every((w) => w.status === 'empty')], [undefined, HANDOFF_PROMPT, true]);
  const { state, effects } = reduce(queued, { type: 'start', itemId: ID });
  assert.equal(spawned(effects)?.prompt, HANDOFF_PROMPT);
  assert.equal(stageEnd(state).state.tasks[0].stage, 'Review');
});

test('a Stop during the handoff\'s run drops the handoff and leaves the task stopped; a manual start begins the wait again (#1191)', () => {
  const asked = approve(waiting()).state;
  const ptyId = runId(asked);
  const stopped = poll(reduce(reduce(asked, { type: 'stop', ptyId }).state, { type: 'exit', ptyId }).state).state;
  assert.deepEqual([live(stopped)?.stopped, live(stopped)?.wait, live(stopped)?.handoffPending], [true, undefined, undefined]);
  const again = reduce(stopped, { type: 'start', itemId: ID }).state;
  assert.ok(live(again)?.wait && live(again)?.approval, 'the approval is asked again');
});

test('a crash stops the task, a failed spawn leaves its error, and neither keeps the handoff (#1191)', () => {
  const asked = approve(waiting()).state;
  const crashed = reduce(asked, { type: 'exit', ptyId: runId(asked) }).state;
  assert.deepEqual([live(crashed)?.stopped, live(crashed)?.handoffPending], [true, undefined]);
  const failed = poll(reduce(asked, { type: 'spawnFailed', ptyId: runId(asked), message: 'boom' }).state).state;
  assert.deepEqual([live(failed)?.error?.includes('boom'), live(failed)?.handoffPending, live(failed)?.wait], [true, undefined, undefined]);
});

test('a block and a Quit leave the task unstopped, so the wait starts over by itself (#1191)', () => {
  const asked = approve(waiting()).state;
  const ptyId = runId(asked);
  const blocked = poll(reduce(reduce(asked, { type: 'stop', ptyId, block: true }).state, { type: 'exit', ptyId }).state).state;
  assert.deepEqual([live(blocked)?.wait?.passed, live(blocked)?.blockedSession, live(blocked)?.handoffPending], [[], undefined, undefined]);
  const booted = poll(reduce(reduce(asked, { type: 'quit' }).state, { type: 'boot' }).state).state;
  assert.deepEqual([live(booted)?.wait?.passed, live(booted)?.approval !== undefined, live(booted)?.handoffPending], [[], true, undefined]);
});

test('moving the task away drops a handoff still queued (#1191)', () => {
  const off = reduce(waiting(), { type: 'setAuto', taskId: ID, auto: false }).state;
  const moved = reduce(approve(off).state, { type: 'moveToStage', taskId: ID, stage: 'Build' }).state;
  assert.deepEqual([moved.tasks[0].stage, live(moved)?.handoffPending, live(moved)?.handover], ['Build', undefined, undefined]);
});
