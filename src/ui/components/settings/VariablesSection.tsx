import { useEffect } from 'react';
import type { Variable } from '../../../template-variables';
import type { VariablesRead, VariableUse } from '../../../types';
import { BuiltInCard } from '@/components/settings/BuiltInCard';
import { Button } from '@/components/ui/button';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';
import { VariableForm } from '@/components/settings/VariableForm';
import type { VariableForms } from '@/hooks/use-variable-forms';
import type { Variables } from '@/hooks/use-variables';
import { t } from '@/i18n';
import { type SettingEntry, settingAnchor, settingEntry } from '@/lib/settings-search';
import type { SettingsSection } from '@/lib/settings-sections';
import { useNames, type ValueLine, valueLine } from '@/lib/variable-view';
import { renderFor } from '@/lib/workspace-values';

const NO_USES: readonly VariableUse[] = [];
const TONE: Record<ValueLine['tone'], string> = { set: 'font-mono', none: 'text-muted-foreground', bad: 'font-mono text-destructive' };
export const rowAnchor = (name: string): string => settingAnchor('settings.section.variables', name);
export const usesOf = (read: VariablesRead, name: string): readonly VariableUse[] => (Object.hasOwn(read.uses, name) ? read.uses[name] : NO_USES);

function WorkspaceLine({ workspace, line }: { workspace: string; line: ValueLine }) {
  return (
    <span className="grid min-h-5 grid-cols-[104px_minmax(0,max-content)_auto] items-center justify-start gap-2">
      <span className="flex min-w-0 items-center gap-2 text-muted-foreground text-xs"><WorkspaceSquare name={workspace} /><span className="truncate">{workspace}</span></span>
      <span className={`truncate text-[13px] ${TONE[line.tone]}`}>{line.text}</span>
      {line.note && <span className={`text-xs ${line.tone === 'bad' ? 'text-destructive' : 'text-muted-foreground'}`}>{line.note}</span>}
    </span>
  );
}

// A variable's row: its name and whose it is, a line per workspace, who reads it
function ownerWords(variable: Variable, isUnsaved: boolean): string {
  if (isUnsaved) return t('variables.unsaved');
  return t(variable.owner === 'hive' ? 'variables.owner.hive' : 'variables.owner.yours');
}

interface RowProps { variable: Variable; read: VariablesRead; workspaces: readonly string[]; isUnsaved: boolean; onOpen(): void }

function VariableRow({ variable, read, workspaces, isUnsaved, onOpen }: RowProps) {
  const names = useNames(usesOf(read, variable.name));
  return (
    <button type="button" onClick={onOpen} className="grid w-full grid-cols-[160px_minmax(0,1fr)_200px] items-start gap-4 px-5 py-2.5 text-left hover:bg-accent/50">
      <span className="flex min-w-0 flex-col gap-1">
        <span className="break-words font-medium font-mono text-[13px]"><span className="sr-only">{t('variables.edit')} </span>{variable.name}</span>
        <span className="text-muted-foreground text-xs">{ownerWords(variable, isUnsaved)}</span>
      </span>
      <span className="flex min-w-0 flex-col gap-1">
        {workspaces.map((workspace) => <WorkspaceLine key={workspace} workspace={workspace} line={valueLine(variable, renderFor(read, workspace))} />)}
      </span>
      <span className="text-muted-foreground text-xs leading-5">{names.length === 0 ? t('variables.unused') : <><span className="sr-only">{t('variables.usedIn')} </span>{names.join(', ')}</>}</span>
    </button>
  );
}

export const ADD_VARIABLE = 'settings-add-variable'; // the header's button: where the focus goes when no row can take it

// A new variable's form or, left with changes, the line that opens it again
function NewRow({ forms, read }: { forms: VariableForms; read: VariablesRead }) {
  const { form, kept } = forms;
  if (form !== undefined && form.variable === undefined) return <li><VariableForm forms={forms} form={form} read={read} uses={NO_USES} /></li>;
  if (kept === undefined) return null;
  return (
    <li>
      <button type="button" className="flex w-full flex-col gap-1 px-5 py-2.5 text-left hover:bg-accent/50" onClick={() => forms.show('')}>
        <span className="font-medium font-mono text-[13px]">{kept.name || t('variables.form.new')}</span>
        <span className="text-muted-foreground text-xs">{t('variables.unsaved')}</span>
      </button>
    </li>
  );
}

function VariableRows({ forms, read, workspaces }: { forms: VariableForms; read: VariablesRead; workspaces: readonly string[] }) {
  const { form, closed } = forms;
  // A form closed gives the focus to its row, or to the row after a removed one's
  useEffect(() => {
    if (closed === undefined) return;
    const row = closed.name === undefined ? null : document.getElementById(rowAnchor(closed.name));
    (row?.querySelector('button') ?? document.getElementById(ADD_VARIABLE))?.focus();
  }, [closed]);
  return (
    <ul aria-label={t('settings.section.variables')} className="flex flex-col divide-y">
      <NewRow forms={forms} read={read} />
      {read.definitions.map((variable) => (
        <li key={variable.name} id={rowAnchor(variable.name)} aria-label={variable.name}>
          {form?.variable?.name === variable.name
            ? <VariableForm forms={forms} form={form} read={read} uses={usesOf(read, variable.name)} />
            : <VariableRow variable={variable} read={read} workspaces={workspaces} isUnsaved={forms.isUnsaved(variable.name)} onOpen={() => forms.show(variable.name)} />}
        </li>
      ))}
    </ul>
  );
}

interface VariablesSectionProps { variables: Variables; forms: VariableForms; workspaces: readonly string[]; onSection(section: SettingsSection): void }

/** Settings › variables (#1262): the Hive's and the user's, what each workspace reads, and the built-ins. */
export function VariablesSection({ variables, forms, workspaces, onSection }: VariablesSectionProps) {
  const { read, hasFailed } = variables;
  return (
    <>
      <section id={settingAnchor('settings.section.variables')} aria-label={t('settings.section.variables')} className="rounded-xl border bg-card shadow-sm">
        {read === undefined && !hasFailed && <p className="px-5 py-3 text-muted-foreground text-xs">{t('settings.variables.loading')}</p>}
        {hasFailed && (
          <p role="alert" className="flex items-center gap-2 px-5 py-3 text-destructive text-xs">
            {t('settings.variables.readFailed')}
            <Button type="button" size="sm" variant="outline" onClick={() => void variables.reload()}>{t('task.retry')}</Button>
          </p>
        )}
        {read && <VariableRows forms={forms} read={read} workspaces={workspaces} />}
      </section>
      <BuiltInCard workspaces={workspaces} builtIns={read?.builtIns ?? {}} onSection={onSection} />
    </>
  );
}

/** Its entries of the Settings search: the names join once the section has read them. */
export const searchEntries = (names: readonly string[]): SettingEntry[] => [
  settingEntry('settings.section.variables', 'variables'), settingEntry('variables.builtIns.title', 'variables'),
  ...names.map((name): SettingEntry => ({ label: { raw: name }, path: ['settings.section.variables'], view: { section: 'variables' }, anchor: rowAnchor(name) })),
];
