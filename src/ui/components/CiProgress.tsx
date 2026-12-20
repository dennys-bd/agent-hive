import { activityOf, prsOf } from '../../activities';
import { prNumber, prRepo } from '../../pull-requests';
import type { State, Task } from '../../types';
import { useOpenPr } from '@/components/terminal-tabs';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';

// Who must act on a wait checking ci (#834, #854). What it waits for is waitText's (#1268), the failure taskError's.

type Work = Pick<State, 'activities' | 'activityRecords'>;

/** The panel's notice under the status box (#854, handoff items 10, 11): who must act on a wait that waits for someone else. */
export function CiNotice({ task, state }: { task: Task; state: Work }) {
  const openPr = useOpenPr();
  const ci = activityOf(state, task.item.itemId)?.ci;
  if (ci?.noRerun) return <p role="status" className="rounded-lg border bg-background p-2.5 text-destructive text-xs">{t('stageCi.noRerunText')}</p>;
  if (ci?.awaiting === undefined) return null;
  const url = prsOf(state, task.item.itemId).find((pr) => pr.state === 'open')?.url;
  return (
    <section aria-label={t('stageCi.awaiting')} className="flex flex-col gap-2 rounded-lg border bg-background p-2.5 text-xs">
      <p className="flex items-center gap-1.5">
        <span aria-hidden="true" className="text-muted-foreground">◷</span>
        <span className="font-medium">{t('stageCi.awaiting')}</span>
      </p>
      {url !== undefined && (
        <>
          <p className="text-muted-foreground">{t('stageCi.awaitingText', { n: prNumber(url), repo: prRepo(url) })}</p>
          <div className="flex gap-1.5">
            <Button type="button" size="xs" variant="outline" onClick={() => openPr?.(url)}>{t('stageCi.openPr')}</Button>
          </div>
        </>
      )}
    </section>
  );
}
