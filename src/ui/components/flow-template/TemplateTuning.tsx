import { type ReactNode, useId } from 'react';
import type { TemplateOptions } from '../../../flow-templates';
import { DoneOptions } from '@/components/flow-template/DoneOptions';
import type { StageNames } from '@/components/flow-template/StageLine';
import { Switch } from '@/components/ui/switch';
import { t } from '@/i18n';
import type { CatalogPick } from '@/lib/template-choices';

type Switches = Omit<TemplateOptions, 'sources'>;
interface TemplateTuningProps { pick: CatalogPick; options: TemplateOptions; names: StageNames; isAfterBad: boolean; onChange(patch: Partial<Switches>): void }
interface OptionRowProps { name: string; text: string; toggle?: ReactNode; more?: ReactNode; children?: ReactNode }

const ROW = 'grid grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-3 py-2.5 text-sm not-last:border-b';

function OptionRow({ name, text, toggle, more, children }: OptionRowProps) {
  return (
    <div className={ROW}>
      {toggle ?? <span />}
      <div className="flex min-w-0 flex-col">
        <span className="font-medium">{name}</span>
        <span className="text-pretty text-muted-foreground text-xs">{text}</span>
      </div>
      {more}
      {children}
    </div>
  );
}

function MoreSwitch({ label, checked, onChange }: { label: string; checked: boolean; onChange(checked: boolean): void }) {
  const id = useId();
  return <span className="flex items-center gap-2 text-[13px]"><Switch id={id} checked={checked} onCheckedChange={onChange} /><label htmlFor={id}>{label}</label></span>;
}

/** A template's stages that can change (#368), a row each, under "adjustments". */
export function TemplateTuning({ pick, options, names, isAfterBad, onChange }: TemplateTuningProps) {
  const isDelivery = pick === 'delivery';
  const toggle = (key: 'uiDesign' | 'ci' | 'evaluate', label: string): ReactNode => <Switch aria-label={label} checked={options[key]} onCheckedChange={(checked) => onChange({ [key]: checked })} />;
  return (
    <section className="flex flex-col gap-2.5">
      <h3 className="font-semibold text-sm">{t('template.tune')}</h3>
      <div className="flex flex-col rounded-md border">
        {isDelivery && (
          <>
            <OptionRow name={names.uiDesign} text={t('template.uiDesign.text', { ...names })} toggle={toggle('uiDesign', names.uiDesign)} />
            <OptionRow name={names.ci} text={t('template.ci.text', { ...names })} toggle={toggle('ci', names.ci)} />
            <OptionRow name={names.evaluate} text={t('template.evaluate.text', { ...names })} toggle={toggle('evaluate', names.evaluate)} />
          </>
        )}
        <OptionRow
          name={names.review} text={t(isDelivery ? 'template.review.more' : 'template.review.text')}
          more={isDelivery && (
            <div className="flex items-center gap-4">
              <MoreSwitch label={t('template.review.reviews')} checked={options.reviews} onChange={(reviews) => onChange({ reviews })} />
              <MoreSwitch label={t('template.review.merge')} checked={options.merge} onChange={(merge) => onChange({ merge })} />
            </div>
          )}
        />
        <div className={ROW}><span /><div className="col-span-2"><DoneOptions options={options} names={names} isAfterBad={isAfterBad} onChange={onChange} /></div></div>
      </div>
    </section>
  );
}
