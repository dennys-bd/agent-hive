// What the page's command chips read (#971): each command and typed line (#972) running in an activity, and how the last run of each ended; and
// a workspace's recent typed lines. In memory, as the console's history is, so all start empty after a restart: a typed line may hold a secret,
// so none reaches the disk. Pure bookkeeping: the spawner says when a run begins and ends.

export type CommandRunState = 'running' | 'done' | 'failed';

/** What a run executes: a command of the Comb by its name, or a line the user typed (#972). */
export type RunLabel = { name: string; line?: undefined } | { line: string; name?: undefined };

interface RunFacts {
  activityId: string;
  ptyId: string; // what POST /ptys/:id/stop takes
  channelId: string; // the console channel's id
  state: CommandRunState;
  startedAt: string; // ISO
  endedAt?: string; // ISO; absent while it runs
  exitCode?: number; // absent while it runs
  stopped?: true; // the Hive was asked to end it (a Stop); absent for a timeout and for a run that ended by itself
}
export type CommandRun = RunLabel & RunFacts;

/** A typed line and its last run's start, ISO (#972). */
export interface RecentLine { line: string; lastRunAt: string }

export const RECENT_LINES_MAX = 20; // per workspace, each line once
export const FINISHED_LINES_MAX = 20; // per activity: a line has no name of the Comb's to bound it

export interface CommandRunStore {
  begin(run: RunLabel & Pick<RunFacts, 'activityId' | 'ptyId' | 'channelId'>, workspace: string): void; // workspace: whose recents a line joins
  end(ptyId: string, exitCode: number, isStopped: boolean): void; // an unknown id does nothing
  list(): CommandRun[]; // oldest start first
  recentLines(workspace: string): RecentLine[]; // newest first
}

const isSame = (a: RunLabel, b: RunLabel): boolean => a.name === b.name && a.line === b.line;

// One end adds one finished line at most, so one goes at most: the activity's that ended first
function boundedLines(runs: readonly CommandRun[], activityId: string): readonly CommandRun[] {
  const finished = runs.filter((run) => run.activityId === activityId && run.line !== undefined && run.state !== 'running');
  if (finished.length <= FINISHED_LINES_MAX) return runs;
  const oldest = finished.reduce((first, run) => ((run.endedAt ?? '') < (first.endedAt ?? '') ? run : first));
  return runs.filter((run) => run !== oldest);
}

export function createCommandRunStore(now: () => Date = () => new Date()): CommandRunStore {
  let runs: readonly CommandRun[] = [];
  let recents: ReadonlyMap<string, readonly RecentLine[]> = new Map(); // by workspace
  const remember = (workspace: string, line: string, lastRunAt: string): void => {
    const others = (recents.get(workspace) ?? []).filter((recent) => recent.line !== line);
    recents = new Map([...recents, [workspace, [{ line, lastRunAt }, ...others].slice(0, RECENT_LINES_MAX)]]);
  };
  return {
    begin: (run, workspace) => {
      const startedAt = now().toISOString();
      runs = [...runs, { ...run, state: 'running', startedAt }];
      if (run.line !== undefined) remember(workspace, run.line, startedAt);
    },
    end: (ptyId, exitCode, isStopped) => {
      const live = runs.find((run) => run.ptyId === ptyId && run.state === 'running');
      if (live === undefined) return;
      const ended: CommandRun = {
        ...live, state: exitCode === 0 ? 'done' : 'failed', endedAt: now().toISOString(), exitCode, ...(isStopped ? { stopped: true as const } : {}),
      };
      // Only an end replaces the last result, so it stays beside the run that will; and what is kept is bounded by the commands there are
      const isReplaced = (run: CommandRun): boolean => run.state !== 'running' && run.activityId === live.activityId && isSame(run, live);
      runs = boundedLines(runs.filter((run) => !isReplaced(run)).map((run) => (run === live ? ended : run)), live.activityId);
    },
    list: () => [...runs],
    recentLines: (workspace) => [...(recents.get(workspace) ?? [])],
  };
}
