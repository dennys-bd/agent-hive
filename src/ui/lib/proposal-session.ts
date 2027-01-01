// Where the session that reads a repository, or that saved a proposal, is now (#1410). Read from State at each render and never stored: its id
// may come after the ask, change with a /clear, and run again under another run.
import { recordOf } from '../../activities.js';
import { plainName } from '../../session-name.js';
import type { ProposalAsked, ProposalSession, ProposalSummary, Session, State, Worker } from '../../types.js';

export type SessionsOf = Pick<State, 'workers' | 'activities' | 'activityRecords'>;
/** What opens a session: its live run, else its kept session. */
export interface SessionTarget { activityId: string; runId: string; sessionId?: string }
/** Where the session of an ask is. sessionId: absent when nothing was kept, so there is nothing to resume. */
export type AskedSession = { status: 'reading' | 'waiting'; worker: Worker } | { status: 'ended'; sessionId?: string };
/** What a workspace's row shows. */
export type RowState = 'quiet' | 'offer' | 'reading' | 'waiting' | 'ended' | 'ready';

interface Found { worker: Worker | undefined; kept: Session | undefined }

// at: an ask's start. A kept session holds its worker's start, through a late id and a /clear alike, so it comes before the stored id. A
// proposal's `at` is when it was saved, and names no session
function find(state: SessionsOf, session: ProposalSession, at?: string): Found {
  const live = state.workers.filter((w) => w.status !== 'empty' && w.activityId === session.activityId);
  const sessions = recordOf(state, session.activityId)?.sessions ?? [];
  const own = live.find((w) => w.runId === session.runId);
  if (own !== undefined) return { worker: own, kept: sessions.find((s) => s.id === own.sessionId) };
  const kept = (at === undefined ? undefined : sessions.find((s) => s.startedAt === at)) ?? sessions.find((s) => s.id === session.sessionId);
  return { kept, worker: kept === undefined ? undefined : live.find((w) => w.sessionId === kept.id) };
}

export function askedSession(state: SessionsOf, { at, session }: ProposalAsked): AskedSession {
  const { worker, kept } = find(state, session, at);
  if (worker !== undefined) return { status: worker.status === 'waiting' ? 'waiting' : 'reading', worker };
  return { status: 'ended', ...(kept === undefined ? {} : { sessionId: kept.id }) };
}

/** What opens the session, a task's included: any session may save a proposal. None once its activity is gone or nothing of it was kept. */
export function proposalSession(state: SessionsOf, session: ProposalSession, at?: string): SessionTarget | undefined {
  const { activityId } = session;
  if (!state.activities.some((a) => a.id === activityId)) return undefined;
  const { worker, kept } = find(state, session, at);
  if (worker === undefined && kept === undefined) return undefined;
  const sessionId = kept?.id ?? worker?.sessionId;
  return { activityId, runId: worker?.runId ?? session.runId, ...(sessionId === undefined ? {} : { sessionId }) };
}

/** `claude 750fe5b0`: the agent and the id it has now, else the stored one. */
export function sessionWho(state: SessionsOf, session: ProposalSession, at?: string): string {
  const { worker, kept } = find(state, session, at);
  return plainName({ agent: session.agent, id: kept?.id ?? worker?.sessionId ?? session.sessionId, name: kept?.name });
}

export function rowState(summary: ProposalSummary, asked: AskedSession | undefined, isOffered: boolean): RowState {
  if (summary.proposal !== undefined) return 'ready';
  if (asked !== undefined) return asked.status;
  return isOffered ? 'offer' : 'quiet';
}
