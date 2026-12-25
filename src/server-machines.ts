// GET /machines (#946, node 5.4 of #942; #1324) and the check again, POST /tools/check (#657): the machines a workspace can be on, what each one has and lacks: local first, then every WSL
// distro in wsl.exe -l -q order, and beside them whether Windows has WSL and its default distro (#1323). Listing never wakes a stopped distro
// (decision 1) nor reads one no workspace uses; each other one is asked in parallel (decision 11).
import type { Express, Request, Response } from 'express';
import type { Detected } from './detected.js';
import type { GhToken } from './github-token.js';
import { MachineError, type Machines } from './machine.js';
import { lacksOf, neededAgents } from './machine-lacks.js';
import { needsOf } from './machines.js';
import type { Refusal } from './server-tasks.js';
import { type AgentId, type Config, type Language, LOCAL_MACHINE, type MachineId, type MachinesAnswer, type MachineStatus, WSL_MACHINE_PREFIX } from './types.js';
import { tIn } from './ui/i18n.js';
import { distroStatus, type LoginChecks, localStatus, type MachineReading, NOT_CHECKED, type VersionedMachine } from './wsl/distro-status.js';
import { STOPPED } from './wsl/stopped.js';
import { HELPER_FAILED } from './wsl/helper-install.js';
import { listDistros, type WslDeps } from './wsl/wsl-exe.js';
import { wslHost } from './wsl/wsl-host.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;

export interface MachineRouteDeps {
  machines: Machines;
  platform: NodeJS.Platform;
  wsl: WslDeps; // the server's wsl.exe and runner, the ones the distros' machines use
  config(): Config | undefined; // the saved one; undefined in setup mode, where no machine is used
  detected: Detected; // the local machine's lists, the ones GET /settings answers
  ghOf(machine: MachineId): GhToken; // the machine's own gh login. A distro's is made on the first ask, so only a distro that is read is asked
  language(): Language; // a refusal's words
  onDetected(): Promise<void>; // after a detection the person asked for (#1337): a Git found since lets the home's waiting files be written
  hasWinget(): boolean; // asked on win32 only (#1337)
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

/** Every machine's status and the host's WSL facts: local alone off win32, or when wsl.exe is missing or fails (listDistros answers []).
 *  check: the person asked for it (#1324), so no gh login held is trusted, and the distro it names is read though no workspace uses it. */
export async function machinesAnswer(deps: MachineRouteDeps, check?: { machine?: MachineId }): Promise<MachinesAnswer> {
  const config = deps.config();
  const checksOf = (id: MachineId): LoginChecks => {
    const gh = deps.ghOf(id);
    if (check !== undefined) gh.invalidate();
    return { skipClaude: config?.accounts.claude !== undefined, skipGh: config?.accounts.github !== undefined, gh };
  };
  const local = localStatus(deps.machines.local, deps.detected.tools(), checksOf(LOCAL_MACHINE)).then((reading) => wholeOf(deps, config, reading));
  if (deps.platform !== 'win32') return { machines: [await local] };
  const [{ distros, ...facts }, running] = await Promise.all([wslHost(deps), listDistros(deps.wsl, { running: true })]);
  const readingOf = async (distro: string): Promise<MachineReading> => {
    const id = `${WSL_MACHINE_PREFIX}${distro}`;
    if (!running.includes(distro)) return { id, status: STOPPED }; // its machine is never built, so nothing can wake it
    if (check?.machine !== id && !config?.comb.workspaces.some((w) => w.machine === id)) return { id, status: NOT_CHECKED };
    const machine: VersionedMachine = deps.machines.for({ machine: id });
    // one distro's failure is its own row, never the whole answer's
    return distroStatus(machine, checksOf(id)).catch(() => ({ id, status: HELPER_FAILED }));
  };
  const listed = distros.map(async (distro) => wholeOf(deps, config, await readingOf(distro)));
  return { machines: await Promise.all([local, ...listed]), ...facts, winget: deps.hasWinget() };
}

/** Why the machine a request names cannot be read, from a fresh listing; undefined for none and for local, which every check reads. Shared
 *  with a distro's installs (#1338) and its editor installs (#1346), so all say it in the same words and none wakes a stopped distro. */
export async function distroRefusal({ platform, wsl, language }: Pick<MachineRouteDeps, 'platform' | 'wsl' | 'language'>, machine: unknown): Promise<Refusal | undefined> {
  if (machine === undefined || machine === LOCAL_MACHINE) return undefined;
  if (typeof machine !== 'string') return { status: HTTP_BAD_REQUEST, message: 'machine must be a string' };
  const isDistro = machine.startsWith(WSL_MACHINE_PREFIX);
  const distro = isDistro ? machine.slice(WSL_MACHINE_PREFIX.length) : machine;
  const [listed, running] = isDistro && platform === 'win32' ? await Promise.all([listDistros(wsl), listDistros(wsl, { running: true })]) : [[], []];
  if (!listed.includes(distro)) return { status: HTTP_NOT_FOUND, message: tIn(language(), 'settings.workspaces.machineMissing', { distro }) };
  if (running.includes(distro)) return undefined;
  return { status: HTTP_CONFLICT, message: tIn(language(), 'machine.status.stopped', { distro }), code: MachineError.UNAVAILABLE, machine, reason: STOPPED };
}

export function registerMachineRoutes(app: Express, deps: MachineRouteDeps): void {
  app.get('/machines', async (_req: Request, res: Response) => {
    res.json(await machinesAnswer(deps));
  });
  // Every reader takes the holder's lists at the time of use, so a CLI installed since shows at once (#657)
  app.post('/tools/check', async (req: Request, res: Response) => {
    const { machine } = (req.body ?? {}) as { machine?: unknown };
    const refusal = await distroRefusal(deps, machine);
    if (refusal !== undefined) {
      const { status, message, ...why } = refusal;
      res.status(status).json({ error: message, ...why });
      return;
    }
    await deps.detected.recheck();
    await deps.onDetected();
    res.json(await machinesAnswer(deps, typeof machine === 'string' ? { machine } : {}));
  });
}
