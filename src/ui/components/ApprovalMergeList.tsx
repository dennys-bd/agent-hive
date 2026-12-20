import { CheckIcon, XIcon } from 'lucide-react';
import { useContext } from 'react';
import { resultOf } from '../../activities';
import { PR_KEY, recordedIssues } from '../../decomposition';
import { approvalMerges, approvalPrs } from '../../on-approve';
import { prNumber, prRepo, repoName } from '../../pull-requests';
import type { Activity, ApprovalMergePr, MergeMethod, State, Task } from '../../types';
import { approvalMark } from '@/components/MergeToastHost';
import { useOpenPr } from '@/components/terminal-tabs';
import { Spinner } from '@/components/ui/spinner';
import { useApprovalMethods } from '@/hooks/use-approval-methods';
import { t } from '@/i18n';
import { CreateTargetsContext } from '@/lib/create-targets';
import { mergeHeading, refusalWords } from '@/lib/merge-words';
import { createsIssues, createsTasks } from '@/lib/task-state';

// What the approval merges, over its buttons (#1240, parts/approval-box.html): the PRs in order with their method, then each one's state while
// the run goes on, and why it stopped. Only the refusal's icon is destructive.

const METHOD = { merge: 'pr.method.merge', squash: 'pr.method.squash', rebase: 'pr.method.rebase' } as const;
interface Row { url: string; method?: MergeMethod; state?: ApprovalMergePr['state'] }

function RowState({ method, state }: Row) {
  if (state === 'merged') return <><CheckIcon aria-hidden="true" className="size-3" />{t('approval.merge.merged')}</>;
  if (state === 'refused') return <span className="inline-flex items-center gap-1 text-foreground"><XIcon aria-hidden="true" className="size-3 text-destructive" />{t('approval.merge.notMerged')}</span>;
  if (state === 'merging' || state === 'checks') return <><Spinner />{t(state === 'merging' ? 'approval.merge.merging' : 'approval.merge.checks')}</>;
  return method === undefined ? null : t(METHOD[method]);
}

// Two repositories of one name are told apart by their owner, which shows once the PRs have more than one
const ownerOf = (url: string): string => prRepo(url).split('/').slice(0, -1).join('/');

function PrRow({ row, isMixed }: { row: Row; isMixed: boolean }) {
  const openPr = useOpenPr();
  const repository = prRepo(row.url);
  return (
    <li className="flex min-w-0 items-center gap-2">
      <button type="button" onClick={() => openPr?.(row.url)} className="p-0 font-medium tabular-nums underline decoration-muted-foreground underline-offset-2 hover:decoration-current">#{prNumber(row.url)}</button>
      <span title={repository} className="min-w-0 flex-1 truncate text-muted-foreground">{isMixed ? repository : repoName(repository)}</span>
      <span className="inline-flex flex-none items-center gap-1 text-muted-foreground"><RowState {...row} /></span>
    </li>
  );
}

// The refusal (#1240): what stopped, what stays merged and what to do, in the foreground colour
function Refusal({ activity }: { activity: Pick<Activity, 'approval'> }) {
  const words = refusalWords(activity.approval?.merge);
  if (words === undefined) return null;
  return (
    <p role="alert" className="text-pretty text-xs leading-[18px]">
      <XIcon aria-hidden="true" className="mr-1 inline size-3 align-[-1px] text-destructive" />
      <span className="font-medium">{t('approval.refusal', { pr: words.pr, reason: words.reason })}</span>{words.merged === undefined ? '' : ` ${words.merged}`} {words.recovery}
    </p>
  );
}

/** The status box's merge list (#1240): nothing in a stage that does not merge, or with nothing to merge. */
export function ApprovalMergeList({ task, state, activity }: { task: Task; state: State; activity: Pick<Activity, 'id' | 'approval'> }) {
  const { hiveSource } = useContext(CreateTargetsContext);
  const run = activity.approval?.merge;
  const merges = approvalMerges(state, task);
  const open = merges && run === undefined ? approvalPrs(state, task).map((pr) => pr.url) : undefined;
  const methods = useApprovalMethods(activity.id, open);
  const creates = merges && createsIssues(task, state, hiveSource);
  const isPrAhead = creates && recordedIssues(resultOf(state, task.item.itemId))[PR_KEY] === undefined; // its PR opens with the tasks
  const rows: Row[] = run?.prs.map(({ url, method, state: at }) => ({ url, method, state: at })) ?? open?.map((url) => ({ url, method: methods[url] })) ?? [];
  if (rows.length === 0 && !isPrAhead) return null;
  const isMixed = new Set(rows.map((row) => ownerOf(row.url))).size > 1;
  const order = creates ? (createsTasks(task, state, hiveSource) ? 'approval.merge.afterTasks' : 'approval.merge.afterIssues') : 'approval.merge.order';
  return (
    <>
      <div {...approvalMark(activity.id)} className="flex flex-col gap-1 text-xs leading-[18px]">
        <span role="status" className="text-muted-foreground">{run === undefined ? t(order) : mergeHeading(run)}</span>
        <ol aria-label={t('approval.merge.list')} className="flex flex-col gap-0.5">
          {isPrAhead && <li className="flex items-center gap-2"><span className="flex-1">{t('approval.merge.decompositionPr')}</span><span className="text-muted-foreground">{t('approval.merge.openedOnCreate')}</span></li>}
          {rows.map((row) => <PrRow key={row.url} row={row} isMixed={isMixed} />)}
        </ol>
      </div>
      <Refusal activity={activity} />
    </>
  );
}
