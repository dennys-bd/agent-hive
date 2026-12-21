import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { Variable } from '../../../template-variables';
import type { VariableKind, VariablesRead, VariableUse } from '../../../types';
import { Confirm } from '@/components/Confirm';
import { ChoiceSelect } from '@/components/settings/ChoiceSelect';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';
import type { VariableForms } from '@/hooks/use-variable-forms';
import { type MessageKey, t } from '@/i18n';
import { acceptedWords } from '@/lib/integer-variable';
import { isHeld, levelsOf, limitProblem, ruleOf, type VariableDraft, variableOf } from '@/lib/variable-form';
import { problemWords, useWords, valueLine, valueWords, yesNo } from '@/lib/variable-view';

type Form = NonNullable<VariableForms['form']>;
interface PartProps { form: Form; change(patch: Partial<VariableDraft>): void }
interface ControlProps { draft: VariableDraft; raw: string; label: string; empty: string; problem?: string; onChange(raw: string): void }

const INPUT = 'h-8 font-mono text-[13px]';
const FIXED = 'text-[13px] leading-8';
const TYPES: readonly [VariableKind, MessageKey][] = [['text', 'variables.type.text'], ['list', 'variables.type.list'], ['boolean', 'variables.type.boolean'], ['integer', 'variables.type.integer']];

function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-3">
      <span className="flex min-w-0 items-center gap-2 self-start text-muted-foreground text-xs leading-8">{label}</span>
      <div className="flex min-w-0 flex-col gap-1">{children}</div>
    </div>
  );
}

// A menu for a list or a yes/no, a text field for the rest, with what is wrong under it. A number is a text field too: a number input shows a
// wrong text as empty
function ValueControl({ draft, raw, label, empty, problem, onChange }: ControlProps) {
  const errorId = useId();
  return (
    <>
      {draft.type === 'list' || draft.type === 'boolean'
        ? <ChoiceSelect kind={draft.type} values={ruleOf(draft).values ?? []} raw={raw} label={label} emptyLabel={empty} describedBy={errorId} className={INPUT} onChange={onChange} />
        : <Input aria-label={label} aria-describedby={errorId} aria-invalid={problem !== undefined || undefined} inputMode={draft.type === 'integer' ? 'numeric' : undefined} value={raw} placeholder={empty} spellCheck={false} className={INPUT} onChange={(event) => onChange(event.target.value)} />}
      <span id={errorId} className="text-destructive text-xs empty:hidden">{problem}</span>
    </>
  );
}

function Part({ title, hint, children }: { title: MessageKey; hint: MessageKey; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="font-medium text-[13px]">{t(title)}</h3>
      <p className="text-muted-foreground text-xs">{t(hint)}</p>
      {children}
    </section>
  );
}

function Values({ form: { draft, variable }, read, change }: PartProps & { read: VariablesRead }) {
  const shown = variableOf(draft, variable);
  const problemIn = (workspace: string): string | undefined => {
    const line = valueLine(shown, levelsOf(draft, variable, read, workspace));
    return line.tone === 'bad' ? line.note : undefined;
  };
  const { globals } = levelsOf(draft, variable, read, '');
  const hivesOwn = variable?.owner === 'hive' && variable.default !== null ? t('variables.form.useHives', { value: valueWords(variable.default) }) : t('variables.none');
  return (
    <Part title="variables.form.values" hint="variables.form.values.hint">
      <Field label={t('variables.form.global')}>
        <ValueControl draft={draft} raw={draft.global} label={t('variables.form.global.label')} empty={hivesOwn} problem={Object.hasOwn(globals, draft.name) ? problemWords(shown, globals[draft.name]) : undefined} onChange={(global) => change({ global })} />
      </Field>
      {Object.entries(draft.workspaces).map(([workspace, raw]) => (
        <Field key={workspace} label={<><WorkspaceSquare name={workspace} /><span className="truncate">{workspace}</span></>}>
          <ValueControl
            draft={draft} raw={raw} label={t('variables.form.workspace.label', { workspace })} empty={t('variables.form.useGlobal')} problem={problemIn(workspace)}
            onChange={(next) => change({ workspaces: { ...draft.workspaces, [workspace]: next } })}
          />
        </Field>
      ))}
    </Part>
  );
}

// What a type holds beside its name: a list's options, a number's limits
function TypeFields({ form: { draft }, change }: PartProps) {
  const errorId = useId();
  if (draft.type === 'list') {
    return <Field label={t('variables.form.options')}><Textarea aria-label={t('variables.form.options')} value={draft.values} spellCheck={false} className="min-h-20 font-mono md:text-[13px]" onChange={(event) => change({ values: event.target.value })} /></Field>;
  }
  if (draft.type !== 'integer') return null;
  return (['min', 'max'] as const).map((key) => {
    const problem = limitProblem(draft, key);
    return (
      <Field key={key} label={t(`variables.form.${key}`)}>
        <Input aria-label={t(`variables.form.${key}`)} aria-describedby={`${errorId}${key}`} aria-invalid={problem !== undefined || undefined} inputMode="numeric" value={draft[key]} placeholder={t('variables.form.noLimit')} className={INPUT} onChange={(event) => change({ [key]: event.target.value })} />
        <span id={`${errorId}${key}`} className="text-destructive text-xs empty:hidden">{problem && t(problem)}</span>
      </Field>
    );
  });
}

// The type's own buttons keep the values typed: one the new type refuses shows red. The limits are the old type's, so they go
function OwnDefinition({ form, change }: PartProps) {
  const { draft } = form;
  return (
    <>
      <Field label={t('variables.form.type')}>
        <fieldset aria-label={t('variables.form.type')} className="m-0 flex w-fit gap-0.5 rounded-md bg-accent p-0.5">
          {TYPES.map(([type, key]) => (
            <Button key={type} type="button" size="sm" variant="ghost" aria-pressed={type === draft.type} className="h-7 aria-pressed:bg-background aria-pressed:shadow-sm" onClick={() => { if (type !== draft.type) change({ type, min: '', max: '' }); }}>{t(key)}</Button>
          ))}
        </fieldset>
      </Field>
      <TypeFields form={form} change={change} />
      <Field label={t('variables.form.required')}>
        <span className="flex h-8 items-center"><Switch checked={draft.isRequired} aria-label={t('variables.form.required')} onCheckedChange={(isRequired) => change({ isRequired })} /></span>
      </Field>
    </>
  );
}

function typeWords({ type, values, min, max }: Variable): string {
  if (type === 'integer') return acceptedWords({ min, max });
  return [t(TYPES.find(([each]) => each === type)?.[1] ?? 'variables.type.text'), ...(values === undefined ? [] : [values.join(', ')])].join(' · ');
}

function Definition({ form, uses, change }: PartProps & { uses: readonly VariableUse[] }) {
  const { variable } = form;
  const isHives = variable?.owner === 'hive';
  return (
    <Part title="variables.form.definition" hint={isHives ? 'variables.form.definition.hive' : 'variables.form.definition.yours'}>
      {isHives ? (
        <>
          <Field label={t('variables.form.type')}><span className={FIXED}>{typeWords(variable)}</span></Field>
          <Field label={t('variables.form.required')}><span className={FIXED}>{yesNo(variable.required)}</span></Field>
        </>
      ) : <OwnDefinition form={form} change={change} />}
      {variable && <Field label={t('variables.usedIn')}><span className="py-1.5 text-[13px] leading-5">{uses.length === 0 ? t('variables.form.unused') : uses.map(useWords).join(', ')}</span></Field>}
    </Part>
  );
}

// The name: typed for a new variable, a title for a saved one, which no rename route changes
function Top({ form: { draft, variable }, refused, into, change }: PartProps & { refused?: string; into?: string }) {
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (refused !== undefined) input.current?.focus(); }, [refused]);
  if (variable !== undefined) return <h2 className="font-medium font-mono text-[13px]">{variable.name}</h2>;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Input ref={input} aria-label={t('variables.form.name')} aria-describedby={errorId} aria-invalid={refused !== undefined || undefined} value={draft.name} placeholder={t('variables.form.name')} spellCheck={false} className={`${INPUT} w-64`} onChange={(event) => change({ name: event.target.value })} />
      <span id={errorId} role="alert" className="text-destructive text-xs">{refused}</span>
      {into !== undefined && <span className="text-muted-foreground text-xs">{t('variables.form.into', { template: into })}</span>}
    </div>
  );
}

function Actions({ forms, form, uses }: { forms: VariableForms; form: Form; uses: readonly VariableUse[] }) {
  const [isAsking, setAsking] = useState(false);
  const { variable, draft, saved } = form;
  const still = uses.length === 0 ? '' : ` ${t('variables.remove.uses', { uses: uses.map(useWords).join(', ') })}`;
  return (
    <div className="col-span-full flex items-center gap-2">
      <Button type="submit" size="sm" disabled={forms.isSaving || isHeld(draft, saved)}>{t(variable === undefined ? 'variables.form.create' : 'variables.form.save')}</Button>
      <Button type="button" size="sm" variant="outline" disabled={forms.isSaving} onClick={forms.cancel}>{t('variables.form.cancel')}</Button>
      <span role="alert" className="min-w-0 text-destructive text-xs">{forms.refusal?.isName === false && forms.refusal.text}</span>
      {variable?.owner === 'user' && <Button type="button" size="sm" variant="outline" className="ml-auto text-destructive" disabled={forms.isSaving} onClick={() => setAsking(true)}>{t('variables.remove')}</Button>}
      <Confirm open={isAsking} onOpenChange={setAsking} danger title={t('variables.remove.title', { name: draft.name })} message={`${t('variables.remove.message')}${still}`} confirmLabel={t('variables.remove')} onConfirm={forms.remove} />
    </div>
  );
}

/** A variable's form (#1262), in its row's place: its values, its definition when it is the user's, its save and its removal. */
export function VariableForm({ forms, form, read, uses }: { forms: VariableForms; form: Form; read: VariablesRead; uses: readonly VariableUse[] }) {
  const element = useRef<HTMLFormElement>(null);
  useEffect(() => { element.current?.querySelector<HTMLElement>('input, [role="combobox"]')?.focus(); }, []);
  const change = (patch: Partial<VariableDraft>): void => forms.change({ ...form.draft, ...patch });
  const { variable } = form;
  return (
    <form
      ref={element} aria-label={variable === undefined ? t('variables.form.new') : t('variables.form.edit', { name: variable.name })} className="flex flex-col gap-4 px-5 py-4"
      onSubmit={(event) => { event.preventDefault(); if (!forms.isSaving && !isHeld(form.draft, form.saved)) void forms.save(); }}
    >
      <Top form={form} refused={forms.refusal?.isName ? forms.refusal.text : undefined} into={forms.into} change={change} />
      <div className="grid grid-cols-2 gap-8">
        <Values form={form} read={read} change={change} />
        <Definition form={form} uses={uses} change={change} />
      </div>
      <Actions forms={forms} form={form} uses={uses} />
    </form>
  );
}
