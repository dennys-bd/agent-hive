import { setTimeout as sleep } from 'node:timers/promises';
import type { Express, Request, Response } from 'express';
import { uncoveredFolders } from './agents/copilot-trust.js';
import { isAvailable } from './agents.js';
import type { MachineFor } from './machine.js';
import { LOCAL_MACHINE, type MachineId, type UntrustedFolder, type Workspace } from './types.js';
import type { IsStopped } from './wsl/stopped.js';

// GET /settings/copilot-trust (#880): the saved workspaces' folders no trustedFolders entry of their machine's Copilot covers (#1332), read
// each time Settings opens. Unknown answers nothing, as covered does: the UI shows nothing for either. Read-only, as /settings/nested-repos.

const HTTP_SERVER_ERROR = 500;
const DISTRO_MS = 5_000; // one distro must not hold Settings: past it, its folders are unknown
const ROOT = '/'; // a distro's disk always has it: the stat only waits for the helper, before which info() throws
const NONE: readonly string[] = [];

type Saved = Pick<Workspace, 'machine' | 'path'>;
export interface CopilotTrustRouteDeps {
  workspaces(): readonly Saved[]; // the saved config's, in its order; [] in setup mode
  machineFor: MachineFor;
  isStopped: IsStopped;
  distroMs?: number; // DISTRO_MS; a test's is short
}

async function uncoveredOn(id: MachineId, folders: readonly string[], { machineFor, isStopped }: CopilotTrustRouteDeps): Promise<readonly string[]> {
  if (id !== LOCAL_MACHINE && (await isStopped(id))) return NONE; // before any call: one would wake it
  const machine = machineFor({ machine: id });
  if (id !== LOCAL_MACHINE) await machine.fs.stat(ROOT);
  if (!isAvailable('copilot', machine.info().agents)) return NONE;
  return (await uncoveredFolders(machine, folders)) ?? NONE;
}

// The catch is on the read itself, so a distro that fails after its time leaves no unhandled rejection
function inTime(id: MachineId, folders: readonly string[], deps: CopilotTrustRouteDeps): Promise<readonly string[]> {
  if (id === LOCAL_MACHINE) return uncoveredOn(id, folders, deps);
  return Promise.race([uncoveredOn(id, folders, deps).catch(() => NONE), sleep(deps.distroMs ?? DISTRO_MS, NONE, { ref: false })]);
}

async function untrusted(deps: CopilotTrustRouteDeps): Promise<UntrustedFolder[]> {
  const saved = deps.workspaces();
  const ids = [...new Set(saved.map(({ machine }) => machine))];
  const read = await Promise.all(ids.map(async (id) =>
    [id, await inTime(id, saved.filter(({ machine }) => machine === id).map(({ path }) => path), deps)] as const));
  const uncovered = new Map(read);
  return saved.filter(({ machine, path }) => uncovered.get(machine)?.includes(path)).map(({ machine, path }) => ({ machine, path }));
}

export function registerCopilotTrustRoute(app: Express, deps: CopilotTrustRouteDeps): void {
  app.get('/settings/copilot-trust', async (_req: Request, res: Response) => {
    try {
      res.json({ uncovered: await untrusted(deps) });
    } catch (err) {
      res.status(HTTP_SERVER_ERROR).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
