import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localActivityId } from '../src/activities.js';
import type { ProposalAsked, ProposalSession, ProposalSummary, Session, Worker } from '../src/types.js';
import { askedSession, proposalSession, rowState, type SessionsOf, sessionWho } from '../src/ui/lib/proposal-session.js';
import { localPairOf, taskPairOf } from './fixtures/work.js';

// Where the session of an ask, or of a proposal, is now (#1410)
const LOCAL = localActivityId('hive');
const AT = '2027-01-01T10:00:00.000Z';
const ID = '750fe5b0-0000-4000-8000-000000000000';
const OTHER = '11111111-0000-4000-8000-000000000000';
const BY: ProposalSession = { runId: 'r1', activityId: LOCAL, agent: 'claude', sessionId: ID };
const { sessionId: _none, ...LATE } = BY; // an agent whose id comes with its first hook
const asked = (session: ProposalSession = BY): ProposalAsked => ({ at: AT, session });
const kept = (id: string, rest: Partial<Session> = {}): Session => ({ id, startedAt: AT, stages: [], lastUsedAt: AT, agent: 'claude', ...rest });
const worker = (rest: Partial<Worker> = {}): Worker => ({ id: 'w1', runId: 'r1', activityId: LOCAL, status: 'working', sessionId: ID, startedAt: AT, ...rest });
function stateOf(workers: Worker[], sessions: Session[]): SessionsOf {
  const { activity, record } = localPairOf('hive', sessions);
  return { workers, activities: [activity], activityRecords: [record] };
}

test('a live asked session is waiting only on that status, and reading on any other (#1410)', () => {
  for (const [status, expected] of [['working', 'reading'], ['backoff', 'reading'], ['waiting', 'waiting']] as const) {
    assert.equal(askedSession(stateOf([worker({ status })], [kept(ID)]), asked()).status, expected, status);
  }
});

test('an asked session is found by its start when its id came late or a clear replaced it, and under another run once resumed (#1410)', () => {
  const resumed = worker({ runId: 'r2', sessionId: OTHER });
  assert.deepEqual(askedSession(stateOf([resumed], [kept(OTHER)]), asked()), { status: 'reading', worker: resumed });
  assert.deepEqual(askedSession(stateOf([], [kept(OTHER)]), asked(LATE)), { status: 'ended', sessionId: OTHER });
  const byId = kept(ID, { startedAt: '2027-01-01T11:00:00.000Z' });
  assert.deepEqual(askedSession(stateOf([], [byId]), asked()), { status: 'ended', sessionId: ID });
});

test('one that ended before it was kept, or whose run slot is empty, has nothing to resume (#1410)', () => {
  assert.deepEqual(askedSession(stateOf([worker({ status: 'empty' })], []), asked(LATE)), { status: 'ended' });
  assert.equal(proposalSession(stateOf([], []), BY, AT), undefined);
});

test('a proposal\'s session may be a task\'s; with its activity gone there is none to open (#1410)', () => {
  const { activity, record } = taskPairOf('I1', {}, { sessions: [kept(ID)] });
  const by: ProposalSession = { ...BY, activityId: activity.id };
  assert.deepEqual(proposalSession({ workers: [], activities: [activity], activityRecords: [record] }, by), { activityId: activity.id, runId: 'r1', sessionId: ID });
  assert.equal(proposalSession({ workers: [], activities: [], activityRecords: [record] }, by), undefined);
});

test('a live session with no id yet can be opened by its run (#1410)', () => {
  const { sessionId: _id, ...starting } = worker();
  assert.deepEqual(proposalSession(stateOf([starting], []), LATE, AT), { activityId: LOCAL, runId: 'r1' });
});

test('who a session is: its agent and the id it has now, its title when it has one, the stored id once it is gone (#1410)', () => {
  assert.equal(sessionWho(stateOf([], [kept(OTHER)]), BY, AT), 'claude 11111111');
  assert.equal(sessionWho(stateOf([], [kept(ID, { name: 'setup of hive' })]), BY), 'claude setup of hive');
  assert.equal(sessionWho({ workers: [], activities: [], activityRecords: [] }, BY), 'claude 750fe5b0');
  assert.equal(sessionWho(stateOf([], []), LATE), 'claude');
});

test('a proposal comes before an ask, an ask before an offer (#1410)', () => {
  const proposal: ProposalSummary['proposal'] = { id: 'p1', at: AT, session: BY, left: 1, applied: 0, kinds: ['setup'] };
  const ended = { status: 'ended' } as const;
  assert.equal(rowState({ workspace: 'hive', proposal }, ended, true), 'ready');
  assert.equal(rowState({ workspace: 'hive' }, ended, true), 'ended');
  assert.equal(rowState({ workspace: 'hive' }, undefined, true), 'offer');
  assert.equal(rowState({ workspace: 'hive' }, undefined, false), 'quiet');
});
