// Who calls a tool, with its workspace (#1407): out of mcp-optional.ts, which imports the tools that need it.
import { localWorkspaceOf, taskOfWorker } from './activities.js';
import { taskWorkspace, workspaceByName } from './config.js';
import { livePtyId, type McpDeps } from './mcp-kit.js';
import type { Config, State, Worker, Workspace } from './types.js';

/** One live snapshot: the run, and the workspace its task resolves to, or its local activity's (#256). */
export interface McpCaller { state: State; config: Config; worker: Worker; workspace: Workspace }

/** None for an unknown worker, a task whose workspace no longer resolves or a local activity whose workspace a save removed: the tools answer
 * unknown_worker. */
export function callerOf(deps: Pick<McpDeps, 'live'>, header: string | undefined): McpCaller | undefined {
  const ptyId = livePtyId(deps, header);
  const current = deps.live();
  const worker = ptyId === undefined ? undefined : current?.state.workers.find((s) => s.runId === ptyId);
  if (!current || !worker) return undefined;
  const { state, config } = current;
  const task = taskOfWorker(state, worker);
  const workspace = task ? taskWorkspace(config, task) : workspaceByName(config, localWorkspaceOf(worker.activityId ?? ''));
  return workspace && { state, config, worker, workspace };
}
