import { useEffect, useRef } from 'react';
import { type MachinesRead, useMachines } from '@/lib/machines';
import type { WorkspaceDraft } from '@/lib/settings-form';
import { settingAnchor } from '@/lib/settings-search';
import { edited, machineOf, placed, type SavedPlace, turned } from '@/lib/workspace-row';
import { workspaceNameFor } from '../../tasks';
import type { MachineStatus, Workspace } from '../../types';
import type { WslFacts } from '../../workspace-place';

export type SavedWorkspace = SavedPlace & Pick<Workspace, 'name'>;

export interface WorkspaceRows {
  read: MachinesRead; // #1342: the section's one read, for the line that installs Git for Windows
  machines: readonly MachineStatus[] | undefined;
  facts: WslFacts | undefined;
  update(id: string, patch: Partial<WorkspaceDraft>): void;
  type(id: string, path: string, isPasted: boolean): void; // a pasted folder is whole, so it is placed at once
  leave(id: string): void;
  turn(id: string, isOn: boolean): void;
  pick(id: string, path: string): void;
  remove(id: string): void;
}

const isTyping = (row: WorkspaceDraft): boolean =>
  document.getElementById(settingAnchor('settings.workspaces.path', row.id))?.contains(document.activeElement) ?? false;

/** Every change of the workspaces' rows (#1327), over the rows as they are when it comes: the native picker, a removal's read (#751) and the
 *  machines answer long after the render that asked. */
export function useWorkspaceRows(workspaces: WorkspaceDraft[], saved: readonly SavedWorkspace[], onChange: (workspaces: WorkspaceDraft[]) => void): WorkspaceRows {
  const read = useMachines(); // once per open of the section, never per card
  const { machines, facts, check } = read;
  const latest = useRef({ workspaces, saved, onChange, machines, facts });
  latest.current = { workspaces, saved, onChange, machines, facts };

  const send = (to: (row: WorkspaceDraft) => WorkspaceDraft): WorkspaceDraft[] => {
    const { workspaces: rows, onChange: change } = latest.current;
    const next = rows.map(to);
    if (next.some((row, i) => row !== rows[i])) change(next);
    return next;
  };
  // #1324: a distro no workspace uses was not read, so a new row placed on it asks for it; its lines show once it answers
  const ask = (row: WorkspaceDraft): void => {
    if (row.savedName !== '' || row.problem !== undefined) return;
    const id = machineOf(row, latest.current.facts);
    if (latest.current.machines?.some((m) => m.id === id && m.status === 'not_checked')) void check(id);
  };
  const place = (isMeant: (row: WorkspaceDraft) => boolean, to: (row: WorkspaceDraft) => WorkspaceDraft): void =>
    send((row) => (isMeant(row) ? to(row) : row)).filter(isMeant).forEach(ask);
  const ruled = (row: WorkspaceDraft): WorkspaceDraft => placed(row, latest.current.saved.find((w) => w.name === row.savedName), latest.current.facts);
  const isRow = (id: string) => (row: WorkspaceDraft): boolean => row.id === id;

  const hasFacts = facts !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the facts arrive; the rows are read fresh then. A field being typed in is placed by its blur
  useEffect(() => { if (hasFacts) place((row) => !isTyping(row), ruled); }, [hasFacts]);

  return {
    read, machines, facts,
    update: (id, patch) => { send((row) => (row.id === id ? { ...row, ...patch } : row)); },
    type: (id, path, isPasted) => {
      if (isPasted) place(isRow(id), (row) => ruled(edited(row, path)));
      else send((row) => (row.id === id ? edited(row, path) : row));
    },
    leave: (id) => place(isRow(id), ruled),
    turn: (id, isOn) => place(isRow(id), (row) => (latest.current.facts === undefined ? row : turned(row, isOn, latest.current.facts))),
    // through edited, or a picked UNC folder on a local row would read as the switch turned off; the folder also names an unnamed row
    pick: (id, path) => place(isRow(id), (row) => ruled(edited(row.name.trim() === '' ? { ...row, name: workspaceNameFor(path) } : row, path))),
    remove: (id) => latest.current.onChange(latest.current.workspaces.filter((row) => row.id !== id)),
  };
}
