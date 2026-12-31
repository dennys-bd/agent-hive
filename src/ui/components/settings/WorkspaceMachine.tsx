// Where a workspace runs, beside and under its folder (#1327): the WSL switch, and one line per thing worth saying about the folder and what its
// machine lacks. Nothing here without the host's facts, and only a refused folder without WSL.
import { CircleAlertIcon } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { RefusalText } from '@/components/RefusalText';
import { NodeInstall } from '@/components/settings/NodeInstall';
import { Switch } from '@/components/ui/switch';
import { type MessageKey, t } from '@/i18n';
import { distroOf, gitLack, machineProblems } from '@/lib/machines';
import type { WorkspaceDraft } from '@/lib/settings-form';
import { machineOf, type RowProblem, uncOf } from '@/lib/workspace-row';
import { GIT_FOR_WINDOWS_URL } from '../../../git-for-windows';
import { LOCAL_MACHINE, type MachineStatus } from '../../../types';
import { isWslFolder, placeOf, type WslFacts, wslUncOf } from '../../../workspace-place';

const isSaved = (row: WorkspaceDraft): boolean => row.savedName !== '';
// A new row's folder the rule would refuse, said or still being typed; a saved one is judged only when its field is left
const isRefused = (row: WorkspaceDraft, facts: WslFacts): boolean =>
  row.problem !== undefined || (!isSaved(row) && placeOf(row.path, row.machine, facts).problem !== undefined);

interface Lock { isLocked: boolean; why?: MessageKey }
function lockOf(row: WorkspaceDraft, facts: WslFacts): Lock {
  if (isSaved(row)) return { isLocked: true, why: 'settings.workspaces.machineLocked' };
  if (isRefused(row, facts)) return { isLocked: true }; // an empty folder too: its line says what to do
  if (!isWslFolder(row.path.trim())) return { isLocked: true, why: 'settings.workspaces.wsl.windowsFolder' };
  const isOn = machineOf(row, facts) !== LOCAL_MACHINE;
  return isOn && uncOf(row, facts) === undefined ? { isLocked: true, why: 'settings.workspaces.wsl.wholePath' } : { isLocked: false };
}

interface WslSwitchProps { ref: Ref<HTMLButtonElement>; row: WorkspaceDraft; name: string; facts: WslFacts; onTurn(isOn: boolean): void }

/** The switch and, beside it, the distro or Windows. */
export function WslSwitch({ ref, row, name, facts, onTurn }: WslSwitchProps) {
  const machine = machineOf(row, facts);
  const unknown = row.problem?.code === 'unknown_distro' ? row.problem.distro : undefined; // still on, over the distro the path names
  const distro = unknown ?? (machine === LOCAL_MACHINE ? undefined : distroOf(machine));
  const where = distro ?? t('settings.workspaces.wsl.off');
  const { isLocked, why } = lockOf(row, facts);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <span className="font-medium text-sm leading-none">{t('settings.workspaces.wsl')}</span>
      <div className="flex h-9 items-center gap-2">
        <Switch
          ref={ref} aria-label={t('settings.workspaces.wsl.switch', { workspace: name })} checked={distro !== undefined} disabled={isLocked}
          title={why && t(why)} onCheckedChange={onTurn}
        />
        <span className="truncate font-mono text-xs" title={where}>{where}</span>
      </div>
    </div>
  );
}

type Tone = 'plain' | 'bad' | 'slow';
const ICON: Record<Exclude<Tone, 'plain'>, string> = { bad: 'text-destructive', slow: 'text-waiting' };

/** One line under a folder, with its icon when it is a problem. A new workspace's dialog draws its own with it (#1400). */
export function Line({ tone = 'plain', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <div className={`flex items-start gap-1.5 text-xs leading-4 ${tone === 'plain' ? 'text-muted-foreground' : 'text-foreground'}`}>
      {tone !== 'plain' && <CircleAlertIcon aria-hidden="true" className={`mt-px size-3.5 shrink-0 ${ICON[tone]}`} />}
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

// The distro in bold, as drawn: the text comes with its {distro} still in it
function WithDistro({ text, distro }: { text: string; distro: string }) {
  const [before, after] = text.split('{distro}');
  return <>{before}<b>{distro}</b>{after}</>;
}

function problemText(problem: RowProblem, row: WorkspaceDraft): ReactNode {
  if (problem.code === 'unknown_distro') return <WithDistro text={t('settings.workspaces.place.unknown_distro', { installed: problem.installed.join(', ') })} distro={problem.distro} />;
  if (problem.code === 'moved') {
    const machine = row.machine ?? LOCAL_MACHINE;
    return machine === LOCAL_MACHINE ? t('settings.workspaces.place.movedWindows') : <WithDistro text={t('settings.workspaces.place.movedDistro')} distro={distroOf(machine)} />;
  }
  if (problem.code === 'no_folder') return t('settings.workspaces.place.empty'); // never set on a row: the empty folder has its own line
  return t(`settings.workspaces.place.${problem.code}`);
}

// Where a new row runs, as its folder says
function placeLine(row: WorkspaceDraft, facts: WslFacts, onTurnOn: () => void): ReactNode {
  const machine = machineOf(row, facts);
  if (machine !== LOCAL_MACHINE) {
    const isDefault = row.machine === LOCAL_MACHINE; // a / or ~ folder that named no distro
    return <Line key="place"><WithDistro text={t(isDefault ? 'settings.workspaces.place.default' : 'settings.workspaces.place.named')} distro={distroOf(machine)} /></Line>;
  }
  if (wslUncOf(row.path.trim()) === undefined) return <Line key="place">{t('settings.workspaces.place.windows')}</Line>;
  return (
    <Line key="place" tone="slow">
      {t('settings.workspaces.place.slow')} · <button type="button" className="text-review hover:underline" onClick={onTurnOn}>{t('settings.workspaces.place.turnOn')}</button>
    </Line>
  );
}

function gitKey(row: WorkspaceDraft): MessageKey {
  if (isSaved(row)) return 'settings.workspaces.place.gitSaved';
  return wslUncOf(row.path.trim()) === undefined ? 'settings.workspaces.place.git' : 'settings.workspaces.place.gitOff';
}

// What the workspace's machine lacks. It never holds the save
function lackLines(row: WorkspaceDraft, machines: readonly MachineStatus[], facts: WslFacts): ReactNode[] {
  const id = machineOf(row, facts);
  const machine = machines.find((m) => m.id === id);
  if (id !== LOCAL_MACHINE && machine === undefined) return [<Line key="missing" tone="bad">{t('settings.workspaces.machineMissing', { distro: distroOf(id) })}</Line>];
  if (id !== LOCAL_MACHINE) {
    return machineProblems(machine).map((p) => (
      <Line key={`${p.key} ${p.vars.agent ?? ''}`} tone={p.isNote ? 'plain' : 'bad'}>
        {t(p.key, p.vars)}{p.isNode && <> · <NodeInstall key={id} machine={id} /></>}
      </Line>
    ));
  }
  return gitLack(machines) === undefined ? [] : [<Line key="git" tone="bad"><RefusalText text={t(gitKey(row), { url: GIT_FOR_WINDOWS_URL })} /></Line>];
}

interface LinesProps { row: WorkspaceDraft; machines: readonly MachineStatus[]; facts: WslFacts; onTurnOn(): void }

function linesOf({ row, machines, facts, onTurnOn }: LinesProps): ReactNode[] {
  if (!facts.wsl) return [];
  if (row.path.trim() === '') {
    if (isSaved(row)) return [];
    return [<Line key="place">{t('settings.workspaces.place.empty')}{window.hive ? ` · ${t('settings.workspaces.place.emptyPick')}` : ''}</Line>];
  }
  if (isRefused(row, facts)) return []; // still being typed: neither wrong nor right yet
  return [...(isSaved(row) ? [] : [placeLine(row, facts, onTurnOn)]), ...lackLines(row, machines, facts)];
}

/** The lines under the row: the folder's problem, or where it runs and what is missing there. */
export function WorkspaceLines({ id, ...props }: LinesProps & { id: string }) {
  const { row } = props;
  const lines = row.problem === undefined ? linesOf(props) : [];
  return (
    <div id={id} className="empty:hidden">
      {row.problem !== undefined && <div role="alert"><Line tone="bad">{problemText(row.problem, row)}</Line></div>}
      {lines.length > 0 && <div role="status" className="flex flex-col gap-1.5">{lines}</div>}
    </div>
  );
}
