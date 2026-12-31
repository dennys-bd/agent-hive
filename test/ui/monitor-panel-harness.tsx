import type { LiveRun } from '../../src/task-runs';
import type { Session } from '../../src/types';
import type { KeptTerminal, LocalActivity, TaskActivity } from '@/lib/activities';
import { localPairOf, taskPairOf } from '../fixtures/work';

// What the tests of a monitor's panel share (#964): activities as activitiesOf derives them, by literal
export const S1 = '11111111-0000-4000-8000-000000000001';
export const S2 = '22222222-0000-4000-8000-000000000002';

export const sessionOf = (id: string, lastUsedAt = '2026-07-05T09:00:00.000Z', extra: Partial<Session> = {}): Session =>
  ({ id, startedAt: lastUsedAt, stages: ['dev'], lastUsedAt, agent: 'claude', ...extra });
export const runOf = (ptyId: string, extra: Partial<LiveRun> = {}): LiveRun => ({ ptyId, label: 'Claude', kind: 'session', agent: 'claude', ...extra });
export const terminalOf = (terminalId: string, extra: Partial<KeptTerminal> = {}): KeptTerminal => ({ terminalId, label: 'Terminal', asleep: false, ...extra });

export const taskOf = (itemId: string, over: Partial<TaskActivity> = {}): TaskActivity => ({
  kind: 'task', ...taskPairOf(itemId),
  task: { item: { itemId, id: itemId.slice(1), title: `Task ${itemId.slice(1)}`, body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true },
  runs: [], sessions: [], status: 'working', worker: false, ...over,
});

/** A task with one live session. */
export function liveTask(itemId: string, ptyId: string, id: string): TaskActivity {
  const run = runOf(ptyId);
  return taskOf(itemId, { runs: [run], sessions: [{ session: sessionOf(id), run, status: 'working' }] });
}

/** The same asleep, with its last run's pty when that is still known. */
export const asleepTask = (itemId: string, id: string, ptyId?: string): TaskActivity => taskOf(itemId, {
  sessions: [{ session: sessionOf(id), status: 'empty' }], slept: ptyId === undefined ? [] : [{ run: runOf(ptyId), sessionId: id }], status: 'empty', sleeping: true,
});

export const localOf = (over: Partial<LocalActivity> = {}, sessions: Session[] = []): LocalActivity =>
  ({ kind: 'local', ...localPairOf('hive', sessions), workspace: 'hive', runs: [], sessions: [], kept: [], ...over });
