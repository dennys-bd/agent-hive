// A workspace's row and its folder (#1327): what typing, leaving the field and the WSL switch make of it, over the rule the save runs too.
// `local` with a WSL UNC folder is the switch turned off; no machine is one the rule has not placed, so it is never saved as local.
import { LOCAL_MACHINE, type MachineId, type Workspace, WSL_MACHINE_PREFIX } from '../../types.js';
import { factsOn, isMoved, placeOf, type PlaceProblem, uncPathOf, type WslFacts, wslUncOf } from '../../workspace-place.js';
import type { WorkspaceDraft } from './settings-form.js';

export type RowProblem = PlaceProblem | { code: 'moved' }; // moved: a saved workspace's folder on another machine
export type SavedPlace = Pick<Workspace, 'machine' | 'path'>;

interface Settled { path: string; machine: MachineId | undefined; problem?: RowProblem }

const isSaved = (row: WorkspaceDraft): boolean => row.savedName !== ''; // never the typed name: a rename would unlock it
const distroIn = (machine: MachineId | undefined): string | undefined =>
  (machine?.startsWith(WSL_MACHINE_PREFIX) ? machine.slice(WSL_MACHINE_PREFIX.length) : undefined);

/** The row as it is typed: no rule runs, and a problem goes. */
export function edited(row: WorkspaceDraft, path: string): WorkspaceDraft {
  const { problem: _gone, ...rest } = row;
  if (isSaved(row)) return { ...rest, path };
  if (wslUncOf(path.trim()) !== undefined) return { ...rest, path, machine: undefined };
  return { ...rest, path, machine: distroIn(row.machine) === undefined ? LOCAL_MACHINE : row.machine };
}

// The same row when nothing changes, so the rule can run again on any blur
function settled(row: WorkspaceDraft, next: Settled): WorkspaceDraft {
  const isSame = row.path === next.path && row.machine === next.machine && JSON.stringify(row.problem) === JSON.stringify(next.problem);
  if (isSame) return row;
  const { problem: _old, ...rest } = row;
  return { ...rest, path: next.path, machine: next.machine, ...(next.problem === undefined ? {} : { problem: next.problem }) };
}

function placedNew(row: WorkspaceDraft, facts: WslFacts): WorkspaceDraft {
  if (row.path.trim() === '') return settled(row, { path: row.path, machine: LOCAL_MACHINE }); // the hold reads the empty folder itself
  const place = placeOf(row.path, row.machine, facts);
  if (place.problem) return settled(row, { path: row.path, machine: row.machine, problem: place.problem });
  // a / or ~ folder on no distro goes to the default one: kept as local, which the save reads the same, so the card can say the path named none
  return settled(row, { path: place.path, machine: row.machine === LOCAL_MACHINE ? LOCAL_MACHINE : place.machine });
}

function placedSaved(row: WorkspaceDraft, saved: SavedPlace | undefined, facts: WslFacts): WorkspaceDraft {
  const asIs: Settled = { path: row.path, machine: row.machine };
  const path = row.path.trim();
  const distro = distroIn(saved?.machine);
  // its own folder saves with WSL broken or its distro gone; and with no WSL the server answers for a distro
  if (saved === undefined || path === '' || path === saved.path || (distro !== undefined && !facts.wsl)) return settled(row, asIs);
  const place = placeOf(path, saved.machine, distro === undefined ? facts : factsOn(distro));
  if (isMoved(place, saved)) return settled(row, { ...asIs, problem: { code: 'moved' } });
  return settled(row, place.problem ? { ...asIs, problem: place.problem } : { ...asIs, path: place.path });
}

/** The rule over the row: its stored path and machine, or its problem. The same object when nothing changes, and with no facts. */
export function placed(row: WorkspaceDraft, saved: SavedPlace | undefined, facts: WslFacts | undefined): WorkspaceDraft {
  if (facts === undefined) return row;
  return isSaved(row) ? placedSaved(row, saved, facts) : placedNew(row, facts);
}

/** The UNC path turning the switch off writes; undefined when the page cannot tell it: a ~ folder, or a name Windows cannot hold. */
export function uncOf(row: WorkspaceDraft, facts: WslFacts): string | undefined {
  const place = placeOf(row.path, row.machine, facts);
  const distro = place.problem ? undefined : distroIn(place.machine);
  return distro === undefined ? undefined : uncPathOf(distro, place.path);
}

/** The switch of a new row. */
export function turned(row: WorkspaceDraft, isOn: boolean, facts: WslFacts): WorkspaceDraft {
  if (isOn) return placed({ ...row, machine: undefined }, undefined, facts);
  const unc = uncOf(row, facts);
  return unc === undefined ? row : settled(row, { path: unc, machine: LOCAL_MACHINE });
}

/** The machine the card shows and reads, following the text as it is typed. Never stored. */
export function machineOf(row: WorkspaceDraft, facts: WslFacts | undefined): MachineId {
  const own = row.machine ?? LOCAL_MACHINE;
  if (isSaved(row) || facts === undefined) return own;
  const place = placeOf(row.path, row.machine, facts);
  return place.problem ? own : place.machine;
}

/** Whether the save rests: a workspace with no folder, or with one refused. */
export const isPlaceHeld = (rows: readonly WorkspaceDraft[]): boolean => rows.some((row) => row.path.trim() === '' || row.problem !== undefined);
