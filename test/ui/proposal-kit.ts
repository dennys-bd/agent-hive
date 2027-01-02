// A workspace's proposal for the page's tests (#1410): the session that reads the repository, and what it saved.
import { localActivityId } from '../../src/activities';
import { initialState } from '../../src/orchestrator';
import { vi } from 'vitest';
import type { ProposalReview } from '@/hooks/use-proposal-review';
import type { ProposalAsked, ProposalSummary, Session, ShownItem, ShownProposal, State, Status, Worker } from '../../src/types';
import { localPairOf } from '../fixtures/work';

export const SESSION_ID = '750fe5b0-0000-4000-8000-000000000000';
const AT = '2027-01-01T10:00:00.000Z';
const SESSION = { runId: 'r1', activityId: localActivityId('hive'), agent: 'claude', sessionId: SESSION_ID } as const;

export const ASKED: ProposalAsked = { at: AT, session: SESSION };
export const READY: NonNullable<ProposalSummary['proposal']> = { id: 'p1', at: AT, session: SESSION, left: 9, applied: 0, kinds: ['setup', 'variable', 'command'] };
export const KEPT: Session = { id: SESSION_ID, startedAt: AT, stages: [], lastUsedAt: AT, agent: 'claude' };
export const worker = (status: Status = 'working'): Worker => ({ id: 'w1', runId: 'r1', activityId: SESSION.activityId, status, sessionId: SESSION_ID, startedAt: AT, freeSession: true });

/** A review as Settings holds it, for a component that takes one. */
export const reviewOf = (rest: Partial<ProposalReview> = {}): ProposalReview =>
  ({ isShown: false, hasFailedToRead: false, isBusy: false, ticked: new Set<string>(), toggle: vi.fn(), showNext: vi.fn(), retry: vi.fn(), apply: vi.fn(), discard: vi.fn(async () => undefined), ...rest });

const itemOf = (id: string, rest: object): ShownItem =>
  ({ id, reason: { text: `why ${id}`, source: 'session' }, applied: false, isOutOfDate: false, affects: [], ...rest }) as unknown as ShownItem;
export const SETUP = itemOf('setup', { kind: 'setup', value: 'RUN pnpm install' }); // "worktree setup"
export const TEST = itemOf('test', { kind: 'variable', name: 'testCommand', value: 'pnpm test', today: 'npm test', reason: { text: 'the lockfile is pnpm\'s', source: { file: 'package.json' } } });
export const OLD = itemOf('old', { kind: 'baseBranch', value: 'develop', was: 'main', today: 'next', isOutOfDate: true }); // "base branch"
export const BAD = itemOf('bad', { kind: 'nestedRepo', value: 'site', refusal: 'site is not a repository' }); // "nested repo"
export const WIDE = itemOf('wide', { kind: 'semaphore', name: 'memory', value: { limit: 2 }, today: { limit: 1 }, affects: [{ workspace: 'api', reach: { kind: 'commands', names: ['lint'] } }] });

export const shownOf = (items: ShownItem[], rest: Partial<ShownProposal> = {}): ShownProposal => ({ id: 'p1', at: AT, session: SESSION, items, ...rest });
/** What the list of all says of a proposal of the workspace hive. */
export const summaryOf = ({ id, at, session, items }: ShownProposal): ProposalSummary => {
  const pending = items.filter((item) => !item.applied);
  return { workspace: 'hive', proposal: { id, at, session, left: pending.length, applied: items.length - pending.length, kinds: [...new Set(pending.map((item) => item.kind))] } };
};

/** A Hive with the workspace hive, whose local activity holds the sessions. */
export function hiveState(workers: Worker[] = [], sessions: Session[] = []): State {
  const { activity, record } = localPairOf('hive', sessions);
  return { ...initialState(0), workspaces: ['hive'], workers, activities: [activity], activityRecords: [record] };
}
