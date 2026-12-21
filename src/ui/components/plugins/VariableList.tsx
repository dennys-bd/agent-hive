import { ArrowUpRightIcon, XIcon } from 'lucide-react';
import { type RefObject, useMemo, useRef } from 'react';
import { parseTemplate } from '../../../template';
import type { LintAnnotation } from '../../../template-lint';
import { valueFor, valueSource, type Variable } from '../../../template-variables';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { t } from '@/i18n';
import { problemWords, sourceWords, type ValueLine, valueLine } from '@/lib/variable-view';
import { renderFor, type WorkspaceRenders } from '@/lib/workspace-values';

export interface VariableListProps {
  text: string; values: WorkspaceRenders; workspaces: readonly string[]; viewAs?: string; // a workspace's preview: the others' lines are dimmed
  findings(name: string): readonly LintAnnotation[]; onFinding(finding: LintAnnotation): void;
  isOff: boolean; // the text is read only: the header cannot change, the way to Settings stays
  onList(name: string): void; onUnlist(name: string): void; onOpen(name: string): void; // onOpen: its form in Settings, '' for a new one's
}
interface CardProps extends Pick<VariableListProps, 'values' | 'workspaces' | 'viewAs' | 'onFinding' | 'isOff' | 'onOpen'> {
  name: string; variable?: Variable; bodyLine: number; findings: readonly LintAnnotation[]; onRemove(): void;
}

const MUTED = 'text-muted-foreground';
// The way to Settings covers the card; what is over it, × and the findings, sits above
const COVER = 'after:absolute after:inset-0 after:rounded-md';
const ABOVE = 'relative z-10';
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
  if (finding.check === 'undeclared') return t('plugins.variables.lint.undefined');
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

function CardActions({ name, variable, isOff, onOpen, onRemove }: Pick<CardProps, 'name' | 'variable' | 'isOff' | 'onOpen' | 'onRemove'>) {
  const go = t(variable === undefined ? 'plugins.variables.goCreate' : 'plugins.variables.goEdit', { name });
  const out = t('plugins.variables.unlist', { name });
  return (
    <span className="ml-auto flex shrink-0 items-center">
      <Button type="button" size="icon-xs" variant="ghost" aria-label={out} title={out} disabled={isOff} className={ABOVE} onClick={onRemove}><XIcon /></Button>
      <Button type="button" size="icon-xs" variant="ghost" data-go={name} aria-label={go} title={go} className={COVER} onClick={() => onOpen(name)}><ArrowUpRightIcon /></Button>
    </span>
  );
}

// One name of the header (#1262): whose variable it is, what each workspace reads, and what the lint found, whose click opens its line
function Card(props: CardProps) {
  const { name, variable, values, workspaces, viewAs, bodyLine, findings, onFinding } = props;
  const isRed = findings.some((f) => f.severity === 'red');
  return (
    <li aria-label={name} className={`relative flex flex-col gap-1 rounded-md border px-2 py-1.5 hover:bg-accent/50 ${isRed ? 'border-destructive/30' : ''}`}>
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 break-words font-mono font-semibold">{name}</span>
        {variable && <span className={`min-w-0 flex-1 ${MUTED}`}>{t(variable.owner === 'hive' ? 'variables.owner.hive' : 'variables.owner.yours')}</span>}
        <FindingDot findings={findings} />
        <CardActions name={name} variable={variable} isOff={props.isOff} onOpen={props.onOpen} onRemove={props.onRemove} />
      </div>
      {variable && workspaces.map((workspace) => (
        <WorkspaceLine key={workspace} variable={variable} values={values} workspace={workspace} isDimmed={viewAs !== undefined && viewAs !== workspace} />
      ))}
      {findings.map((finding) => (
        <button
          key={finding.check} type="button" title={t(finding.line < bodyLine ? 'plugins.variables.seeHeader' : 'plugins.variables.seeText')} onClick={() => onFinding(finding)}
          className={`${ABOVE} self-start text-left hover:underline ${finding.severity === 'red' ? 'text-destructive' : 'text-waiting'}`}
        >{findingWords(finding, props)}</button>
      ))}
    </li>
  );
}

interface AddProps extends Pick<VariableListProps, 'values' | 'isOff' | 'onList' | 'onOpen'> { listed: readonly string[]; onPicked(name: string): void; trigger: RefObject<HTMLButtonElement | null> }

// The variables the header does not list, and a new one in Settings. The focus goes to the card picked instead of back to the button; to
// Settings' form when that is what opens
function AddVariable({ values, isOff, listed, onList, onOpen, onPicked, trigger }: AddProps) {
  const picked = useRef<string>(undefined);
  const onCloseAutoFocus = (event: Event): void => {
    if (picked.current === undefined) return;
    event.preventDefault();
    onPicked(picked.current);
    picked.current = undefined;
  };
  const pick = (name: string, act: (name: string) => void): void => { picked.current = name; act(name); };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button ref={trigger} type="button" size="xs" variant="ghost" disabled={isOff}>{t('variables.add')}</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label={t('plugins.variables.list')} aria-labelledby={undefined} className="max-h-72" onCloseAutoFocus={onCloseAutoFocus}>
        {values.definitions.filter(({ name }) => !listed.includes(name)).map(({ name }) => (
          <DropdownMenuItem key={name} className="font-mono text-xs" onSelect={() => pick(name, onList)}>{name}</DropdownMenuItem>
        ))}
        <DropdownMenuItem className="text-xs" onSelect={() => pick('', onOpen)}>{t('plugins.variables.create')}<ArrowUpRightIcon aria-hidden="true" className="ml-auto size-3" /></DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The names the open header lists (#321, #1262), read only: a variable and its values are edited in Settings, where each card leads. "+
 * variable" and × change the list alone. The parse is memoised on the text, since the list renders on every keystroke. */
export function VariableList({ text, values, workspaces, viewAs, findings, onFinding, isOff, onList, onUnlist, onOpen }: VariableListProps) {
  const parsed = useMemo(() => parseTemplate(text), [text]);
  const root = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const [headerError] = parsed.errors;
  const names = parsed.variables.map(({ name }) => name);
  const focusCard = (name: string | undefined): void => ([...(root.current?.querySelectorAll<HTMLElement>('[data-go]') ?? [])].find((go) => go.dataset.go === name) ?? add.current)?.focus();
  const remove = (name: string): void => {
    onUnlist(name);
    focusCard(names[names.indexOf(name) + 1]); // its button goes with the card
  };
  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className={MUTED}>{t('files.tab.variables')}</span>
        <AddVariable values={values} isOff={isOff || headerError !== undefined} listed={names} onList={onList} onOpen={onOpen} onPicked={(name) => { if (name !== '') focusCard(name); }} trigger={add} />
      </div>
      {headerError && <p className="text-destructive">{t('plugins.variables.headerError', { line: headerError.line })}</p>}
      {!headerError && names.length === 0 && <p className={MUTED}>{t('plugins.variables.empty')}</p>}
      {!headerError && names.length > 0 && (
        <ul aria-label={t('files.tab.variables')} className="flex flex-col gap-1">
          {names.map((name) => (
            <Card
              key={name} name={name} variable={values.definitions.find((v) => v.name === name)} values={values} workspaces={workspaces} viewAs={viewAs}
              bodyLine={parsed.bodyLine} findings={findings(name)} onFinding={onFinding} isOff={isOff} onOpen={onOpen} onRemove={() => remove(name)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
