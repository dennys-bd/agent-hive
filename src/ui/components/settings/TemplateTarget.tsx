import { useId } from 'react';
import { REFUSAL } from '@/components/settings/FlowRow';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { Target } from '@/hooks/use-flow-template';
import { t, tPlural } from '@/i18n';
import type { FlowDraft } from '@/lib/settings-flows';

export interface TemplateTargetProps {
  target: Target; canReplace: boolean; // false for the empty flow, which is always a new one
  name: string; nameError?: string; renamed: readonly string[]; // the stages whose name another flow has, as they enter
  flows: readonly FlowDraft[]; flowId: string; taskCount: number; refusal?: string;
  onTarget(target: Target): void; onName(name: string): void; onFlow(id: string): void;
}

const BODY = 'flex flex-col gap-1.5 pl-[22px]';
const HINT = 'text-pretty text-muted-foreground text-xs';

function AddBody({ name, nameError, renamed, onName }: Pick<TemplateTargetProps, 'name' | 'nameError' | 'renamed' | 'onName'>) {
  const id = useId();
  return (
    <div className={BODY}>
      <Input aria-label={t('settings.flows.newName')} placeholder={t('template.target.name')} aria-invalid={nameError !== undefined} aria-describedby={`${id}-error ${id}-names`} value={name} spellCheck={false} autoComplete="off" className="h-8 text-[13px]" onChange={(e) => onName(e.target.value)} />
      {nameError !== undefined && <p id={`${id}-error`} role="alert" className={REFUSAL}>{nameError}</p>}
      {renamed.length > 0 && <p id={`${id}-names`} className={HINT}>{tPlural('template.target.renamed', renamed.length, { list: renamed.join(', ') })}</p>}
      <p className={HINT}>{t('template.target.entry')}</p>
    </div>
  );
}

function ReplaceBody({ flows, flowId, taskCount, refusal, onFlow }: Pick<TemplateTargetProps, 'flows' | 'flowId' | 'taskCount' | 'refusal' | 'onFlow'>) {
  return (
    <div className={BODY}>
      <Select value={flowId} onValueChange={onFlow}>
        <SelectTrigger size="sm" className="w-full" aria-label={t('template.target.flow')}><SelectValue /></SelectTrigger>
        <SelectContent>{flows.map((flow) => <SelectItem key={flow.id} value={flow.id}>{flow.name.trim() || t('settings.flows.unnamed')}</SelectItem>)}</SelectContent>
      </Select>
      {refusal === undefined
        ? <p className={HINT}>{[t('template.target.keeps'), ...(taskCount === 0 ? [] : [tPlural('template.target.tasks', taskCount, { n: taskCount })])].join(' · ')}</p>
        : <p role="alert" className={REFUSAL}>{refusal}</p>}
    </div>
  );
}

/** Where a template goes in Settings (#368): a flow of its own, or the place of one flow's stages. */
export function TemplateTarget({ target, canReplace, name, nameError, renamed, flows, flowId, taskCount, refusal, onTarget, onName, onFlow }: TemplateTargetProps) {
  const id = useId();
  const radio = (value: Target, label: string) => (
    <div className="flex items-center gap-2 text-[13px]"><RadioGroupItem id={`${id}-${value}`} value={value} /><label htmlFor={`${id}-${value}`}>{label}</label></div>
  );
  return (
    <div className="flex flex-col gap-2.5">
      <h3 id={id} className="font-semibold text-sm">{t('template.target')}</h3>
      <RadioGroup aria-labelledby={id} value={target} onValueChange={(value) => onTarget(value as Target)}>
        {radio('add', t('template.target.add'))}
        {target === 'add' && <AddBody name={name} nameError={nameError} renamed={renamed} onName={onName} />}
        {canReplace && radio('replace', t('template.target.replace'))}
        {target === 'replace' && <ReplaceBody flows={flows} flowId={flowId} taskCount={taskCount} refusal={refusal} onFlow={onFlow} />}
      </RadioGroup>
    </div>
  );
}
