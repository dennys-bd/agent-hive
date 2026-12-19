import { CircleAlertIcon } from 'lucide-react';
import { useState } from 'react';
import type { TemplateOptions, TemplateSource, TemplateStage } from '../../../flow-templates';
import { SourceColumnsTable } from '@/components/flow-template/SourceColumnsTable';
import type { StageNames } from '@/components/flow-template/StageLine';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { t } from '@/i18n';
import type { TemplateSourceRow } from '@/lib/template-choices';

interface TemplateSourcesProps { rows: readonly TemplateSourceRow[]; options: TemplateOptions; names: StageNames; present: readonly TemplateStage[]; silent: readonly string[]; onChange(rowId: string, source: TemplateSource): void }

/** The sources' columns (#368): one table, behind a tab per source when there are several. A tab whose source no stage reads says so. */
export function TemplateSources({ rows, options, names, present, silent, onChange }: TemplateSourcesProps) {
  const [open, setOpen] = useState('');
  const row = rows.find((r) => r.id === open) ?? rows[0];
  if (row === undefined) return null;
  const ends = { delete: names.done, rest: undefined, none: names.review }[options.done];
  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex items-center gap-3">
        <h3 className="flex-1 font-semibold text-sm">{rows.length === 1 ? t('template.sources.one', { source: row.name }) : t('template.sources.title')}</h3>
        {rows.length > 1 && (
          <ToggleGroup type="single" variant="outline" size="sm" aria-label={t('template.sources.pick')} value={row.id} onValueChange={(id) => { if (id) setOpen(id); }}>
            {rows.map((r) => (
              <ToggleGroupItem key={r.id} value={r.id}>{r.name}{silent.includes(r.id) && <CircleAlertIcon role="img" aria-label={t('template.sources.silent', { source: r.name })} className="text-destructive" />}</ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
      </div>
      <p className="text-pretty text-muted-foreground text-xs">{t('template.sources.hint')}</p>
      <SourceColumnsTable key={row.id} row={row} source={options.sources[row.id] ?? { columns: {} }} names={names} present={present} isSilent={silent.includes(row.id)} endsAfter={ends} onChange={(source) => onChange(row.id, source)} />
    </section>
  );
}
