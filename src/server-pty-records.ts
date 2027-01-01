// What the server tells the pty records (#981): each start of the pool, and each session captured in a terminal (#696), which no pool holds.
import { ptyOwners } from './health/pty-owners.js';
import type { PtyRecordHandle, PtyRecords, StartedPty } from './health/pty-records.js';
import type { PtyHost } from './pty-host.js';
import type { PtyPool, StartPty } from './ptys.js';
import { LOCAL_MACHINE, type State } from './types.js';

export interface PtyRecorderDeps { records: Pick<PtyRecords, 'started'>; ptys: Pick<PtyHost, 'pid' | 'startedAt'>; state(): State | undefined }

export interface PtyRecorder {
  pool(pool: PtyPool): PtyPool; // the same pool, each of its starts recorded
  captured(runId: string, terminalId: string): void;
  /** After each dispatch: a captured run that left the state ended, whatever path ended it, and a session may have its worktree by now. */
  sync(state: State): void;
}

type Held = Pick<StartedPty, 'activityId' | 'role' | 'branch'>;
// Read at the start: after the activity is deleted nothing else says its worktree is gone. local: its worktree is the workspace's own checkout
function heldBy(state: State | undefined, ptyId: string): Held {
  const owner = state === undefined ? undefined : ptyOwners(state, () => undefined).ptys.find(({ id }) => id === ptyId);
  if (owner === undefined) return {};
  const { worktree, worktreeGone, local, branch } = state?.activities.find(({ id }) => id === owner.activityId) ?? {};
  return { activityId: owner.activityId, role: owner.role, ...(worktree === undefined || worktreeGone || local || branch === undefined ? {} : { branch }) };
}

interface OpenRecords {
  begin(id: string, machine: string): PtyRecordHandle;
  end(record: PtyRecordHandle, how: 'exited' | 'dropped'): void;
  fillBranches(at: State): void;
}

// The records not ended yet, and which of them still have no branch
function createOpenRecords({ records, state }: Pick<PtyRecorderDeps, 'records' | 'state'>): OpenRecords {
  const branchless = new Map<PtyRecordHandle, string>(); // the sessions with no branch yet, by their record
  let seen: State['activities'] | undefined;
  const begin = (id: string, machine: string): PtyRecordHandle => {
    const held = heldBy(state(), id);
    const record = records.started({ id, machine, ...held });
    if (held.role === 'session' && held.branch === undefined) branchless.set(record, id);
    return record;
  };
  const end = (record: PtyRecordHandle, how: 'exited' | 'dropped'): void => {
    branchless.delete(record);
    record[how]();
  };
  // A task's first session starts before its activity has the worktree: SessionStart writes it
  const fillBranches = (at: State): void => {
    if (at.activities === seen) return;
    seen = at.activities;
    for (const [record, id] of branchless) {
      const { branch } = heldBy(at, id);
      if (branch === undefined) continue;
      record.branch(branch);
      branchless.delete(record);
    }
  };
  return { begin, end, fillBranches };
}

export function createPtyRecorder({ records, ptys, state }: PtyRecorderDeps): PtyRecorder {
  const captures = new Map<string, { terminalId: string; record: PtyRecordHandle }>();
  const { begin, end, fillBranches } = createOpenRecords({ records, state });
  const endCaptures = (isOver: (runId: string, terminalId: string) => boolean): void => {
    for (const [runId, { terminalId, record }] of captures) {
      if (!isOver(runId, terminalId)) continue;
      end(record, 'exited');
      captures.delete(runId);
    }
  };
  const start = (pool: PtyPool, o: StartPty): void => {
    const { ptyId, machine: { id: machine } } = o;
    const record = begin(ptyId, machine);
    try {
      pool.start({
        ...o,
        onExit: () => {
          end(record, 'exited');
          endCaptures((_runId, terminalId) => terminalId === ptyId); // a Quit ends the terminal and dispatches nothing of what ran in it
          o.onExit();
        },
        onSpawnFailed: (message) => {
          end(record, 'dropped');
          o.onSpawnFailed(message);
        },
      });
    } catch (err) {
      end(record, 'dropped');
      throw err;
    }
    if (machine !== LOCAL_MACHINE) return; // the daemon knows only wsl.exe's pid
    void pool.started(ptyId).then(() => {
      const [pid, startedAt] = [ptys.pid(ptyId), ptys.startedAt(ptyId)];
      if (pid !== undefined && startedAt !== undefined) record.pid(pid, startedAt);
    }, () => undefined); // onSpawnFailed heard it
  };
  return {
    pool: (pool) => ({ ...pool, start: (o) => start(pool, o) }),
    captured: (runId, terminalId) => { // #1332: the shims are the host's alone
      captures.set(runId, { terminalId, record: begin(runId, LOCAL_MACHINE) });
    },
    sync: (at) => {
      fillBranches(at);
      if (captures.size > 0) endCaptures((runId) => !at.workers.some((worker) => worker.runId === runId));
    },
  };
}
