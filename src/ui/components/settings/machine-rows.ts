// The machines card's content (#1340), from the one answer of GET /machines and the saved workspaces. Pure: machine-copy.ts words it.
import { distroOf, type MachineProblem, nodeProblem } from '@/lib/machines';
import { type HostFacts, LOCAL_MACHINE, type MachineId, type MachineLack, type MachineStatus, type Workspace } from '../../../types.js';

export type SavedWorkspace = Pick<Workspace, 'name' | 'machine'>;
/** One machine of the card. line: what stops the whole machine, above any row; it carries the alert. */
export interface MachineBlock {
  id: MachineId;
  workspaces: readonly string[]; // the saved ones that run there
  isDefault: boolean;
  versions: readonly { name: string; version?: string }[]; // what was found
  hiveNode?: string; // the version of the Hive's own Node, when the helper runs on it (#1314)
  line?: MachineProblem;
  lacks: readonly MachineLack[];
}

const ORDER: readonly string[] = ['node', 'git', 'gh', 'glab', 'claude', 'codex', 'copilot'];
const READ: readonly string[] = ['ready', 'node_missing', 'node_old']; // the two last say it in node's own row
const DOTTED = /\d+(?:\.\d+)+/;

/** The number in a `--version` line; the line itself when it has none. */
export const shortVersion = (raw: string | undefined): string | undefined => (raw === undefined ? undefined : (DOTTED.exec(raw)?.[0] ?? raw));

function versionsOf({ tools = [], agents = [] }: MachineStatus): MachineBlock['versions'] {
  const all: { name: string; available: boolean; version?: string }[] = [...tools.map(({ tool, ...rest }) => ({ name: tool, ...rest })), ...agents.map(({ agent, ...rest }) => ({ name: agent, ...rest }))];
  return all.filter((found) => found.available).sort((a, b) => ORDER.indexOf(a.name) - ORDER.indexOf(b.name))
    .map(({ name, version }) => ({ name, version: shortVersion(version) }));
}

function lineOf({ id, status, tools }: MachineStatus): MachineProblem | undefined {
  if (id === LOCAL_MACHINE) return undefined;
  const distro = distroOf(id);
  if (status === 'stopped') return { key: 'settings.machines.stopped', vars: { distro } };
  const ofNode = nodeProblem(status, distro);
  if (ofNode !== undefined) return ofNode;
  if (!READ.includes(status)) return { key: 'machine.status.unreachable', vars: { distro, reason: status } };
  return status === 'ready' && tools === undefined ? { key: 'settings.machines.unread', vars: {} } : undefined;
}

/** The blocks in the answer's order, local first, and the names of the distros no workspace uses: `used` decides, whatever their status. */
export function blocksOf({ machines, host }: { machines: readonly MachineStatus[]; host: HostFacts }, workspaces: readonly SavedWorkspace[]): { blocks: MachineBlock[]; unused: string[] } {
  const isShown = (m: MachineStatus): boolean => m.id === LOCAL_MACHINE || m.used;
  const blocks = machines.filter(isShown).map((m): MachineBlock => ({
    id: m.id, workspaces: workspaces.filter((w) => w.machine === m.id).map((w) => w.name),
    isDefault: m.id !== LOCAL_MACHINE && distroOf(m.id) === host.defaultDistro,
    versions: versionsOf(m), hiveNode: m.hiveNode, line: lineOf(m), lacks: m.lacks,
  }));
  return { blocks, unused: machines.filter((m) => !isShown(m)).map((m) => distroOf(m.id)) };
}
