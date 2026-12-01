// A stage's source action made again on a transient error (#1075), and the words its failure leaves on the task and in hive.log. Out of
// server.ts so runSourceAction only calls them.
import { messageOf, retryTransient } from './transient.js';
import { type ItemAction, SOURCE_ACTION_FAILED } from './types.js';

/** The waits between a source action's attempts (#1075 decision 2): 4 attempts, about 17 s at worst; the task stays leaving all along. */
export const SOURCE_ACTION_DELAYS_MS: readonly number[] = [2000, 5000, 10000];
const MS_PER_S = 1000;

/** The task an action is applied for (#1075 decision 8): task, its visible number (item.id); taskId, the Hive's id, as task.closed names them. */
export interface SourceActionTarget { action: ItemAction['type']; task: string; taskId: string }

export interface SourceActionRetryDeps {
  sleep(ms: number): Promise<void>;
  warn(line: string): void;
}

/** hive.log's context for a source action (#1075 decision 8): a failure matched to its task without reading timestamps. */
export const sourceActionContext = (target: SourceActionTarget): string => `source.apply(${target.action}) task=${target.task} task_id=${target.taskId}`;

/** The task's error for a refused action (#1075 decision 6): taskError splits it at the first ` · ` and names the action in the viewer's language. */
export const sourceActionMessage = (action: ItemAction['type'], words: string): string => `${SOURCE_ACTION_FAILED}${action} · ${words}`;

/** apply, made again on a transient error (decision 4), a warn line per retry (decision 9); the last attempt's error is rethrown as it is. */
export function applyRetrying<T>(apply: () => Promise<T>, target: SourceActionTarget, deps: SourceActionRetryDeps): Promise<T> {
  return retryTransient(apply, SOURCE_ACTION_DELAYS_MS, deps.sleep, (attempt, wait, err) => {
    deps.warn(`${sourceActionContext(target)}: attempt ${attempt} failed, retrying in ${wait / MS_PER_S}s: ${messageOf(err)}`);
  });
}
