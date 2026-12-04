import type { CleanExperimentAnswer, Experiment } from '../../../types';
import { roundsText } from '@/components/benchmark/sidebar-groups';
import { Confirm } from '@/components/Confirm';
import { t, tPlural } from '@/i18n';
import { toast } from '@/lib/toast';

interface ConfirmArgs { experiment?: Experiment; open: boolean; onOpenChange(open: boolean): void; onConfirm(): Promise<void> }

/** dlg-dup (#461): the context is the experiment's name; confirming posts kind duplicate. Shared by the sidebar's submenu and the header. */
export function DuplicateConfirm({ experiment, open, onOpenChange, onConfirm }: ConfirmArgs) {
  if (experiment === undefined) return null;
  return (
    <Confirm
      title={t('benchmark.header.duplicateTitle')} context={<span className="font-mono">{experiment.name}</span>} message={t('benchmark.header.duplicateText')}
      confirmLabel={t('benchmark.header.duplicate')} onConfirm={onConfirm} open={open} onOpenChange={onOpenChange}
    />
  );
}

/** dlg-del (#461): the red primary; the context names the rounds the delete takes with it. */
export function DeleteConfirm({ experiment, open, onOpenChange, onConfirm }: ConfirmArgs) {
  if (experiment === undefined) return null;
  return (
    <Confirm
      danger title={t('benchmark.header.deleteTitle')} context={<span className="font-mono">{`${experiment.name} · ${roundsText(experiment.rounds.length)}`}</span>}
      message={t('benchmark.header.deleteText')} confirmLabel={t('benchmark.header.deleteConfirm')} onConfirm={onConfirm} open={open} onOpenChange={onOpenChange}
    />
  );
}

interface ArchiveConfirmArgs { experiment: Experiment; runs: number; open: boolean; onOpenChange(open: boolean): void; onClean(): Promise<void>; onArchive(): Promise<void> }

/** #1110: archive while finished runs still hold activities: clean up and archive (the primary), archive only, or cancel. */
export function ArchiveConfirm({ experiment, runs, open, onOpenChange, onClean, onArchive }: ArchiveConfirmArgs) {
  return (
    <Confirm
      title={t('benchmark.header.archiveTitle')} context={<span className="font-mono">{experiment.name}</span>}
      message={tPlural('benchmark.header.archiveText', runs, { n: runs })} confirmLabel={t('benchmark.header.cleanArchive')} onConfirm={onClean}
      secondary={{ label: t('benchmark.header.archiveOnly'), onConfirm: onArchive }} open={open} onOpenChange={onOpenChange}
    />
  );
}

/** #1110: the cleanup's answer as one toast: the runs cleaned, then the runs skipped in progress and the runs a step left, each named once.
 *  Anything left makes it an error toast; hive.log has the codes and the words. */
export function toastCleaned({ cleaned, skipped, failed }: CleanExperimentAnswer): void {
  const left = [...new Set(failed.map((failure) => failure.token))];
  const lines = [
    ...(skipped.length > 0 ? [t('benchmark.clean.skipped', { tokens: skipped.join(', ') })] : []),
    ...(left.length > 0 ? [t('benchmark.clean.left', { tokens: left.join(', ') })] : []),
  ];
  const title = tPlural('benchmark.clean.done', cleaned.length, { n: cleaned.length });
  const data = lines.length > 0 ? { description: lines.join('\n') } : undefined;
  if (left.length > 0) toast.error(title, data);
  else toast.success(title, data);
}
