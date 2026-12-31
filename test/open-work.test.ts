import { test } from 'node:test';
import assert from 'node:assert/strict';
import { holdsShutdown, hasOpenWork, isOpenWork, stoppedByQuit } from '../src/open-work.js';
import { initialState, reduce } from '../src/orchestrator.js';
import type { Activity, ExperimentStatus, State, Task, Terminal, WaitCondition, Worker } from '../src/types.js';
import { experiment } from './benchmark/fixtures.js';
import type { LegacyStage } from '../src/config-migrate.js';
import { chained } from './fakes.js';
import { activityIdOf, withLocal, withWork } from './fixtures/work.js';

const AT = '2026-12-15T10:00:00.000Z';
const ACTIVITY = activityIdOf('I1');
const task: Task = { item: { itemId: 'I1', source: 'board', id: '1', title: 'Fix login', body: '', url: 'https://github.com/o/r/issues/1' }, stage: 'dev', boardColumn: 'Ready', auto: true };
const worker = (id: string, extra: Partial<Worker> = {}): Worker => ({ id, status: 'working', runId: `run-${id}`, activityId: ACTIVITY, ...extra });
const terminal = (id: string, extra: Partial<Terminal> = {}): Terminal => ({ terminalId: id, activityId: ACTIVITY, startedAt: AT, cwd: '/repo', ...extra });
// Red, so a reduce over these states starts nothing of its own
const stateOf = (patch: Partial<State> = {}, work: Partial<Activity> = {}): State =>
  withWork({ ...initialState(0), signal: 'red', workspaces: ['hive'], tasks: [task], ...patch }, 'I1', work);
const never = (): boolean => false;
const quit = (state: State) => stoppedByQuit(state, never).groups;
const holds = (state: State) => holdsShutdown(state).groups;

// A commands or evaluate run holds a worker with no run id and no activity (stage-commands.ts' heldStart)
const HELD: Worker = { id: 'h', status: 'working', stage: 'checks' };
const COMMANDS: Partial<Activity> = { commands: { stage: 'checks', at: 0, ptyId: 'p1', runId: 'p1', failed: [], workerId: 'h', started: [] } };
const EVALUATE: Partial<Activity> = { evaluate: { stage: 'checks', runId: 'e1', workerId: 'h', startedAt: AT, phase: 'reviewing' } };
// A wait's conditions are read off its stage, so each fixture comes with the stages that name them
const waitStage = (name: string, conditions: WaitCondition[]): LegacyStage => ({ name, from: { board: [name] }, action: 'wait', conditions, ciChecks: 'all', rerunOnce: false });
const waiting = (conditions: WaitCondition[], passed: WaitCondition[] = []): { state: State } => ({
  state: stateOf({ ...chained([waitStage('w', conditions)]) }, { wait: { stage: 'w', since: AT, passed } }),
});
const CI: Partial<Activity> = { ci: { stage: 'ci', since: AT, reran: [] }, wait: { stage: 'ci', since: AT, passed: [] } };
const WAIT: Partial<Activity> = { wait: { stage: 'review', since: AT, passed: [] } };
const MERGING: Partial<Activity> = { approval: { since: AT, merge: { state: 'running', prs: [{ url: 'https://github.com/o/r/pull/7', method: 'squash', head: 'a'.repeat(40), state: 'checks' }] } } };
const REFUSED: Partial<Activity> = { approval: { since: AT, merge: { ...MERGING.approval!.merge!, state: 'refused' } } };
const CI_STAGES = chained([waitStage('ci', ['ci']), waitStage('review', ['approval'])]);

test('a task\'s stage run, free session, terminal and command are one group, and a local activity\'s is titled by its workspace (#1201)', () => {
  const local = withLocal(stateOf({
    workers: [worker('a', { stage: 'spec' }), worker('b', { freeSession: true }), worker('c', { activityId: 'local:hive', freeSession: true })],
    terminals: [terminal('t1'), terminal('t2', { command: 'test' })],
  }), 'hive');
  assert.deepEqual(quit(local), [
    { title: '#1 Fix login', items: [{ kind: 'stage', name: 'spec' }, { kind: 'session' }, { kind: 'terminal' }, { kind: 'command', name: 'test' }] },
    { title: 'hive', items: [{ kind: 'session' }] },
  ]);
});

test('a stage run whose worker names no stage takes its task\'s, and has no name when neither has one (#1201)', () => {
  assert.deepEqual(quit(stateOf({ workers: [worker('a')] }))[0].items, [{ kind: 'stage', name: 'dev' }]);
  const { stage: _stage, ...outside } = task;
  assert.deepEqual(quit(stateOf({ tasks: [outside], workers: [worker('a')] }))[0].items, [{ kind: 'stage' }]);
});

test('a session captured in a terminal is one line, and a sleeping terminal is none (#1201)', () => {
  const state = stateOf({ workers: [worker('a', { freeSession: true, terminalId: 't1' })], terminals: [terminal('t1'), terminal('t2', { asleep: true })] });
  assert.deepEqual(quit(state), [{ title: '#1 Fix login', items: [{ kind: 'session' }] }]);
});

test('a commands stage and an evaluate stage are one line each in both lists, not two with the worker they hold (#1201)', () => {
  for (const work of [COMMANDS, EVALUATE]) {
    const state = stateOf({ workers: [HELD] }, work);
    const expected = [{ title: '#1 Fix login', items: [{ kind: 'stage', name: 'checks' }] }];
    assert.deepEqual([quit(state), holds(state)], [expected, expected]);
  }
});

test('a wait holds the shutdown only while its ci is pending, and survives a quit either way; a terminal is the reverse (#1201, #1230)', () => {
  const ci = stateOf(CI_STAGES, CI);
  assert.deepEqual([quit(ci), holds(ci)], [[], [{ title: '#1 Fix login', items: [{ kind: 'stage', name: 'ci' }] }]]);
  const approval = stateOf(CI_STAGES, WAIT);
  assert.deepEqual([quit(approval), holds(approval)], [[], []]);
  for (const condition of ['reviews', 'merge', 'approval'] as const) assert.deepEqual([quit(waiting([condition]).state), holds(waiting([condition]).state)], [[], []], condition);
  const both = waiting(['approval', 'ci']).state;
  assert.deepEqual(holds(both), [{ title: '#1 Fix login', items: [{ kind: 'stage', name: 'w' }] }], 'ci pending beside approval holds');
  assert.deepEqual(holds(waiting(['approval', 'ci'], ['ci']).state), [], 'ci passed: only approval is left');
  const shell = stateOf({ terminals: [terminal('t1')] });
  assert.deepEqual([quit(shell), holds(shell)], [[{ title: '#1 Fix login', items: [{ kind: 'terminal' }] }], []]);
});

test('an approval\'s running merge holds the shutdown under its task\'s stage and survives a quit; a refused one holds nothing (#1240)', () => {
  const merging = stateOf({}, MERGING);
  assert.deepEqual([quit(merging), holds(merging)], [[], [{ title: '#1 Fix login', items: [{ kind: 'stage', name: 'dev' }] }]]);
  assert.deepEqual(holds(stateOf({}, REFUSED)), []);
});

test('Quit names the experiments isInterrupted accepts, the shutdown the running and sleeping ones (#1201)', () => {
  const state = stateOf({ benchmark: { experiments: (['draft', 'running', 'sleeping', 'done', 'cancelled'] as const).map((status) => experiment({ id: status, name: status, status })) } });
  assert.deepEqual(stoppedByQuit(state, (e) => e.id === 'done').experiments, ['done']);
  assert.deepEqual(holdsShutdown(state).experiments, ['running', 'sleeping']);
});

test('work whose task or activity is gone still has a line (#1201)', () => {
  assert.deepEqual(quit(stateOf({ tasks: [], workers: [worker('a', { stage: 'dev' })] })), [{ title: 'hive', items: [{ kind: 'stage', name: 'dev' }] }], 'no task: the workspace');
  const lost = { ...stateOf({ workers: [worker('a'), worker('b', { stage: 'dev' })], terminals: [terminal('t1')] }), activities: [] };
  assert.deepEqual(quit(lost).map((g) => g.title), ['a', 'dev', 't1'], 'no activity: the stage, else the id');
});

test('the shutdown\'s list is empty exactly when an armed tick shuts the computer down (#1201, #233)', () => {
  const withStatus = (status: ExperimentStatus): State => stateOf({ benchmark: { experiments: [experiment({ status })] } });
  const states: Record<string, State> = {
    idle: stateOf(), 'an empty worker': stateOf({ workers: [{ id: 'a', status: 'empty' }] }), 'a terminal': stateOf({ terminals: [terminal('t1')] }),
    'a stage run': stateOf({ workers: [worker('a')] }), 'a free session': stateOf({ workers: [worker('a', { freeSession: true })] }),
    'a commands stage': stateOf({ workers: [HELD] }, COMMANDS), 'an evaluate stage': stateOf({ workers: [HELD] }, EVALUATE),
    'a wait checking ci': stateOf(CI_STAGES, CI), 'a wait on approval': stateOf(CI_STAGES, WAIT), 'a wait on ci and approval': waiting(['approval', 'ci']).state,
    'an approval merging': stateOf({}, MERGING), 'an approval\'s merge refused': stateOf({}, REFUSED),
    'the same with ci passed': waiting(['approval', 'ci'], ['ci']).state,
    'a draft': withStatus('draft'), 'a running experiment': withStatus('running'), 'a sleeping one': withStatus('sleeping'), 'a done one': withStatus('done'),
  };
  for (const [name, state] of Object.entries(states)) {
    const { effects } = reduce({ ...state, shutdown: { armedAt: new Date().toISOString() } }, { type: 'tick' });
    assert.equal(hasOpenWork(holdsShutdown(state)), !effects.some((e) => e.type === 'shutdown'), name);
  }
});

test('isOpenWork refuses a missing list, an unknown kind and a title that is not text (#1201)', () => {
  const group = { title: '#1 Fix login', items: [{ kind: 'stage', name: 'dev' }, { kind: 'session' }] };
  assert.equal(isOpenWork({ groups: [group], experiments: ['Skills'] }), true);
  for (const bad of [
    undefined, null, [], { groups: [group] }, { experiments: [] }, { groups: [], experiments: [1] }, { groups: [{ ...group, title: 7 }], experiments: [] },
    { groups: [{ ...group, items: [{ kind: 'robot' }] }], experiments: [] }, { groups: [{ ...group, items: [{ kind: 'stage', name: 7 }] }], experiments: [] },
  ]) assert.equal(isOpenWork(bad), false, JSON.stringify(bad));
});

test('a live typed run is listed by its line (#972)', () => {
  assert.deepEqual(quit(stateOf({ terminals: [terminal('t1', { line: 'pnpm lint' })] })), [{ title: '#1 Fix login', items: [{ kind: 'command', name: 'pnpm lint' }] }]);
});
