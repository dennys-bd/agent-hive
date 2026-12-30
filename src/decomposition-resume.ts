import { resultOf } from './activities.js';
import { taskTarget } from './activity-routes.js';
import { afterWrite } from './approval-merge.js';
import { decompositionWritten } from './decomposition.js';
import { PRESS_MESSAGE, pressOfBody } from './merge-step.js';
import { approveActions, heldConditions, isApprovalMerging, pendingConditions } from './on-approve.js';
import { hasExit, NO_EXIT_MESSAGE } from './server-approval.js';
import type { DecompositionRouteDeps } from './server-decomposition.js';
import type { HiveAnswer } from './server-decomposition-hive.js';
import { stageOf } from './tasks.js';
import type { State } from './types.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_CONFLICT = 409;

/** A press on the create dialog once everything is written (#1352): only the approval's end is left, the merge first. It reads neither the file nor
 * its checkout, which may be gone by now. Undefined for any other request, which the write answers: one not written yet, or a stage that creates no
 * tasks, so an old dialog approves no later stage but one that creates tasks too; its merge still refuses a commit the press did not show. */
export async function resumeWritten({ approvals }: Pick<DecompositionRouteDeps, 'approvals'>, state: State, activityId: string, body: unknown): Promise<HiveAnswer | undefined> {
  const target = taskTarget(state, activityId);
  if ('status' in target) return undefined;
  const { task, activity } = target;
  const { approval } = activity;
  const isWritten = approveActions(stageOf(state.stages, task.stage)).includes('createTasks') && decompositionWritten(resultOf(state, task.item.itemId));
  if (approval === undefined || !isWritten) return undefined;
  const press = pressOfBody(body);
  if (press === undefined) return { status: HTTP_BAD_REQUEST, message: PRESS_MESSAGE };
  // under way, or held by the wait's other conditions: nothing to start, as after a first write
  if (isApprovalMerging(activity) || heldConditions(state, task).length > 0 || pendingConditions(state, task).length > 0) return { ok: true };
  if (!hasExit(state, { task, approval, isWaiting: activity.wait !== undefined }, 'approved')) return { status: HTTP_CONFLICT, message: NO_EXIT_MESSAGE.approved };
  return afterWrite(await approvals.finish(activityId, press)) ?? { ok: true };
}
