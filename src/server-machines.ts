// GET /machines (#946, node 5.4 of #942; #1324): the machines a workspace can be on, what each one has and lacks: local first, then every WSL
// distro in wsl.exe -l -q order, and beside them whether Windows has WSL and its default distro (#1323). Listing never wakes a stopped distro
// (decision 1) nor reads one no workspace uses; each other one is asked in parallel (decision 11).
import type { Express, Request, Response } from 'express';
import type { Detected } from './detected.js';
import type { GhToken } from './github-token.js';
import type { Machines } from './machine.js';
import { lacksOf, neededAgents } from './machine-lacks.js';
import { needsOf } from './machines.js';
import { type AgentId, type Config, LOCAL_MACHINE, type MachineId, type MachinesAnswer, type MachineStatus, WSL_MACHINE_PREFIX } from './types.js';
import { distroStatus, type LoginChecks, localStatus, type MachineReading, NOT_CHECKED, STOPPED, type VersionedMachine } from './wsl/distro-status.js';
import { HELPER_FAILED } from './wsl/helper-install.js';
import { listDistros, type WslDeps } from './wsl/wsl-exe.js';
import { wslHost } from './wsl/wsl-host.js';

export interface MachineRouteDeps {
  machines: Machines;
  platform: NodeJS.Platform;
  wsl: WslDeps; // the server's wsl.exe and runner, the ones the distros' machines use
  config(): Config | undefined; // the saved one; undefined in setup mode, where no machine is used
  detected: Detected; // the local machine's lists, the ones GET /settings answers
  ghOf(machine: MachineId): GhToken; // the machine's own gh login. A distro's is made on the first ask, so only a distro that is read is asked
}

// What a workspace on the machine needs of it, over what was read
function wholeOf({ machines }: MachineRouteDeps, config: Config | undefined, reading: MachineReading): MachineStatus {
  const facts = { ...reading, used: config?.comb.workspaces.some((w) => w.machine === reading.id) ?? false };
  const needs = {
    agents: config === undefined ? new Set<AgentId>() : neededAgents(config, reading.id),
    needsShell: reading.id === LOCAL_MACHINE && needsOf(machines.local).length > 0,
  };
  return { ...facts, lacks: lacksOf(facts, needs) };
}

/** Every machine's status and the host's WSL facts: local alone off win32, or when wsl.exe is missing or fails (listDistros answers []). */
export async function machinesAnswer(deps: MachineRouteDeps): Promise<MachinesAnswer> {
  const config = deps.config();
  const checksOf = (id: MachineId): LoginChecks =>
    ({ skipClaude: config?.accounts.claude !== undefined, skipGh: config?.accounts.github !== undefined, gh: deps.ghOf(id) });
  const local = localStatus(deps.machines.local, deps.detected.tools(), checksOf(LOCAL_MACHINE)).then((reading) => wholeOf(deps, config, reading));
  if (deps.platform !== 'win32') return { machines: [await local] };
  const [{ distros, ...facts }, running] = await Promise.all([wslHost(deps), listDistros(deps.wsl, { running: true })]);
  const readingOf = async (distro: string): Promise<MachineReading> => {
    const id = `${WSL_MACHINE_PREFIX}${distro}`;
    if (!running.includes(distro)) return { id, status: STOPPED }; // its machine is never built, so nothing can wake it
    if (!config?.comb.workspaces.some((w) => w.machine === id)) return { id, status: NOT_CHECKED };
    const machine: VersionedMachine = deps.machines.for({ machine: id });
    // one distro's failure is its own row, never the whole answer's
    return distroStatus(machine, checksOf(id)).catch(() => ({ id, status: HELPER_FAILED }));
  };
  const listed = distros.map(async (distro) => wholeOf(deps, config, await readingOf(distro)));
  return { machines: await Promise.all([local, ...listed]), ...facts };
}

export function registerMachineRoutes(app: Express, deps: MachineRouteDeps): void {
  app.get('/machines', async (_req: Request, res: Response) => {
    res.json(await machinesAnswer(deps));
  });
}
