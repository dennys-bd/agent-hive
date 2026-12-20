import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as runs from '../src/task-runs.js';
import { namedRun, runIdentity } from '../src/task-runs.js';
import type { Activity, LaunchPick, Session, Stage, State, Task, Terminal, Worker } from '../src/types.js';

const SPEC: Stage = { name: 'spec', from: { board: ['Backlog'] }, prompt: '/hive:spec {url}' };
const DEV: Stage = { name: 'dev', from: { board: ['Ready'] }, prompt: '/hive:build {url}', session: 'continue' };
const AT = '2026-09-25T10:00:00.000Z';
const session = (id: string, stages: string[]): Session => ({ id, startedAt: AT, stages, agent: 'claude', lastUsedAt: AT });
// A task with its activity's fields and its record's sessions, as one fixture
interface Fixture { task: Task; activity: Activity; sessions: Session[] }
const task = (stage: string, { sessions = [], ...work }: { workerId?: string; sessionId?: string; sessions?: Session[] }): Fixture => ({
  task: { item: { itemId: 'board:1', id: '1', title: 'T', body: '', url: '' }, stage, boardColumn: '', auto: true },
  activity: { id: 'a-1', kind: 'task', workspace: 'hive', slug: 'hive-1-t', ...work }, sessions,
});
const liveRuns = ({ task, activity, sessions }: Fixture, state: Pick<State, 'workers' | 'terminals'> & Partial<Pick<State, 'stages'>>) =>
  runs.liveRuns(task, { ...state, activities: [activity], activityRecords: [{ id: 'a-1', taskIds: ['board:1'], sessions }] });

// #1267: a run is named by its specialized agent
const A1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const tddStages: Stage[] = [{ ...SPEC, specializedAgent: 'hive:planner' }, { ...DEV, specializedAgent: 'hive:tdd' }];
const stageWorker = (extra: Partial<Worker> = {}): Worker => ({ id: 's1', status: 'working', runId: 'W1', activityId: 'a-1', agent: 'claude', stage: 'dev', ...extra });
const launched = (id: string, launch?: LaunchPick): Session => ({ ...session(id, ['dev']), ...(launch === undefined ? {} : { launch }) });
const typeOf = (c: Fixture, worker: Worker, stages: Stage[] = tddStages) => {
  const [run] = liveRuns(c, { workers: [worker], terminals: [], stages });
  return [run?.label, run?.identity?.specializedAgent];
};

test('a stage run takes its kept session\'s specialized agent, and run.launch still holds only the manual picks (#1267)', () => {
  const c = task('dev', { workerId: 's1', sessionId: A1, sessions: [launched(A1, { specializedAgent: 'hive:tdd' })] });
  const [run] = liveRuns(c, { workers: [stageWorker()], terminals: [], stages: tddStages });
  assert.deepEqual(run, { ptyId: 'W1', label: 'tdd · aaaaaaaa', kind: 'stage', agent: 'claude', session: 'aaaaaaaa', identity: { agent: 'claude', specializedAgent: 'hive:tdd', id: A1 } });
  const [picked] = liveRuns(c, { workers: [stageWorker({ launch: { model: 'opus' } })], terminals: [], stages: tddStages });
  assert.deepEqual(picked?.launch, { model: 'opus' });
});

test('a manual pick wins over the stage\'s agent (#1267)', () => {
  const worker = stageWorker({ agent: 'codex', launch: { specializedAgent: 'hive:designer' } });
  assert.deepEqual(typeOf(task('dev', { workerId: 's1' }), worker), ['designer', 'hive:designer'], 'before its session is known');
  assert.deepEqual(typeOf(task('dev', { workerId: 's1', sessionId: A1 }), worker), ['designer · aaaaaaaa', 'hive:designer'], 'its session not kept yet');
});

test('a session keeps its type when it resumes or goes on in place in a stage with another agent, or none (#1267)', () => {
  const c = task('dev', { workerId: 's1', sessionId: A1, sessions: [launched(A1, { specializedAgent: 'hive:planner' })] });
  assert.deepEqual(typeOf(c, stageWorker()), ['planner · aaaaaaaa', 'hive:planner'], 'the stage names hive:tdd');
  assert.deepEqual(typeOf(c, stageWorker(), [SPEC, DEV]), ['planner · aaaaaaaa', 'hive:planner'], 'the stage names none');
  const plain = task('dev', { workerId: 's1', sessionId: A1, sessions: [launched(A1)] });
  assert.deepEqual(typeOf(plain, stageWorker()), ['claude · aaaaaaaa', undefined], 'a plain session that went on into a stage with an agent');
});

test('a Codex stage run has its stage\'s agent before its first SessionStart and the same after; without stages it waits for its session (#1267)', () => {
  const codex = stageWorker({ agent: 'codex' });
  assert.deepEqual(typeOf(task('dev', { workerId: 's1' }), codex), ['tdd', 'hive:tdd']);
  const kept = { ...launched(A1, { specializedAgent: 'hive:tdd' }), agent: 'codex' as const };
  assert.deepEqual(typeOf(task('dev', { workerId: 's1', sessions: [kept] }), { ...codex, sessionId: A1 }), ['tdd · aaaaaaaa', 'hive:tdd']);
  const [bare] = liveRuns(task('dev', { workerId: 's1' }), { workers: [codex], terminals: [] });
  assert.equal(bare?.label, 'codex');
});

test('a terminal running a captured session names its type and stays a terminal with no agent (#1267)', () => {
  const c = task('dev', { sessions: [launched(A1, { specializedAgent: 'hive:designer' })] });
  const terminals: Terminal[] = [{ terminalId: 'T1', activityId: 'a-1', startedAt: AT, cwd: '/repo' }];
  const worker: Worker = { id: 'W1', status: 'working', activityId: 'a-1', freeSession: true, runId: 'W1', terminalId: 'T1', agent: 'claude', sessionId: A1 };
  const terminal = liveRuns(c, { workers: [worker], terminals }).find((r) => r.kind === 'terminal');
  assert.deepEqual(terminal, { ptyId: 'T1', label: 'designer · aaaaaaaa', kind: 'terminal', identity: { agent: 'claude', specializedAgent: 'hive:designer', id: A1 } });
});

test('runIdentity reads a run\'s identity, and a literal without one by its agent and session (#1267)', () => {
  assert.deepEqual(runIdentity(namedRun('W1', A1, [], 'session', 'codex')), { agent: 'codex', id: A1 });
  assert.deepEqual(runIdentity({ ptyId: 'W1', label: 'x', kind: 'session', agent: 'codex', session: 'fix login' }), { agent: 'codex', name: 'fix login' });
});
