// The agent's machine (#1333, node 4.5 of #1311): where what belongs to no workspace runs when it needs an agent or gh. The local machine
// when it has it, else a running distro a workspace uses, else any other running one. A stopped distro is never woken: only the ones
// wsl.exe lists as running are asked. Nothing is kept, so one installed since the last call is found.
import { isAvailable, notOnPathRefusal } from './agents.js';
import type { Detected } from './detected.js';
import type { Machine, Machines } from './machine.js';
import { machineRefusal } from './machines.js';
import { type AgentAvailability, type AgentId, type Language, LOCAL_MACHINE, type MachineId, type MachineTool, type Workspace, WSL_MACHINE_PREFIX } from './types.js';
import { tIn } from './ui/i18n.js';
import type { VersionedMachine } from './wsl/distro-status.js';
import { listDistros, type WslDeps } from './wsl/wsl-exe.js';

const ROOT = '/'; // a distro's disk always has it: the stat only waits for the helper

export type Wanted = AgentId | 'gh';
/** The machine that has it, or every machine asked, local first. */
export type AgentMachine = { machine: Machine } | { asked: MachineId[] };
export interface AgentMachineDeps {
  machines: Machines;
  platform: NodeJS.Platform;
  wsl: WslDeps;
  detected: Pick<Detected, 'agents' | 'tools'>; // the local machine's
  workspaces(): readonly Pick<Workspace, 'machine'>[]; // the saved ones; [] in setup mode
}

interface Lists { agents: readonly AgentAvailability[]; tools: readonly MachineTool[] }
/** Whether a machine's lists have `wanted`. */
export const holds = ({ agents, tools }: Lists, wanted: Wanted): boolean =>
  (wanted === 'gh' ? tools.some(({ tool, available }) => tool === wanted && available) : isAvailable(wanted, agents));

const runningIds = async (wsl: WslDeps): Promise<MachineId[]> =>
  (await listDistros(wsl, { running: true })).map((distro) => `${WSL_MACHINE_PREFIX}${distro}`);

// The read comes first: it needs no helper, and starting one would install it in a distro that lacks the tool. The stat then says whether
// the distro is ready, since a run goes through the helper. One distro's failure, of any kind, only moves the pick on
async function serves(machine: VersionedMachine, wanted: Wanted): Promise<boolean> {
  try {
    const read = await machine.readTools?.();
    return read !== undefined && holds(read, wanted) && (await machineRefusal(machine, ROOT)) === undefined;
  } catch {
    return false;
  }
}

/** Which machine has `wanted`. Never rejects. The distros are asked one at a time, and listed again before each after the first: one that
 *  stopped meanwhile would be woken by its read. */
export async function agentMachine({ machines, platform, wsl, detected, workspaces }: AgentMachineDeps, wanted: Wanted): Promise<AgentMachine> {
  if (holds({ agents: detected.agents(), tools: detected.tools() }, wanted)) return { machine: machines.local };
  let asked: MachineId[] = [LOCAL_MACHINE];
  if (platform !== 'win32') return { asked };
  const running = await runningIds(wsl);
  const used = new Set(workspaces().map(({ machine }) => machine));
  const candidates = [...running.filter((id) => used.has(id)), ...running.filter((id) => !used.has(id))];
  for (const [i, id] of candidates.entries()) {
    if (i > 0 && !(await runningIds(wsl)).includes(id)) continue;
    asked = [...asked, id];
    const machine = machines.for({ machine: id });
    if (await serves(machine, wanted)) return { machine };
  }
  return { asked };
}

/** Why no machine can run `agent`: today's words when this computer is the only one asked, else every machine by its id. */
export const noMachineRefusal = (agent: AgentId, asked: readonly MachineId[], language: Language): string =>
  (asked.length > 1 ? tIn(language, 'machine.agentUnavailable', { agent, machine: asked.join(', ') }) : notOnPathRefusal(agent));
