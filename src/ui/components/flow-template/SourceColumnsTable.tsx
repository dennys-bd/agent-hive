import { useId } from 'react';
import { type ItemAction, SOURCE_ACTIONS } from '../../../types';
import type { StageColumns, TemplateSource, TemplateStage } from '../../../flow-templates';
import type { StageNames } from '@/components/flow-template/StageLine';
import { MultiSelect } from '@/components/settings/MultiSelect';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { t } from '@/i18n';
import { actionLabel } from '@/lib/settings-stages';
import type { TemplateSourceRow } from '@/lib/template-choices';

const NONE = '__none__'; // a Radix item cannot hold ''
type EndType = ItemAction['type'];
const COLUMNS = 'grid grid-cols-[112px_minmax(0,1fr)_minmax(0,1fr)] items-center gap-3';

interface PickOneProps { label?: string; labelledBy?: string; describedBy?: string; none: string; value?: string; options: readonly { value: string; label: string }[]; onChange(value?: string): void }

// One value or none, the none worded by the caller
function PickOne({ label, labelledBy, describedBy, none, value, options, onChange }: PickOneProps) {
  return (
    <Select value={value ?? NONE} onValueChange={(next) => onChange(next === NONE ? undefined : next)}>
      <SelectTrigger size="sm" className="w-full" aria-label={label} aria-labelledby={labelledBy} aria-describedby={describedBy}><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{none}</SelectItem>
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

interface SourceColumnsTableProps {
  row: TemplateSourceRow; source: TemplateSource; names: StageNames; present: readonly TemplateStage[];
  isSilent: boolean; endsAfter?: string; // the stage the flow ends after, absent when Done only rests: nothing leaves the flow then
  onChange(source: TemplateSource): void;
}

/** One source against the template's stages (#368): the columns whose tasks enter each, the column a task is moved to as it arrives, and what
 * happens in the source once the flow is over. */
export function SourceColumnsTable({ row, source, names, present, isSilent, endsAfter, onChange }: SourceColumnsTableProps) {
  const id = useId();
  const set = (stage: TemplateStage, patch: Partial<StageColumns>): void => onChange({ ...source, columns: { ...source.columns, [stage]: { from: [], ...source.columns[stage], ...patch } } });
  const listed = (column?: string) => [...row.columns, ...(column === undefined || row.columns.includes(column) ? [] : [column])].map((value) => ({ value, label: value }));
  const ends = SOURCE_ACTIONS[row.type].filter((type): type is EndType => type !== 'move');
  return (
    <div className="flex flex-col gap-1.5 text-[13px]">
      <div aria-hidden className={`${COLUMNS} text-muted-foreground text-xs`}><span>{t('template.sources.stage')}</span><span>{t('template.sources.from')}</span><span>{t('template.sources.move')}</span></div>
      {present.map((stage) => {
        const label = { stage: names[stage], source: row.name };
        return (
          <div key={stage} className={COLUMNS}>
            <span title={names[stage]} className="truncate">{names[stage]}</span>
            <MultiSelect inDialog ariaLabel={t('template.sources.fromLabel', label)} placeholder={t('template.sources.noColumn')} value={source.columns[stage]?.from ?? []} options={[...row.columns]} onChange={(from) => set(stage, { from })} />
            <PickOne label={t('template.sources.moveLabel', label)} none={t('template.sources.noMove')} value={source.columns[stage]?.move} options={listed(source.columns[stage]?.move)} onChange={(move) => set(stage, { move })} />
          </div>
        );
      })}
      {isSilent && <p role="alert" className="text-destructive text-xs">{t('template.error.silent', { source: row.name })}</p>}
      {row.error !== undefined && <p role="alert" className="text-destructive text-xs">{row.error}</p>}
      {endsAfter !== undefined && (
        <div className="mt-1.5 grid grid-cols-2 items-center gap-x-3 gap-y-1 border-t pt-3">
          <span id={id}>{t('template.sources.end', { stage: endsAfter, source: row.name })}</span>
          <PickOne
            labelledBy={id} describedBy={`${id}-hint`} none={t('template.sources.noEnd')} value={source.end}
            options={ends.map((type) => ({ value: type, label: actionLabel({ type }, row.type) }))} onChange={(end) => onChange({ ...source, end: end as EndType | undefined })}
          />
          <span id={`${id}-hint`} className="col-start-2 text-muted-foreground text-xs">{t('template.sources.endHint')}</span>
        </div>
      )}
    </div>
  );
}
