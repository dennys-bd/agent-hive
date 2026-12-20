// .tsx without JSX: vitest.config.ts only picks test/ui/**/*.test.tsx
import { expect, test } from 'vitest';
import { answerableActivity, isPrOpen, semaphoreWait, taskState } from '@/lib/task-state';
import type { Activity, PrState, SemaphoreState, Stage, Task, WaitCondition, Worker } from '../../src/types';
import { activityIdOf, taskPairOf } from '../fixtures/work';

const T0 = '2026-10-01T10:00:00.000Z';
const TASK: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'review', boardColumn: '', auto: true };
const run = (status: Worker['status'], n = 1): Worker => ({ id: `s${n}`, status, activityId: activityIdOf('I1'), runId: `W${n}` });
// The task's live activity and its record (#629): the approval is the activity's, the PRs the record's
// No stage by default: the task's stage is unknown, so it is never queued and the review rules read as before #15
const stateOf = (workers: Worker[], { approval = false, prs = [], stages = [], live = {} }: { approval?: boolean; prs?: PrState[]; stages?: Stage[]; live?: Partial<Activity> } = {}) => {
  const made = { prs: prs.map((state, i) => ({ url: `https://github.com/o/r/pull/${i + 1}`, state })) };
  const { activity, record } = taskPairOf('I1', { ...(approval ? { approval: { since: T0 } } : {}), ...live }, made);
  return { workers, activities: [activity], activityRecords: [record], stages };
};

const waits = (...conditions: WaitCondition[]): Stage[] => [{ name: 'review', from: {}, action: 'wait', conditions }];
const held = (...passed: WaitCondition[]): Partial<Activity> => ({ wait: { stage: 'review', since: T0, passed } });

test('an idle task with an open PR has no status, only an open PR; an approval under one is the user\'s, a held run or not (#663, #1268)', () => {
  const idle = stateOf([], { prs: ['open'] });
  expect([taskState(TASK, idle), isPrOpen(TASK, idle)]).toEqual(['empty', true]);
  for (const workers of [[], [run('approval')]]) {
    const awaiting = stateOf(workers, { approval: true, prs: ['merged', 'open'] });
    expect([taskState(TASK, awaiting), isPrOpen(TASK, awaiting)]).toEqual(['approval', false]);
  }
  expect(isPrOpen(TASK, stateOf([], { prs: ['merged', 'closed'] }))).toBe(false);
  expect(isPrOpen(TASK, stateOf([run('working')], { prs: ['open'] }))).toBe(false);
});

test('with no session at work and no open PR, an awaiting approval is approval, a held run or not; a merged or closed PR alone is empty (#663)', () => {
  expect(taskState(TASK, stateOf([], { approval: true }))).toBe('approval');
  expect(taskState(TASK, stateOf([run('approval')], { approval: true, prs: ['closed'] }))).toBe('approval');
  expect(taskState(TASK, stateOf([], { prs: ['merged', 'closed'] }))).toBe('empty');
  expect(taskState(TASK, stateOf([]))).toBe('empty');
});

test('a session working or waiting wins over review and approval, the most urgent of them (#663)', () => {
  expect(taskState(TASK, stateOf([run('working')], { prs: ['open'] }))).toBe('working');
  expect(taskState(TASK, stateOf([run('waiting')], { approval: true }))).toBe('waiting');
  expect(taskState(TASK, stateOf([run('working'), run('waiting', 2), run('approval', 3)], { approval: true, prs: ['open'] }))).toBe('waiting');
});

test('answerableActivity: the live activity while it carries an approval and no session of the task is live, its status approval; undefined while a session works, waits or backs off, and without an approval (#829)', () => {
  const answerable = (workers: Worker[], extra: { approval?: boolean; prs?: PrState[] } = {}): boolean => answerableActivity(TASK, stateOf(workers, extra)) !== undefined;
  expect(answerableActivity(TASK, stateOf([], { approval: true }))?.id).toBe(activityIdOf('I1'));
  expect(answerable([run('approval')], { approval: true })).toBe(true); // a held run is idle until approve or feedback (#268)
  expect(answerable([], { approval: true, prs: ['open'] })).toBe(true); // approval: nothing runs, the stage's approval is still the user's
  expect(answerable([run('working')], { approval: true })).toBe(false);
  expect(answerable([run('waiting')], { approval: true })).toBe(false); // the user answers in the waiting session
  expect(answerable([run('backoff')], { approval: true })).toBe(false); // a run waiting out an API error still holds its run (#805)
  expect(answerable([])).toBe(false);
  expect(answerable([], { prs: ['open'] })).toBe(false);
});

test('a task with no live activity and no session at work is new; under a deleted activity\'s open PR it is not (#727, #1268)', () => {
  expect(taskState(TASK, { workers: [], activities: [], activityRecords: [], stages: [] })).toBe('new');
  const kept = { workers: [], activities: [], stages: [], activityRecords: [{ id: 'old', taskIds: ['I1'], sessions: [], prs: [{ url: 'https://github.com/o/r/pull/1', state: 'open' as const }] }] };
  expect([taskState(TASK, kept), isPrOpen(TASK, kept)]).toEqual(['empty', true]);
  expect(taskState(TASK, stateOf([]))).toBe('empty'); // a live activity, nothing at work: stopped, not new
});

const RUNS: Stage = { name: 'review', from: {}, prompt: 'p' };
const SHOWN: Stage = { name: 'review', from: {} };

test('a commands stage in flight is working, its open PR or not (#15)', () => {
  const commands: Partial<Activity> = { commands: { stage: 'review', at: 0, ptyId: 'p1', runId: 'p1', failed: [], workerId: 's1', started: [] } };
  expect(taskState(TASK, stateOf([], { prs: ['open'], live: commands, stages: [SHOWN] }))).toBe('working');
});

test('a task queued to run waits for its turn, so its open PR says nothing; out of the queue it does (#15, #1268)', () => {
  const read = (task: Task, state: Parameters<typeof taskState>[1]) => [taskState(task, state), isPrOpen(task, state)];
  expect(read(TASK, stateOf([], { prs: ['open'], stages: [RUNS] }))).toEqual(['empty', false]);
  expect(read(TASK, { workers: [], activities: [], activityRecords: stateOf([], { prs: ['open'] }).activityRecords, stages: [RUNS] })).toEqual(['empty', false]);
  expect(read(TASK, stateOf([], { prs: ['open'], stages: [SHOWN] }))).toEqual(['empty', true]); // a stage with nothing to run
  expect(read({ ...TASK, auto: false }, stateOf([], { prs: ['open'], stages: [RUNS] }))).toEqual(['empty', true]); // auto off: no worker takes it
  expect(read(TASK, stateOf([], { prs: ['open'], stages: [RUNS], live: { stopped: true } }))).toEqual(['empty', true]);
  expect(read(TASK, stateOf([], { approval: true, prs: ['open'], stages: [RUNS] }))).toEqual(['approval', false]);
});

test('a task outside the flow reads its status from its activity as any task does (#566)', () => {
  const { stage: _stage, ...outside } = TASK;
  expect(taskState(outside, { workers: [], activities: [], activityRecords: [] })).toBe('new');
  expect(taskState(outside, stateOf([]))).toBe('empty');
  expect(taskState(outside, stateOf([run('working')]))).toBe('working');
  const idle = stateOf([], { prs: ['open'] });
  expect([taskState(outside, idle), isPrOpen(outside, idle)]).toEqual(['empty', true]);
});

// #805: a worker whose pty stands in a Command Semaphore's line
const sem = (line: SemaphoreState['line'], runs: string[] = []): SemaphoreState => ({ runs, line });
const withSems = (workers: Worker[], semaphores: Record<string, SemaphoreState>) => ({ ...stateOf(workers), semaphores });

test('semaphoreWait: undefined with no place; the place on a semaphore; a turn beats a lower place; a captured session reads its terminal pty (#805)', () => {
  expect(semaphoreWait(TASK, withSems([run('working')], {}))).toBeUndefined();
  expect(semaphoreWait(TASK, stateOf([run('working')]))).toBeUndefined(); // no semaphores in the input
  expect(semaphoreWait(TASK, withSems([run('working')], { memory: sem([{ ptyId: 'other', place: 1 }]) }))).toBeUndefined();
  expect(semaphoreWait(TASK, withSems([run('working')], { memory: sem([{ ptyId: 's1', place: 2 }]) }))).toEqual({ semaphore: 'memory', ptyId: 's1', place: 2 });
  const turn = { ptyId: 's2', place: 0, turnUntil: '2026-10-01T10:02:00.000Z' };
  expect(semaphoreWait(TASK, withSems([run('working'), run('working', 2)], { memory: sem([{ ptyId: 's1', place: 1 }]), cpu: sem([turn]) })))
    .toEqual({ semaphore: 'cpu', ptyId: 's2', place: 0, turnUntil: turn.turnUntil });
  expect(semaphoreWait(TASK, withSems([run('working'), run('working', 2)], { a: sem([{ ptyId: 's1', place: 3 }]), b: sem([{ ptyId: 's2', place: 1 }]) }))?.semaphore).toBe('b');
  const captured: Worker = { ...run('working'), terminalId: 'T9' };
  expect(semaphoreWait(TASK, withSems([captured], { memory: sem([{ ptyId: 'T9', place: 1 }]) }))?.ptyId).toBe('T9');
});

test('a worker in a semaphore line reads backoff, but a question to the user still wins (#805)', () => {
  const line = { memory: sem([{ ptyId: 's1', place: 1 }]) };
  expect(taskState(TASK, withSems([run('working')], line))).toBe('backoff');
  expect(taskState(TASK, withSems([run('working')], {}))).toBe('working');
  expect(taskState(TASK, withSems([run('working'), run('waiting', 2)], line))).toBe('waiting');
});

test('a wait is the user\'s only once the approval is all it misses, with an open PR or not (#1181, #1228, #1268)', () => {
  for (const prs of [[], ['open'], ['merged']] as PrState[][]) {
    const alone = stateOf([], { approval: true, prs, stages: waits('approval'), live: held() });
    expect([taskState(TASK, alone), answerableActivity(TASK, alone)?.id, isPrOpen(TASK, alone)]).toEqual(['approval', activityIdOf('I1'), false]);
    const withCi = stateOf([], { approval: true, prs, stages: waits('approval', 'ci'), live: held() });
    expect([taskState(TASK, withCi), answerableActivity(TASK, withCi), isPrOpen(TASK, withCi)]).toEqual(['external', undefined, false]);
    expect(taskState(TASK, stateOf([], { approval: true, prs, stages: waits('approval', 'ci'), live: held('ci') }))).toBe('approval');
  }
});

test('a wait with no approval pending is external, open PR or not, its stage gone or every condition passed too; a live session wins (#1189, #1268)', () => {
  expect(taskState(TASK, stateOf([], { stages: waits('approval', 'ci'), live: held('approval') }))).toBe('external');
  expect(taskState(TASK, stateOf([], { prs: ['open'], stages: waits('approval', 'ci'), live: held('approval') }))).toBe('external');
  expect(taskState(TASK, stateOf([], { stages: waits('approval'), live: held('approval') }))).toBe('external');
  expect(taskState(TASK, stateOf([], { live: held() }))).toBe('external');
  expect(taskState(TASK, stateOf([run('waiting')], { stages: waits('ci'), live: held() }))).toBe('waiting');
});

test('while an approval merges the task is external and still answerable, to say how far it is; refused, it is the user\'s again, unless a condition pends (#1240, #1268)', () => {
  const merge = (state: 'running' | 'refused'): Partial<Activity> => ({ approval: { since: T0, merge: { state, prs: [] } } });
  const merging = stateOf([], { live: merge('running') });
  expect([taskState(TASK, merging), answerableActivity(TASK, merging)?.id]).toEqual(['external', activityIdOf('I1')]);
  expect(taskState(TASK, stateOf([], { live: merge('refused') }))).toBe('approval');
  const again = stateOf([], { stages: waits('approval', 'ci'), live: { ...merge('refused'), ...held() } });
  expect([taskState(TASK, again), answerableActivity(TASK, again)]).toEqual(['external', undefined]);
});
