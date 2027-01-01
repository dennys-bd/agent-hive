import { type ReactNode, useId, useRef } from 'react';
import { toast } from '@/lib/toast';
import { EnvEditor } from '@/components/settings/EnvEditor';
import { GitForWindowsLine } from '@/components/settings/GitForWindowsLine';
import { MemorySection } from '@/components/settings/MemorySection';
import { ProposalRow } from '@/components/settings/ProposalRow';
import { WorkspaceBenchmarkPr } from '@/components/settings/WorkspaceBenchmarkPr';
import { WorkspaceColorPicker } from '@/components/settings/WorkspaceColorPicker';
import { WorkspaceLines, WslSwitch } from '@/components/settings/WorkspaceMachine';
import { WorkspaceFork } from '@/components/settings/WorkspaceFork';
import { WorkspaceMaxWorkers } from '@/components/settings/WorkspaceMaxWorkers';
import { WorkspaceNestedRepos } from '@/components/settings/WorkspaceNestedRepos';
import { WorkspaceRemoveButton } from '@/components/settings/WorkspaceRemoveButton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n';
import { type SavedWorkspace, useWorkspaceRows, type WorkspaceRows } from '@/hooks/use-workspace-rows';
import type { WorkspaceDraft } from '@/lib/settings-form';
import { settingAnchor } from '@/lib/settings-search';
import { nestedPaths, oldSetupPath } from '@/lib/settings-nested';
import { machineOf, placed } from '@/lib/workspace-row';
import type { State } from '../../../types';

interface WorkspacesEditorProps { workspaces: WorkspaceDraft[]; saved: readonly SavedWorkspace[]; state?: State; onChange(workspaces: WorkspaceDraft[]): void; onCapSaved(workspace: string, cap: number): void }
interface WorkspaceCardProps { row: WorkspaceDraft; n: number; rows: WorkspaceRows; canRemove: boolean; saved: boolean; state?: State; onCapSaved(cap: number): void }

const STEPS = ['copy', 'run', 'load', 'del'] as const;
const GRID = 'grid-cols-[auto_12.5rem_minmax(0,1fr)_auto_auto]';
const GRID_WSL = 'grid-cols-[auto_150px_minmax(0,1fr)_136px_auto_auto]'; // #1327: the switch between the folder and choose…
const isPaste = (event: Event): boolean => (event as InputEvent).inputType === 'insertFromPaste';

// Inside the viewer only (window.hive): the native folder picker (#202). A cancelled pick changes nothing; a failure is a toast.
function chooseFolder(pick: (path: string) => void): void {
  window.hive?.chooseFolder().then((picked) => { if (picked) pick(picked); }, (err: Error) => toast.error(err.message));
}

interface ScriptFieldsProps {
  script: 'setup' | 'teardown'; n: number; context: string; text: string; timeout: string; placeholder: string; timeoutPlaceholder: string; describedBy?: string;
  onText(text: string): void; onTimeout(timeout: string): void;
}

// A workspace's worktree script (#299, #654): the setup run once in each new worktree, or the teardown run in it before the Hive removes it;
// beside it each RUN's timeout as a timeout text (#511, empty = no limit); under both, the instructions it takes.
function ScriptFields({ script, n, context, text, timeout, placeholder, timeoutPlaceholder, describedBy, onText, onTimeout }: ScriptFieldsProps) {
  const id = useId();
  const label = t(`settings.workspaces.${script}`);
  // one visible label for both timeouts (#654); the accessible name adds the script's, so the two inputs never share one
  const timeoutLabel = t('settings.workspaces.stepTimeout');
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-[minmax(0,1fr)_9rem] items-start gap-3">
        <div id={settingAnchor(`settings.workspaces.${script}`, context)} className="flex flex-col gap-2">
          <Label htmlFor={`${id}-text`}>{label}</Label>
          <Textarea
            id={`${id}-text`} aria-label={`${label} ${n}`} rows={4} spellCheck={false} className="font-mono text-xs"
            value={text} placeholder={placeholder} aria-invalid={describedBy ? true : undefined} aria-describedby={describedBy} onChange={(e) => onText(e.target.value)}
          />
        </div>
        <div id={settingAnchor('settings.workspaces.stepTimeout', `${context}-${script}`)} className="flex flex-col gap-2">
          <Label htmlFor={`${id}-timeout`}>{timeoutLabel}</Label>
          <Input
            id={`${id}-timeout`} aria-label={`${label}: ${timeoutLabel} ${n}`} className="font-mono" type="text"
            value={timeout} placeholder={timeoutPlaceholder} onChange={(e) => onTimeout(e.target.value)}
          />
          <span className="text-muted-foreground text-xs">{t(`settings.workspaces.${script}TimeoutHint`)}</span>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1 text-muted-foreground text-xs">
        {t(`settings.workspaces.${script}Help`)}
        {STEPS.map((step) => <Badge key={step} variant="outline" className="font-mono">{t(`settings.workspaces.step.${step}`)}</Badge>)}
      </div>
    </div>
  );
}

// A titled group of a card (#348, #692, #749): its heading and hint on one baseline, then its editor.
export function CardGroup({ title, hint, anchor, children }: { title: string; hint: string; anchor?: string; children: ReactNode }) {
  return (
    <div id={anchor} className="flex flex-col gap-3 border-t pt-4">
      <div className="flex items-baseline gap-3">
        <h3 className="shrink-0 whitespace-nowrap font-semibold text-sm">{title}</h3>
        <span className="text-muted-foreground text-xs">{hint}</span>
      </div>
      {children}
    </div>
  );
}

// One workspace (#511): its own card, named after it, so each is a surface of the page like the commands card.
function WorkspaceCard({ row, n, rows, canRemove, saved, state, onCapSaved }: WorkspaceCardProps) {
  const id = useId();
  const switchRef = useRef<HTMLButtonElement>(null);
  const { facts, machines = [] } = rows;
  const onChange = (patch: Partial<WorkspaceDraft>): void => rows.update(row.id, patch);
  const name = row.name.trim() || t('settings.workspaces.card', { n }); // not the name field's own label, which it would shadow
  const remove = t('settings.workspaces.remove', { n });
  const flagId = `${id}-old-setup`;
  const linesId = `${id}-lines`;
  const oldSetup = oldSetupPath(row.setup, nestedPaths(row)); // #653: a step that would now fail; saving stays allowed
  // the folder's reads go to the machine the card shows, with the path it has there: a UNC path still being typed is none inside its distro
  const placedRow = { ...placed(row, undefined, facts), machine: machineOf(row, facts) };
  // the line's button goes with its line: the switch it turned takes the focus
  const turnOn = (): void => { rows.turn(row.id, true); switchRef.current?.focus(); };
  return (
    <section id={settingAnchor('settings.workspaces', row.id)} aria-label={name} className="flex flex-col gap-5 rounded-xl border bg-card p-5 shadow-sm">
      <div className="flex flex-col gap-2">
        <div className={`grid items-end gap-3 ${facts?.wsl ? GRID_WSL : GRID}`}>
          <div id={settingAnchor('settings.workspaces.color', row.id)} className="flex flex-col gap-2">
            <Label htmlFor={`${id}-color`}>{t('settings.workspaces.color')}</Label>
            <WorkspaceColorPicker id={`${id}-color`} value={row.color} onChange={(color) => onChange({ color })} />
          </div>
          <div id={settingAnchor('settings.workspaces.name', row.id)} className="flex flex-col gap-2">
            <Label htmlFor={`${id}-name`}>{t('settings.workspaces.name')}</Label>
            <Input id={`${id}-name`} aria-label={`${t('settings.workspaces.name')} ${n}`} value={row.name} onChange={(e) => onChange({ name: e.target.value })} />
          </div>
          <div id={settingAnchor('settings.workspaces.path', row.id)} className="flex flex-col gap-2">
            <Label htmlFor={`${id}-path`}>{t('settings.workspaces.path')}</Label>
            <Input
              id={`${id}-path`} aria-label={`${t('settings.workspaces.path')} ${n}`} className="font-mono" value={row.path} placeholder={facts === undefined ? '/path/to/repo' : 'C:\\path\\to\\repo'}
              aria-invalid={row.problem === undefined ? undefined : true} aria-describedby={facts === undefined ? undefined : linesId}
              onChange={(e) => rows.type(row.id, e.target.value, isPaste(e.nativeEvent))} onBlur={() => rows.leave(row.id)}
            />
          </div>
          {facts?.wsl && <WslSwitch ref={switchRef} row={row} name={name} facts={facts} onTurn={(isOn) => rows.turn(row.id, isOn)} />}
          {window.hive ? (
            <Button type="button" variant="outline" title={facts?.wsl ? t('settings.workspaces.wsl.choose') : undefined} onClick={() => chooseFolder((path) => rows.pick(row.id, path))}>{t('settings.workspaces.choose')}</Button>
          ) : <span />}
          <WorkspaceRemoveButton name={row.name.trim()} label={remove} isSaved={saved} isDisabled={!canRemove} onRemove={() => rows.remove(row.id)} />
        </div>
        {facts && <WorkspaceLines id={linesId} row={row} machines={machines} facts={facts} onTurnOn={turnOn} />}
        {/* #1342: outside the folder's lines, so it shows before a folder is typed and is no part of the field's description */}
        {row.savedName === '' && <GitForWindowsLine read={rows.read} place="card" />}
      </div>
      {/* #1401: how many of the Hive's workers its tasks may take at once */}
      <WorkspaceMaxWorkers row={row} onChange={onChange} />
      {/* #1410: where its proposal stands; a workspace not saved yet has none to ask for */}
      {row.savedName !== '' && <ProposalRow workspace={row.savedName} state={state} />}
      {/* #854: where the workers' worktrees start from and where their PRs go */}
      <CardGroup title={t('settings.fork.group')} hint={t('settings.fork.hint')} anchor={settingAnchor('settings.fork.group', row.id)}>
        <WorkspaceFork row={placedRow} saved={saved} state={state} onChange={onChange} />
      </CardGroup>
      {/* #653: the nested repos each task gets a worktree of, as drawn: after the repository, before the worktree setup */}
      <CardGroup title={t('settings.nested.group')} hint={t('settings.nested.hint')} anchor={settingAnchor('settings.nested.group', row.id)}>
        <WorkspaceNestedRepos row={placedRow} oldSetup={oldSetup} flagId={flagId} onChange={onChange} />
      </CardGroup>
      <ScriptFields
        script="setup" n={n} describedBy={oldSetup === undefined ? undefined : flagId} context={row.id} text={row.setup} timeout={row.setupTimeout} placeholder={'COPY .env\nRUN pnpm install'} timeoutPlaceholder="5m"
        onText={(setup) => onChange({ setup })} onTimeout={(setupTimeout) => onChange({ setupTimeout })}
      />
      <ScriptFields
        script="teardown" n={n} context={row.id} text={row.teardown} timeout={row.teardownTimeout} placeholder="RUN docker compose down" timeoutPlaceholder="2m"
        onText={(teardown) => onChange({ teardown })} onTimeout={(teardownTimeout) => onChange({ teardownTimeout })}
      />
      {/* #477: where a benchmark run's PR is rebased and pushed from */}
      <WorkspaceBenchmarkPr row={row} onChange={onChange} />
      {/* #348: exported before every command run in it, under a command's own */}
      <CardGroup title={t('settings.env.group')} hint={t('settings.env.hint')} anchor={settingAnchor('settings.env.group', row.id)}>
        <EnvEditor label={t('settings.workspaceEnv', { workspace: row.name.trim() })} rows={row.env} onChange={(env) => onChange({ env })} />
      </CardGroup>
      {/* #797: the memory's usage and its dialog, saved at once through its own routes, never the draft: workers write the same file. #115: the
          dialog also saves the total limit, and hands it back for the draft */}
      <CardGroup title={t('settings.memory.group')} hint={t('settings.memory.hint')} anchor={settingAnchor('settings.memory.group', row.id)}>
        <MemorySection workspace={row.name.trim()} saved={saved} onCapSaved={onCapSaved} />
      </CardGroup>
    </section>
  );
}

/** Settings › workspaces (#179, #510, #511): one card per workspace, at least one, each with a colour (#78), a name, a folder, its worktree setup (#299), teardown (#654),
 * its env (#348) and its memory (#797), whose total limit the memory dialog saves (#115); `+ workspace` under them. The server checks each folder is a repo's top level and parses each setup. */
export function WorkspacesEditor({ workspaces, saved, state, onChange, onCapSaved }: WorkspacesEditorProps) {
  const rows = useWorkspaceRows(workspaces, saved, onChange);
  return (
    <>
      <GitForWindowsLine read={rows.read} place="workspaces" />
      {workspaces.map((row, i) => (
        <WorkspaceCard
          key={row.id} row={row} n={i + 1} rows={rows} canRemove={workspaces.length > 1} saved={saved.some((w) => w.name === row.name.trim())} state={state}
          onCapSaved={(cap) => onCapSaved(row.name.trim(), cap)}
        />
      ))}
    </>
  );
}
