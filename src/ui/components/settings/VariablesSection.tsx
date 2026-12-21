import type { Variable } from '../../../template-variables';
import type { VariablesRead, VariableUse } from '../../../types';
import { BuiltInCard } from '@/components/settings/BuiltInCard';
import { Button } from '@/components/ui/button';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';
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
function VariableRow({ variable, read, workspaces }: { variable: Variable; read: VariablesRead; workspaces: readonly string[] }) {
  const names = useNames(usesOf(read, variable.name));
  return (
    <span className="grid grid-cols-[160px_minmax(0,1fr)_200px] items-start gap-4 px-5 py-2.5 text-left">
      <span className="flex min-w-0 flex-col gap-1">
        <span className="break-words font-medium font-mono text-[13px]">{variable.name}</span>
        <span className="text-muted-foreground text-xs">{t(variable.owner === 'hive' ? 'variables.owner.hive' : 'variables.owner.yours')}</span>
      </span>
      <span className="flex min-w-0 flex-col gap-1">
        {workspaces.map((workspace) => <WorkspaceLine key={workspace} workspace={workspace} line={valueLine(variable, renderFor(read, workspace))} />)}
      </span>
      <span className="text-muted-foreground text-xs leading-5">{names.length === 0 ? t('variables.unused') : <><span className="sr-only">{t('variables.usedIn')} </span>{names.join(', ')}</>}</span>
    </span>
  );
}

interface VariablesSectionProps { variables: Variables; workspaces: readonly string[]; onSection(section: SettingsSection): void }

/** Settings › variables (#1262): the Hive's and the user's, what each workspace reads, and the built-ins. */
export function VariablesSection({ variables, workspaces, onSection }: VariablesSectionProps) {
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
        {read && (
          <ul aria-label={t('settings.section.variables')} className="flex flex-col divide-y">
            {read.definitions.map((variable) => (
              <li key={variable.name} id={rowAnchor(variable.name)} aria-label={variable.name}><VariableRow variable={variable} read={read} workspaces={workspaces} /></li>
            ))}
          </ul>
        )}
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
