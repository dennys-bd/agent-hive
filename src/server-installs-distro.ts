// GET, POST and DELETE /machines/:machine/installs of a distro (#1338, node 5.2 of #1311): how to install each tool there, and the terminal
// that shows a command and runs it on Enter. The terminal is a pty of the daemon's host over wsl.exe, never the machine's: that one waits
// for the helper, which needs the Node a user may be installing. It has no activity, so it lives here and never in the State.
import { randomUUID } from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import { type Logger, shortId } from './log.js';
import type { PtyHost } from './pty-host.js';
import { distroRefusal, type MachineRouteDeps, machinesAnswer } from './server-machines.js';
import type { Refusal } from './server-tasks.js';
import { type MachineId, type MachinesAnswer, type MachinesEvent, WSL_MACHINE_PREFIX } from './types.js';
import { tIn } from './ui/i18n.js';
import { type DistroRelease, installArgv, installsFor, type InstallTool, isInstallTool, readRelease } from './wsl/distro-install.js';
import { NODE_MISSING, NODE_OLD } from './wsl/helper-install.js';
import { wslArgv, wslEnv, wslExec } from './wsl/wsl-exe.js';

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_SERVER_ERROR = 500;
const HTTP_UNAVAILABLE = 503;
export const INSTALL_PAGE_ONLY = 'install_page_only';
export const INSTALL_BUSY = 'install_busy';

export interface DistroInstallDeps {
  machines: MachineRouteDeps; // GET /machines' own: the listings, the refusals' words, and the read after a terminal ends
  ptys: Pick<PtyHost, 'spawn' | 'subscribe' | 'kill'>;
  hostCwd: string; // where wsl.exe starts on the host: the distro's side goes to its own home
  onRead(event: MachinesEvent): void; // the state stream's
  log: Pick<Logger, 'info' | 'error'>; // the distro, the tool and the exit code, never what the terminal shows
}

export interface DistroInstalls {
  register(app: Express): void;
  has(ptyId: string): boolean; // an open terminal of this module: the pty socket admits it in setup mode
  close(): Promise<void>; // the quit's: every terminal ended, none opened after it
}

// isEnding: a DELETE killed it and its exit has not come yet, so no page may be handed it
interface OpenInstall { tool: InstallTool; ptyId: string; exited: Promise<void>; isEnding?: true }
// The module's process state: what is open, one per distro, and each distro's last opening, which the next one waits for
interface Held extends DistroInstallDeps { open: Map<MachineId, OpenInstall>; turns: Map<MachineId, Promise<unknown>>; isClosing: boolean }

const distroOf = (machine: MachineId): string => machine.slice(WSL_MACHINE_PREFIX.length);
const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function releaseOf({ machines, log }: Held, machine: MachineId): Promise<DistroRelease | undefined> {
  const release = await readRelease(wslExec(machines.wsl, distroOf(machine)));
  if (release === undefined) log.info(`install ${machine}: its release could not be read`);
  return release;
}

// A helper's start already running as the terminal ended still answers for the old node: only a node install that ended well reads twice
async function readAgain(h: Held, machine: MachineId, isNodeInstalled: boolean): Promise<void> {
  const read = (): Promise<MachinesAnswer> => machinesAnswer(h.machines, { check: true, machine });
  const lacksNode = ({ machines }: MachinesAnswer): boolean => machines.some((m) => m.id === machine && (m.status === NODE_MISSING || m.status === NODE_OLD));
  try {
    const first = await read();
    const answer = isNodeInstalled && !h.isClosing && lacksNode(first) ? await read() : first;
    if (!h.isClosing) h.onRead({ type: 'machines', machine, ...answer });
  } catch (err) {
    h.log.error(`install ${machine}: the machines were not read again: ${errorMessage(err)}`);
  }
}

function start(h: Held, machine: MachineId, tool: InstallTool, command: string): string {
  const { wsl, language } = h.machines;
  const distro = distroOf(machine);
  const { file, args } = wslArgv(wsl.command, distro, installArgv(command, tIn(language(), 'install.distro.prompt', { distro })));
  const ptyId = randomUUID();
  // no keep: a page attached has the output already, and the host's kept tails are the sleeping sessions'
  h.ptys.spawn(ptyId, [file, ...args], h.hostCwd, wslEnv({ TERM: 'xterm-256color' }, wsl.env));
  let markExited = (): void => undefined;
  h.open.set(machine, { tool, ptyId, exited: new Promise<void>((resolve) => { markExited = resolve; }) });
  h.ptys.subscribe(ptyId, () => undefined, (code) => {
    h.open.delete(machine);
    markExited();
    h.log.info(`install ${tool} on ${machine} ended code=${code}`);
    if (!h.isClosing) void readAgain(h, machine, tool === 'node' && code === 0);
  });
  h.log.info(`install ${tool} on ${machine} pty=${shortId(ptyId)}`);
  return ptyId;
}

const CLOSING: Refusal = { status: HTTP_UNAVAILABLE, message: 'closing' };

async function openInstall(h: Held, machine: MachineId, tool: InstallTool): Promise<{ ptyId: string } | Refusal> {
  if (h.isClosing) return CLOSING;
  const words = { distro: distroOf(machine) };
  const language = h.machines.language();
  const last = h.open.get(machine);
  if (last?.isEnding) await last.exited;
  const current = h.open.get(machine);
  if (current?.tool === tool) return { ptyId: current.ptyId }; // also how a reloaded page finds it again
  if (current !== undefined) {
    return { status: HTTP_CONFLICT, message: tIn(language, 'install.distro.busy', { ...words, tool: current.tool }), code: INSTALL_BUSY, machine, tool: current.tool };
  }
  const install = installsFor(await releaseOf(h, machine)).find((i) => i.tool === tool);
  if (install?.command === undefined) {
    const url = install?.url ?? '';
    return { status: HTTP_CONFLICT, message: tIn(language, 'install.distro.pageOnly', { ...words, tool, url }), code: INSTALL_PAGE_ONLY, machine, url };
  }
  if (h.isClosing) return CLOSING; // read after the last await, so nothing opens once close() looked
  return { ptyId: start(h, machine, tool, install.command) };
}

// One opening at a time on a distro, so two requests at once open one terminal. Only a listed distro gets here: the map stays small
function inTurn<T>({ turns }: Held, machine: MachineId, run: () => Promise<T>): Promise<T> {
  const turn = (turns.get(machine) ?? Promise.resolve()).then(run);
  turns.set(machine, turn.catch(() => undefined));
  return turn;
}

async function postInstall(h: Held, machine: MachineId, tool: unknown): Promise<{ ptyId: string } | Refusal> {
  if (!isInstallTool(tool)) return { status: HTTP_NOT_FOUND, message: 'unknown tool' };
  return (await distroRefusal(h.machines, machine)) ?? inTurn(h, machine, () => openInstall(h, machine, tool));
}

async function deleteInstall({ open, ptys }: Held, machine: MachineId): Promise<{ ok: true } | Refusal> {
  const current = open.get(machine);
  if (current === undefined) return { status: HTTP_NOT_FOUND, message: 'no install is open there' };
  open.set(machine, { ...current, isEnding: true }); // before the kill: a pty may exit inside it, which takes the entry away
  try {
    ptys.kill(current.ptyId);
  } catch (err) {
    open.set(machine, current); // it still runs: a page can find it again
    throw err;
  }
  await current.exited;
  return { ok: true };
}

function send(res: Response, answer: object | Refusal): void {
  if (!('status' in answer)) return void res.json(answer);
  const { status, message, ...why } = answer as Refusal;
  res.status(status).json({ error: message, ...why });
}

function register(h: Held, app: Express): void {
  // an id that is no distro is another route's: the local machine installs through winget (#1337)
  const onDistro = (handle: (machine: MachineId, req: Request) => Promise<object | Refusal>) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const machine = String(req.params.machine);
    if (!machine.startsWith(WSL_MACHINE_PREFIX)) return next();
    try {
      send(res, await handle(machine, req));
    } catch (err) {
      h.log.error(`install on ${machine}: ${errorMessage(err)}`);
      res.status(HTTP_SERVER_ERROR).json({ error: errorMessage(err) });
    }
  };
  app.get('/machines/:machine/installs', onDistro(async (machine) =>
    (await distroRefusal(h.machines, machine)) ?? { installs: installsFor(await releaseOf(h, machine)) }));
  // the body is never read: the command is the table's
  app.post('/machines/:machine/installs/:tool', onDistro((machine, req) => postInstall(h, machine, req.params.tool)));
  app.delete('/machines/:machine/installs', onDistro((machine) => deleteInstall(h, machine)));
}

async function closeAll(h: Held): Promise<void> {
  h.isClosing = true;
  await Promise.all([...h.open].map(async ([machine, { ptyId, exited }]) => {
    try {
      h.ptys.kill(ptyId);
      await exited;
    } catch (err) {
      h.log.error(`install on ${machine}: ${errorMessage(err)}`); // a kill that throws has no exit to wait for
    }
  }));
}

/** The installs of every distro (#1338), also before the first configuration: the tour and the first workspace's form run then. */
export function createDistroInstalls(deps: DistroInstallDeps): DistroInstalls {
  const h: Held = { ...deps, open: new Map(), turns: new Map(), isClosing: false };
  return {
    register: (app) => register(h, app),
    has: (ptyId) => [...h.open.values()].some((install) => install.ptyId === ptyId),
    close: () => closeAll(h),
  };
}
