// A workspace's proposal for the page's tests (#1410): the session that reads the repository, and what it saved.
import { localActivityId } from '../../src/activities';
import { initialState } from '../../src/orchestrator';
import type { ProposalAsked, ProposalSummary, Session, State, Status, Worker } from '../../src/types';
import { localPairOf } from '../fixtures/work';

export const SESSION_ID = '750fe5b0-0000-4000-8000-000000000000';
const AT = '2027-01-01T10:00:00.000Z';
const SESSION = { runId: 'r1', activityId: localActivityId('hive'), agent: 'claude', sessionId: SESSION_ID } as const;

export const ASKED: ProposalAsked = { at: AT, session: SESSION };
export const READY: NonNullable<ProposalSummary['proposal']> = { id: 'p1', at: AT, session: SESSION, left: 9, applied: 0, kinds: ['setup', 'variable', 'command'] };
export const KEPT: Session = { id: SESSION_ID, startedAt: AT, stages: [], lastUsedAt: AT, agent: 'claude' };
export const worker = (status: Status = 'working'): Worker => ({ id: 'w1', runId: 'r1', activityId: SESSION.activityId, status, sessionId: SESSION_ID, startedAt: AT, freeSession: true });

/** A Hive with the workspace hive, whose local activity holds the sessions. */
export function hiveState(workers: Worker[] = [], sessions: Session[] = []): State {
  const { activity, record } = localPairOf('hive', sessions);
  return { ...initialState(0), workspaces: ['hive'], workers, activities: [activity], activityRecords: [record] };
}
