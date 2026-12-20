import { resultOf } from './activities.js';
import { decompositionTarget, decompositionWritten } from './decomposition.js';
import { approveActions } from './on-approve.js';
import { issueOfLink } from './repos/issue-task.js';
import { HIVE_SOURCE, stageOf } from './tasks.js';
import { HIVE_EPIC, type Config, type HiveEvent, type Item, type State, type Task } from './types.js';

// How an approval ends a stage (#1240), read from the task and its result, so one resumed after a refused merge ends as its first press would have.

// #556: the stamp an issue with children gets, read from the goal's own source of any type (#832): the next sync writes the same value, so
// nothing flips. Under show and hide the goal never runs as a task; under run, or off the Comb's sources, none. A Jira epic's
// deleteActivity is false (6.5)
function epicOf(config: Pick<Config, 'comb'>, task: Task): Item['epic'] {
  const source = config.comb.sources.find((s) => s.name === task.item.source);
  if (source === undefined || source.epics === 'run') return undefined;
  return { follows: source.epicFollows, switchAt: source.switchAt, deleteActivity: source.type === 'github' ? source.epicDeleteActivity : false };
}

/** The events that end the stage of an approved task, in order. A stage that creates tasks, with its decomposition written, first stamps the goal an
 * epic when its source asks (#556: before the approve, so the next stage spawns nothing of the goal's own), or closes a local goal whose tree
 * went to GitHub (#865), which then has nothing left to approve. */
export function approvalEnd(state: State, task: Task, activityId: string, config: Pick<Config, 'comb'>): HiveEvent[] {
  const taskId = task.item.itemId;
  const approve: HiveEvent = { type: 'approve', activityId };
  const result = resultOf(state, taskId);
  if (!approveActions(stageOf(state.stages, task.stage)).includes('createTasks') || !decompositionWritten(result)) return [approve];
  const isLocal = task.item.source === undefined;
  const isInHive = decompositionTarget(result) === HIVE_SOURCE;
  if (isLocal && !isInHive && issueOfLink(task.item.url) === undefined) return [{ type: 'closeTask', taskId }];
  const epic = isInHive ? (isLocal ? HIVE_EPIC : undefined) : epicOf(config, task);
  return epic === undefined ? [approve] : [{ type: 'markEpic', taskId, epic }, approve];
}
