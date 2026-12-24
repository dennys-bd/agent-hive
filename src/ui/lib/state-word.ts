// What a task's state reads outside its card (#1268): the list, the tree, the project table, the worktrees and the details, so none words it apart.
import { activityOf } from '../../activities.js';
import { isMergeUnderway } from '../../on-approve.js';
import type { Task } from '../../types.js';
import { statusText, t } from '@/i18n';
import { mergeWord } from '@/lib/merge-words';
import { STATUS_DOT, STATUS_TEXT } from '@/lib/status';
import { answerableActivity, isPrOpen, runningWord, type TaskStateInput, taskState } from '@/lib/task-state';
import { waitText } from '@/lib/wait-text';

/** The word, its tooltip, its colour and its dot; no dot for an open PR, which is no state of its own. */
export interface StateWord { text: string; title?: string; className: string; dot?: string }

export function stateWord(task: Task, state: TaskStateInput): StateWord {
  const status = taskState(task, state);
  const running = runningWord(task, state); // #1240: the approval is merging, or waiting for checks to
  if (running !== undefined) return { text: running, className: STATUS_TEXT.external, dot: STATUS_DOT.external };
  if (status === 'external') {
    const { text, title, isFailed } = waitText(task, state);
    return { text, title, className: isFailed ? 'text-destructive' : STATUS_TEXT.external, dot: isFailed ? 'bg-destructive' : STATUS_DOT.external };
  }
  const merge = activityOf(state, task.item.itemId)?.approval?.merge;
  if (status === 'approval' && merge?.state === 'refused') return { text: mergeWord(merge) ?? statusText(status), className: 'text-destructive', dot: 'bg-destructive' };
  if (isPrOpen(task, state)) return { text: t('task.prOpen'), className: STATUS_TEXT.external };
  return { text: statusText(status), className: STATUS_TEXT[status], dot: STATUS_DOT[status] };
}

/** The word of a task's row, the list's and the sidebar's (#1313), in the card's colour: a merge between its press and its end, a wait for
 * checks apart, keeps review's (#1289). */
export function rowWord(task: Task, state: TaskStateInput): StateWord {
  const word = stateWord(task, state);
  return isMergeUnderway(answerableActivity(task, state)) ? { ...word, className: STATUS_TEXT.approval, dot: STATUS_DOT.approval } : word;
}
