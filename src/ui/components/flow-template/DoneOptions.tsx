import { useId } from 'react';
import type { DoneChoice, TemplateOptions } from '../../../flow-templates';
import type { StageNames } from '@/components/flow-template/StageLine';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { t } from '@/i18n';

interface DoneOptionsProps { options: TemplateOptions; names: StageNames; isAfterBad: boolean; onChange(patch: Partial<Pick<TemplateOptions, 'done' | 'after'>>): void }

function Choice({ value, label, text }: { value: DoneChoice; label: string; text: string }) {
  const id = useId();
  return (
    <div className="flex items-start gap-2 text-[13px] leading-[18px]">
      <RadioGroupItem id={id} value={value} aria-describedby={`${id}-text`} className="mt-0.5" />
      <div className="flex flex-col">
        <label htmlFor={id}>{label}</label>
        <span id={`${id}-text`} className="text-muted-foreground text-xs">{text}</span>
      </div>
    </div>
  );
}

/** How the flow ends (#368): Done deletes the activity after a delay, only rests, or is not there. */
export function DoneOptions({ options: { done, after }, names, isAfterBad, onChange }: DoneOptionsProps) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <span id={id} className="font-medium">{names.done}</span>
      <RadioGroup aria-labelledby={id} value={done} onValueChange={(value) => onChange({ done: value as DoneChoice })}>
        <div className="flex items-center gap-3">
          <div className="flex-1"><Choice value="delete" label={t('template.done.delete')} text={t('template.done.delete.text')} /></div>
          {/* hidden in place, so the rows do not move when the choice does */}
          <div className={done === 'delete' ? 'flex items-center gap-2' : 'invisible flex items-center gap-2'}>
            <label htmlFor={`${id}-after`} className="text-muted-foreground text-xs">{t('template.done.after')}</label>
            <Input
              id={`${id}-after`} value={after} placeholder={t('template.done.atOnce')} title="30m, 12h, 5d" spellCheck={false} autoComplete="off" className="h-8 w-20 font-mono text-xs"
              aria-invalid={isAfterBad} aria-describedby={isAfterBad ? `${id}-error` : undefined} onChange={(e) => onChange({ after: e.target.value })}
            />
          </div>
        </div>
        {isAfterBad && <p id={`${id}-error`} role="alert" className="self-end text-right text-destructive text-xs">{t('template.error.after')}</p>}
        <Choice value="rest" label={t('template.done.rest', { ...names })} text={t('template.done.rest.text')} />
        <Choice value="none" label={t('template.done.none')} text={t('template.done.none.text', { ...names })} />
      </RadioGroup>
    </div>
  );
}
