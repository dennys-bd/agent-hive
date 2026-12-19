import { useId } from 'react';
import { taskLabel } from '../../../tasks';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { LeavingStage } from '@/hooks/use-flow-template';
import { currentLanguage, LOCALE, t, tPlural } from '@/i18n';

interface MoveTasksProps {
  flow: string; leaving: readonly LeavingStage[];
  kept: readonly string[]; // the stages with tasks that the template also has
  stages: readonly string[]; destinationOf(stage: string): string;
  deletes?: { stage: string; after: string }; // the destination whose action deletes the activity, and after how long; '' = at once
  onMove(stage: string, to: string): void;
}

function Row({ stage, tasks, to, stages, deletes, onMove }: LeavingStage & Pick<MoveTasksProps, 'stages' | 'deletes'> & { to: string; onMove(to: string): void }) {
  const id = useId();
  const titles = tasks.map(taskLabel).join(' · ');
  const isDeleted = deletes !== undefined && deletes.stage === to;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_280px] items-center gap-x-4 gap-y-1 px-3 py-2.5 text-sm not-last:border-b">
      <div className="flex min-w-0 flex-col">
        <span><span className="font-medium">{stage}</span> <span className="text-muted-foreground text-xs">{tPlural('template.move.count', tasks.length, { n: tasks.length })}</span></span>
        <span title={titles} className="truncate text-muted-foreground text-xs">{titles}</span>
      </div>
      <Select value={to} onValueChange={onMove}>
        <SelectTrigger size="sm" className="w-full" aria-label={t('template.move.label', { stage })} aria-describedby={isDeleted ? id : undefined}><SelectValue /></SelectTrigger>
        <SelectContent>{stages.map((name) => <SelectItem key={name} value={name}>{name}</SelectItem>)}</SelectContent>
      </Select>
      {isDeleted && <p id={id} role="status" className="col-span-full text-waiting text-xs">{deletes.after === '' ? t('template.move.deletesNow', { stage: to }) : t('template.move.deletes', { stage: to, after: deletes.after })}</p>}
    </div>
  );
}

/** Where the tasks of the stages a replace takes out go (#368), asked only for the stages that hold some. */
export function MoveTasks({ flow, leaving, kept, stages, destinationOf, deletes, onMove }: MoveTasksProps) {
  const list = new Intl.ListFormat(LOCALE[currentLanguage()], { type: 'conjunction' }).format(kept);
  return (
    <>
      <p className="text-sm">{t('template.move.text', { flow })}</p>
      <div className="flex flex-col rounded-md border">
        {leaving.map(({ stage, tasks }) => <Row key={stage} stage={stage} tasks={tasks} to={destinationOf(stage)} stages={stages} deletes={deletes} onMove={(to) => onMove(stage, to)} />)}
      </div>
      <p className="text-pretty text-muted-foreground text-xs">{[...(kept.length === 0 ? [] : [t('template.move.kept', { list })]), t('template.move.hint')].join(' ')}</p>
    </>
  );
}
