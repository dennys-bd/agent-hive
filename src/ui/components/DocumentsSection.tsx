import { documentsOf, type TaskDocument } from '../../activities';
import type { State, Task } from '../../types';
import { act, copyPath } from '@/components/actions';
import { ageText } from '@/components/CheckpointsList';
import { DetailSection, SUMMARY_LINE } from '@/components/DetailSection';
import { IssueMarkdown } from '@/components/IssueMarkdown';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';

const MUTED = 'text-muted-foreground';

// `<stage> · <age> · copy failed`: what is unknown is left out, and with nothing to say there is no line
function ClosedLine({ stage, at, copy }: Pick<TaskDocument, 'stage' | 'at' | 'copy'>) {
  const written = [...(stage === undefined ? [] : [stage]), ...(at === undefined ? [] : [ageText(at, Date.now())])].join(' · ');
  const hasFailed = copy.failedAt !== undefined;
  if (written === '' && !hasFailed) return null;
  return (
    <span className={SUMMARY_LINE}>
      {written}
      {written !== '' && hasFailed && ' · '}
      {hasFailed && <span className="text-destructive">{t('document.copyFailed')}</span>}
    </span>
  );
}

// Inside the section, not in the line that opens it, where a link would compete with the click. A failed edit has both: the comment holds older text
function CopyLine({ taskId, kind, copy }: { taskId: string } & Pick<TaskDocument, 'kind' | 'copy'>) {
  const hasFailed = copy.failedAt !== undefined;
  if (copy.url === undefined && !hasFailed) return null;
  return (
    <p className="flex flex-wrap items-baseline gap-x-2">
      {copy.url !== undefined && <a href={copy.url} target="_blank" rel="noreferrer" className={`${MUTED} hover:text-foreground`}>{t('document.comment')}</a>}
      {hasFailed && <span className="text-destructive">{t('document.copyFailedBody')}</span>}
      {hasFailed && <Button type="button" variant="link" size="xs" className={`h-auto p-0 ${MUTED}`} onClick={() => void act(copyPath(taskId, kind))}>{t('copyFailed.retry')}</Button>}
    </p>
  );
}

/** The task's briefs and handoffs (#1315), one details section each, closed by default and rendered as the description is; nothing without one.
 * They come from the task's records, so a deleted activity's still open. */
export function DocumentsSection({ task, state }: { task: Task; state: Pick<State, 'activityRecords'> }) {
  const { itemId } = task.item;
  const documents = documentsOf(state, itemId);
  if (documents.length === 0) return null;
  return (
    <section aria-label={t('document.title')} className="flex flex-col gap-1.5 text-xs">
      <h3 className={MUTED}>{t('document.title')}</h3>
      {documents.map(({ kind, text, stage, at, copy }) => (
        <DetailSection key={kind} name={t(`document.${kind}`)} summary={<ClosedLine stage={stage} at={at} copy={copy} />}>
          <CopyLine taskId={itemId} kind={kind} copy={copy} />
          <div className="text-[13px] leading-5"><IssueMarkdown text={text} /></div>
        </DetailSection>
      ))}
    </section>
  );
}
