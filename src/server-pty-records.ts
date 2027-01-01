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
  sync(workers: State['workers']): void; // after each dispatch: a captured run that left the state ended, whatever path ended it
}

type Held = Pick<StartedPty, 'activityId' | 'role' | 'branch'>;
// Read at the start: after the activity is deleted nothing else says its worktree is gone. local: its worktree is the workspace's own checkout
function heldBy(state: State | undefined, ptyId: string): Held {
  const owner = state === undefined ? undefined : ptyOwners(state, () => undefined).ptys.find(({ id }) => id === ptyId);
  if (owner === undefined) return {};
  const { worktree, worktreeGone, local, branch } = state?.activities.find(({ id }) => id === owner.activityId) ?? {};
  return { activityId: owner.activityId, role: owner.role, ...(worktree === undefined || worktreeGone || local || branch === undefined ? {} : { branch }) };
}

export function createPtyRecorder({ records, ptys, state }: PtyRecorderDeps): PtyRecorder {
  const captures = new Map<string, { terminalId: string; record: PtyRecordHandle }>();
  const endCaptures = (isOver: (runId: string, terminalId: string) => boolean): void => {
    for (const [runId, { terminalId, record }] of captures) {
      if (!isOver(runId, terminalId)) continue;
      record.exited();
      captures.delete(runId);
    }
  };
  const start = (pool: PtyPool, o: StartPty): void => {
    const { ptyId, machine: { id: machine } } = o;
    const record = records.started({ id: ptyId, machine, ...heldBy(state(), ptyId) });
    try {
      pool.start({
        ...o,
        onExit: () => {
          record.exited();
          endCaptures((_runId, terminalId) => terminalId === ptyId); // a Quit ends the terminal and dispatches nothing of what ran in it
          o.onExit();
        },
        onSpawnFailed: (message) => {
          record.dropped();
          o.onSpawnFailed(message);
        },
      });
    } catch (err) {
      record.dropped();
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
      captures.set(runId, { terminalId, record: records.started({ id: runId, machine: LOCAL_MACHINE, ...heldBy(state(), runId) }) });
    },
    sync: (workers) => {
      if (captures.size > 0) endCaptures((runId) => !workers.some((worker) => worker.runId === runId));
    },
  };
}
