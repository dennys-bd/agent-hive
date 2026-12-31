import { useId, useState } from 'react';
import { DialogBase } from '@/components/DialogBase';
import { PlaceFields } from '@/components/new-workspace/PlaceFields';
import { RemoteFields, RemoteSwitch } from '@/components/new-workspace/RemoteFields';
import { Line } from '@/components/settings/WorkspaceMachine';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useLateRead } from '@/hooks/use-late-read';
import { useNewRemote } from '@/hooks/use-new-remote';
import { type SavedWorkspace, useWorkspaceRows, type WorkspaceRows } from '@/hooks/use-workspace-rows';
import { t } from '@/i18n';
import { type Creation, startCreation } from '@/lib/new-workspace';
import { problemLine } from '@/lib/new-workspace-words';
import { emptyWorkspace, type WorkspaceDraft } from '@/lib/settings-form';
import { isMac, isWindows } from '@/lib/shortcut-bindings';
import { machineOf } from '@/lib/workspace-row';
import type { NewWorkspaceCheck, NewWorkspaceProblem } from '../../../new-workspace-types';
import { LOCAL_MACHINE, type MachineId, type Workspace } from '../../../types';

const PAUSE_MS = 250; // typing, before the folder is looked at
const NONE_SAVED: readonly SavedWorkspace[] = [];
const NAME_CODES = new Set<NewWorkspaceProblem['code']>(['name_format', 'name_used']);
export const MOD_ENTER = (): string => (isMac() ? '⌘↵' : 'Ctrl+↵');

export interface FolderToAdd { path: string; machine: MachineId; name: string }
type Saved = Pick<Workspace, 'path' | 'machine'>;
export interface NewWorkspaceDialogProps { creation: Creation; workspaces: readonly Saved[]; onClose(): void; onAddFolder(folder: FolderToAdd): void; onOpenAccounts(): void }

// The folder that holds the last workspace, on its machine; a root keeps its separator
function parentOf(path: string): string {
  const parent = path.replace(/[\\/]+$/, '').replace(/[^\\/]+$/, '');
  return /^(?:[A-Za-z]:)?[\\/]$/.test(parent) ? parent : parent.replace(/[\\/]+$/, '');
}
function firstPlace(workspaces: readonly Saved[]): { parent: string; machine: MachineId } {
  const last = workspaces.at(-1);
  return last === undefined ? { parent: isWindows() ? '' : '~', machine: LOCAL_MACHINE } : { parent: parentOf(last.path), machine: last.machine };
}

function joined(parent: string, name: string): string {
  if (parent === '') return '…';
  const sep = parent.includes('\\') || /^[A-Za-z]:/.test(parent) ? '\\' : '/';
  return `${parent.replace(/[\\/]+$/, '')}${sep}${name === '' ? '…' : name}`;
}

interface Place { row: WorkspaceDraft; rows: WorkspaceRows; machine: MachineId }
// The parent folder as one unsaved row of Settings, so WSL paths follow the same rules
function usePlace({ creation, workspaces }: Pick<NewWorkspaceDialogProps, 'creation' | 'workspaces'>, onEdit: () => void): Place {
  const [row, setRow] = useState<WorkspaceDraft>(() => {
    const { parent, machine } = creation.form ?? firstPlace(workspaces);
    return { ...emptyWorkspace(), path: parent, machine };
  });
  const rows = useWorkspaceRows([row], NONE_SAVED, ([next]) => { if (next !== undefined) { setRow(next); onEdit(); } });
  return { row, rows, machine: machineOf(row, rows.facts) };
}

/** The form of a new empty workspace (#1400). What it creates runs in lib/new-workspace.ts, whose steps another dialog shows. */
export function NewWorkspaceDialog({ creation, workspaces, onClose, onAddFolder, onOpenAccounts }: NewWorkspaceDialogProps) {
  const id = useId();
  const [name, setName] = useState(creation.form?.name ?? '');
  const [refusal, setRefusal] = useState(creation.failure?.code === 'folder' ? creation.failure : undefined); // step 1's, until an edit
  const { row, rows, machine } = usePlace({ creation, workspaces }, () => setRefusal(undefined));
  const parent = row.path.trim();
  const isTyped = name.trim() !== '' && parent !== '';
  const check = useLateRead<NewWorkspaceCheck>(isTyped ? `/new-workspace/check?${new URLSearchParams({ name, parent, machine })}` : undefined, PAUSE_MS);
  const problems = refusal !== undefined && refusal.problems.length > 0 ? refusal.problems : (check.data?.problems ?? []);
  const ofName = problems.filter(({ code }) => NAME_CODES.has(code));
  const path = check.data?.path ?? joined(parent, name);
  const remote = useNewRemote({ initial: creation.form?.remote, name, machine });
  const submit = (): void => startCreation({ name, parent, machine, ...(remote.remote === undefined ? {} : { remote: remote.remote }) });
  return (
    <DialogBase
      open title={t('newWorkspace.title')} context={t('newWorkspace.subtitle')} initialFocus="none" primaryKey="mod" onOpenChange={(open) => { if (!open) onClose(); }}
      primary={{ label: t('newWorkspace.create'), shortcut: MOD_ENTER(), staysOpen: true, disabled: !isTyped || row.problem !== undefined || problems.length > 0 || remote.isBlocked, onConfirm: submit }}
    >
      <div className="-mx-1 flex max-h-[65vh] min-w-0 flex-col gap-4 overflow-y-auto px-1">
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-name`}>{t('newWorkspace.name')}</Label>
          <Input
            id={`${id}-name`} autoFocus value={name} placeholder={t('newWorkspace.name.placeholder')} autoComplete="off" spellCheck={false}
            aria-invalid={ofName.length > 0 ? true : undefined} aria-describedby={`${id}-name-problems`} onChange={(e) => { setName(e.target.value); setRefusal(undefined); }}
          />
          <div id={`${id}-name-problems`} role="alert" className="empty:hidden">
            {ofName.map((problem) => <Line key={problem.code} tone="bad">{problemLine(problem, { machine, folder: parent })}</Line>)}
          </div>
        </div>
        <PlaceFields
          id={`${id}-parent`} row={row} rows={rows} name={name} machine={machine} finalPath={path} problems={problems.filter(({ code }) => !NAME_CODES.has(code))}
          words={refusal?.words} isExistingFolder={check.data?.isExistingFolder === true} onAgain={() => { setRefusal(undefined); check.again(); }} onAddFolder={() => onAddFolder({ path, machine, name })}
        />
        <div className="flex min-w-0 flex-col gap-4 border-t pt-4">
          <RemoteSwitch id={`${id}-remote`} form={remote} />
          {remote.isOn && <RemoteFields id={id} form={remote} machine={machine} onOpenAccounts={onOpenAccounts} onLocalOnly={() => remote.change({ isOn: false })} />}
        </div>
      </div>
    </DialogBase>
  );
}
