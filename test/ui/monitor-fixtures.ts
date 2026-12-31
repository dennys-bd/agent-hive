// The monitor sidebar's activities (#969): in hive the local one, #1 working and #2 asleep with a kept session; in site the local one and #3,
// whose worktree alone keeps it listed.
import { activitiesOf } from '@/lib/activities';
import type { Session, Worker } from '../../src/types.js';
import { activityIdOf, localPairs, type WithWork, withPointedWork } from '../fixtures/work.js';

const AT = '2026-12-30T10:00:00.000Z';
const WORKSPACES = ['hive', 'site'];
const task = (n: number, workspace: string, work: Partial<WithWork> = {}): WithWork => ({
  item: { itemId: `I${n}`, id: String(n), title: `Task ${n}`, body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true, workspace, ...work,
});
const TASKS: WithWork[] = [task(1, 'hive'), task(2, 'hive', { worktree: '/w/2' }), task(3, 'site', { worktree: '/w/3' })];
const WORKERS: Worker[] = [{ id: 's1', status: 'working', activityId: activityIdOf('I1'), runId: 'W-s1' }];
const KEPT: Session = { id: '11111111-0000-4000-8000-000000000001', startedAt: AT, stages: ['dev'], agent: 'claude', lastUsedAt: AT };
const locals = localPairs(WORKSPACES);

export const MONITOR_WORK = withPointedWork({
  tasks: TASKS, workers: WORKERS, terminals: [], workspaces: WORKSPACES, activities: locals.activities,
  activityRecords: [...locals.activityRecords, { id: activityIdOf('I2'), taskIds: ['I2'], sessions: [KEPT] }],
});
export const MONITOR_ACTIVITIES = activitiesOf(MONITOR_WORK);
