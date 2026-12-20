// What merging a PR by hand does to its task (#1240), said in the merge box before the press.
import { activityOf } from '../../activities.js';
import { approvalMerges, approvalPrs } from '../../on-approve.js';
import { prNumber } from '../../pull-requests.js';
import type { State, Task } from '../../types.js';
import { t } from '../i18n.js';
import { createsIssues, createsTasks } from './task-state.js';

/** The merge box's note on a task awaiting approval; none on any other. Tasks to create come first: no merge moves past them. */
export function mergeNote(task: Task, state: State, url: string, hiveSource: boolean): string | undefined {
  if (activityOf(state, task.item.itemId)?.approval === undefined) return undefined;
  if (createsIssues(task, state, hiveSource)) return t(createsTasks(task, state, hiveSource) ? 'pr.merge.onlyTasks' : 'pr.merge.onlyIssues');
  if (!approvalMerges(state, task)) return t('pr.merge.only');
  const others = approvalPrs(state, task).filter((pr) => pr.url !== url);
  if (others.length === 0) return t('pr.merge.nextStage');
  return others.length === 1 ? t('pr.merge.followsOne', { n: prNumber(others[0].url) }) : t('pr.merge.followsOthers', { n: others.length });
}
