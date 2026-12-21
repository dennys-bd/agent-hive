import { useMemo } from 'react';
import { parseTemplate } from '../../../template';
import type { LintAnnotation } from '../../../template-lint';
import { valueFor, valueSource, type Variable } from '../../../template-variables';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';
import { t } from '@/i18n';
import { problemWords, sourceWords, type ValueLine, valueLine } from '@/lib/variable-view';
import { renderFor, type WorkspaceRenders } from '@/lib/workspace-values';

export interface VariableListProps {
  text: string; values: WorkspaceRenders; workspaces: readonly string[]; viewAs?: string; // a workspace's preview: the others' lines are dimmed
  findings(name: string): readonly LintAnnotation[]; onFinding(finding: LintAnnotation): void;
}
interface CardProps extends Pick<VariableListProps, 'values' | 'workspaces' | 'viewAs' | 'onFinding'> { name: string; variable?: Variable; bodyLine: number; findings: readonly LintAnnotation[] }

const MUTED = 'text-muted-foreground';
const TONE: Record<ValueLine['tone'], string> = { set: 'font-mono', none: MUTED, bad: 'font-mono text-destructive' };

// square · value · where it comes from; what is wrong with a value reads under the card's lines, once, with the workspaces it is in
function WorkspaceLine({ variable, values, workspace, isDimmed }: { variable: Variable; values: WorkspaceRenders; workspace: string; isDimmed: boolean }) {
  const levels = renderFor(values, workspace);
  const line = valueLine(variable, levels);
  const isWrong = line.tone === 'bad' && valueFor(variable, levels) !== null;
  const note = line.tone === 'bad' ? (isWrong && sourceWords(valueSource(variable, levels))) : line.note;
  return (
    <div className={`grid min-h-5 grid-cols-[8px_minmax(0,1fr)_auto] items-center gap-1.5 text-xs ${isDimmed ? 'opacity-40' : ''}`}>
      <WorkspaceSquare name={workspace} title={workspace} />
      <span title={`${variable.name} · ${workspace}`} className={`truncate ${TONE[line.tone]}`}>{line.text}</span>
      {note && <span className={MUTED}>{note}</span>}
    </div>
  );
}

function findingWords(finding: LintAnnotation, { variable, values, workspaces }: CardProps): string {
  const named = finding.workspaces ?? [];
  if (finding.check === 'unused') return t('plugins.variables.lint.unused');
  if (finding.check === 'required') return named.length === workspaces.length ? t('plugins.variables.lint.requiredAll') : t('plugins.variables.lint.required', { workspaces: named.join(', ') });
  const [first] = named;
  const problem = variable === undefined || first === undefined ? undefined : problemWords(variable, valueFor(variable, renderFor(values, first)));
  return [problem ?? t('plugins.variables.lint.invalid'), named.join(', ')].join(' · ');
}

function FindingDot({ findings }: { findings: readonly LintAnnotation[] }) {
  if (findings.length === 0) return null;
  return <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${findings.some((f) => f.severity === 'red') ? 'bg-destructive' : 'bg-waiting'}`} />;
}

// One name of the header (#1262): whose variable it is, what each workspace reads, and what the lint found, whose click opens its line
function Card(props: CardProps) {
  const { name, variable, values, workspaces, viewAs, bodyLine, findings, onFinding } = props;
  const isRed = findings.some((f) => f.severity === 'red');
  return (
    <li aria-label={name} className={`flex flex-col gap-1 rounded-md border px-2 py-1.5 ${isRed ? 'border-destructive/30' : ''}`}>
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 break-words font-mono font-semibold">{name}</span>
        {variable && <span className={`min-w-0 flex-1 ${MUTED}`}>{t(variable.owner === 'hive' ? 'variables.owner.hive' : 'variables.owner.yours')}</span>}
        <FindingDot findings={findings} />
      </div>
      {variable && workspaces.map((workspace) => (
        <WorkspaceLine key={workspace} variable={variable} values={values} workspace={workspace} isDimmed={viewAs !== undefined && viewAs !== workspace} />
      ))}
      {variable === undefined && <span className="text-destructive">{t('plugins.variables.lint.undefined')}</span>}
      {findings.map((finding) => (
        <button
          key={finding.check} type="button" title={t(finding.line < bodyLine ? 'plugins.variables.seeHeader' : 'plugins.variables.seeText')} onClick={() => onFinding(finding)}
          className={`self-start text-left hover:underline ${finding.severity === 'red' ? 'text-destructive' : 'text-waiting'}`}
        >{findingWords(finding, props)}</button>
      ))}
    </li>
  );
}

/** The names the open header lists (#321, #1262), read only: a variable and its values are edited in Settings. The parse is memoised on the
 * text, since the list renders on every keystroke. */
export function VariableList({ text, values, workspaces, viewAs, findings, onFinding }: VariableListProps) {
  const parsed = useMemo(() => parseTemplate(text), [text]);
  const [headerError] = parsed.errors;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3 text-xs">
      <span className={MUTED}>{t('files.tab.variables')}</span>
      {headerError && <p className="text-destructive">{t('plugins.variables.headerError', { line: headerError.line })}</p>}
      {!headerError && parsed.variables.length === 0 && <p className={MUTED}>{t('plugins.variables.empty')}</p>}
      {!headerError && parsed.variables.length > 0 && (
        <ul aria-label={t('files.tab.variables')} className="flex flex-col gap-1">
          {parsed.variables.map(({ name }) => (
            <Card
              key={name} name={name} variable={values.definitions.find((v) => v.name === name)} values={values} workspaces={workspaces} viewAs={viewAs}
              bodyLine={parsed.bodyLine} findings={findings(name)} onFinding={onFinding}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
