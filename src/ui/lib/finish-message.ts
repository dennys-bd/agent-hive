import { activityOf, prsOf } from '../../activities';
import { deletedAtEnd, endActions } from '../../end';
import { prNumber, prRepo, repoName } from '../../pull-requests';
import { onSource, sourceOf } from '../../tasks';
import { transitionByKey } from '../../transitions';
import { END_DEFAULTS, isLeaving, type State, type Task } from '../../types';
import { t } from '@/i18n';
import { deletionParts } from '@/lib/deletion-parts';
import { actionLabel } from '@/lib/settings-stages';
import type { WorktreeCheck } from '@/lib/worktree-states';

// What happens where the task came from, and whether it can come back
function sourceLines(task: Task, state: State): string[] {
  if (task.outOfListing === 'gone') return [t('finish.text.gone')];
  if (task.created) return [t('finish.text.hive')];
  const source = sourceOf(task);
  const arrow = transitionByKey(state.transitions, task.ending); // an end that failed runs its transition's actions again
  const actions = endActions(onSource(arrow?.sources, source), onSource((state.end ?? END_DEFAULTS).sources, source));
  const written = actions.map((a) => actionLabel(a, 'github')).join(', '); // the type only tells the hive source's close apart
  return [
    actions.length === 0 ? t('finish.text.nothing', { source }) : t('finish.text.actions', { source, actions: written }),
    ...(actions.some(isLeaving) ? [] : [t('finish.text.comesBack', { source })]),
  ];
}

function uncommittedLines(check: WorktreeCheck): string[] {
  if (check === 'checking') return [t('finish.text.checking')];
  if (check === 'failed') return [t('finish.text.unchecked')];
  return [
    ...(check.changed > 0 ? [t('finish.text.uncommitted', { n: String(check.changed) })] : []),
    ...(check.nested ?? []).filter((r) => r.uncommitted > 0).map((r) => t('finish.text.uncommittedIn', { path: r.path, n: String(r.uncommitted) })),
  ];
}

/** Whether the task has a worktree of its own on disk: what the confirm speaks of and checks. */
export function hasOwnWorktree(task: Task, state: State): boolean {
  const live = activityOf(state, task.item.itemId);
  return live?.worktree !== undefined && !live.local && !live.worktreeGone;
}

/** The finish confirm (#1393): only the lines that apply to the task. An open PR is said because git counts a pushed branch as merged into
 * its upstream, so it does not refuse one. */
export function finishMessage(task: Task, state: State, check: WorktreeCheck): string {
  const isDeleted = deletedAtEnd(task, state) !== undefined;
  const isOnDisk = hasOwnWorktree(task, state);
  return [
    ...sourceLines(task, state),
    ...(isDeleted ? [t('finish.text.deletes'), ...deletionParts(state.deleteActivity)] : isOnDisk ? [t('finish.text.kept')] : []),
    ...(isOnDisk ? uncommittedLines(check) : []),
    ...prsOf(state, task.item.itemId).filter((pr) => pr.state === 'open').map((pr) => t('finish.text.openPr', { pr: `${repoName(prRepo(pr.url))}#${prNumber(pr.url)}` })),
  ].join('\n');
}
