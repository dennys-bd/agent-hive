// What the page's command chips read (#971): each command running in an activity, and how the last one of each name ended. In memory, as the
// console's history is, so both start empty after a restart. Pure bookkeeping: the spawner says when a run begins and ends.

export type CommandRunState = 'running' | 'done' | 'failed';

export interface CommandRun {
  activityId: string;
  name: string; // the command's
  ptyId: string; // what POST /ptys/:id/stop takes
  channelId: string; // the console channel's id
  state: CommandRunState;
  startedAt: string; // ISO
  endedAt?: string; // ISO; absent while it runs
  exitCode?: number; // absent while it runs
  stopped?: true; // the Hive was asked to end it (a Stop); absent for a timeout and for a run that ended by itself
}

export interface CommandRunStore {
  begin(run: Pick<CommandRun, 'activityId' | 'name' | 'ptyId' | 'channelId'>): void;
  end(ptyId: string, exitCode: number, isStopped: boolean): void; // an unknown id does nothing
  list(): CommandRun[]; // oldest start first
}

export function createCommandRunStore(now: () => Date = () => new Date()): CommandRunStore {
  let runs: readonly CommandRun[] = [];
  return {
    begin: (run) => { runs = [...runs, { ...run, state: 'running', startedAt: now().toISOString() }]; },
    end: (ptyId, exitCode, isStopped) => {
      const live = runs.find((run) => run.ptyId === ptyId && run.state === 'running');
      if (live === undefined) return;
      const ended: CommandRun = {
        ...live, state: exitCode === 0 ? 'done' : 'failed', endedAt: now().toISOString(), exitCode, ...(isStopped ? { stopped: true as const } : {}),
      };
      // Only an end replaces the last result, so it stays beside the run that will; and what is kept is bounded by the commands there are
      const isReplaced = (run: CommandRun): boolean => run.state !== 'running' && run.activityId === live.activityId && run.name === live.name;
      runs = runs.filter((run) => !isReplaced(run)).map((run) => (run === live ? ended : run));
    },
    list: () => [...runs],
  };
}
