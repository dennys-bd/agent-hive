// Why a machine cannot run what was asked, as one line in the Hive's language (#1320): the only place that words a need or a machine's reason.
// The entry points ask it before anything runs. machineRefusal keeps its raw text for the routes that only read or save.
import { systemTar } from './editor-unpack.js';
import { findExec } from './exec-path.js';
import { serverDef, unpackTool } from './languages.js';
import { type Machine, MachineError } from './machine.js';
import { needsOf, waitRefusal } from './machines.js';
import type { Refusal } from './server-tasks.js';
import { type InstallTarget, type Language, LOCAL_MACHINE, type MachineId, WSL_MACHINE_PREFIX } from './types.js';
import { type MessageKey, tIn } from './ui/i18n.js';
import { NODE_DOWNLOADING, NODE_FAILED, NODE_MISSING, NODE_NEEDED, NODE_OLD } from './wsl/helper-install.js';
import { type IsStopped, STOPPED } from './wsl/stopped.js';

const HTTP_CONFLICT = 409;
export const MACHINE_NEEDS = 'machine_needs';

const distroOf = (machine: MachineId): string => machine.slice(WSL_MACHINE_PREFIX.length);

/** What the local machine lacks to run `what`, or undefined. A distro has its own shell, and an unavailable one's info() throws: never asked. */
export function needLine(machine: Pick<Machine, 'id' | 'info'>, what: string, language: Language): string | undefined {
  if (machine.id !== LOCAL_MACHINE) return undefined;
  const [need] = needsOf(machine);
  return need === undefined ? undefined : tIn(language, 'refusal.needsGit', { what, url: need.url });
}

/** needLine as a route's 409. */
export function needRefusal(machine: Pick<Machine, 'id' | 'info'>, what: string, language: Language): Refusal | undefined {
  const message = needLine(machine, what, language);
  return message === undefined ? undefined : { status: HTTP_CONFLICT, message, code: MACHINE_NEEDS, machine: machine.id };
}

/** Where a local install would run (#1349): the platform and env its steps get. isFile: a test's disk. */
export interface InstallHost { platform: NodeJS.Platform; env: NodeJS.ProcessEnv; isFile?(file: string): boolean }

// Whether tar.exe unpacks the item on win32. A lone .gz goes through node:zlib; no win32 asset depends on the architecture
function needsTar(target: InstallTarget): boolean {
  if (target.kind === 'syntax') return true;
  const tool = unpackTool(serverDef(target.id), 'x64', 'win32');
  return tool === 'unzip' || tool === 'tar';
}

/** What this computer lacks to install `target`, or undefined (#1349). npm and go servers need what a run needs; what only unpacks needs no
 *  Git for Windows, just the tar.exe Windows ships. */
export function installRefusal(machine: Pick<Machine, 'id' | 'info'>, target: InstallTarget, language: Language, host: InstallHost): string | undefined {
  if (target.kind === 'server' && serverDef(target.id).install !== 'github') return needLine(machine, target.id, language);
  if (host.platform !== 'win32' || !needsTar(target)) return undefined;
  const tar = systemTar(host.env);
  return findExec(tar, host) === undefined ? tIn(language, 'refusal.needsTar', { what: target.id, path: tar }) : undefined;
}

/** Where a run goes: its machine and the workspace's folder there. what: the Git line's subject; absent, the workspace. */
export interface Place { machine: Machine; folder: string; workspace: string; language: Language; what?: string }

const NODE_LINES: Readonly<Record<string, MessageKey>> = {
  [NODE_MISSING]: 'refusal.nodeMissing', [NODE_OLD]: 'refusal.nodeOld', [NODE_FAILED]: 'refusal.nodeFailed',
  [NODE_DOWNLOADING]: 'refusal.nodeComing', [NODE_NEEDED]: 'refusal.nodeComing', // only a call that does not wait hears these two (#1314)
};

function nodeLine(reason: string | undefined, { machine, workspace, language }: Place): string | undefined {
  const key = reason === undefined ? undefined : NODE_LINES[reason];
  return key === undefined ? undefined : tIn(language, key, { distro: distroOf(machine.id), workspace });
}

/** Why nothing can run at `place`, or undefined: what the local machine lacks, else a machine that does not answer. On a distro it is also the
 *  wait for its helper, so it wakes a stopped one. A reason with no line of its own keeps waitRefusal's text. */
export async function placeRefusal(place: Place): Promise<Refusal | undefined> {
  const { machine, folder, workspace, language, what = workspace } = place;
  const need = needRefusal(machine, what, language);
  if (need !== undefined) return need;
  const unavailable = await waitRefusal(machine, folder);
  return unavailable && { ...unavailable, message: nodeLine(unavailable.reason, place) ?? unavailable.message };
}

/** The 409 of a stopped distro, asked before any call reaches it. Only the start dialog's routes ask: an automatic start wakes the distro. */
export async function stoppedRefusal(machine: MachineId, workspace: string, language: Language, isStopped: IsStopped): Promise<Refusal | undefined> {
  if (!(await isStopped(machine))) return undefined;
  const message = tIn(language, 'refusal.distroStopped', { distro: distroOf(machine), workspace });
  return { status: HTTP_CONFLICT, message, code: MachineError.UNAVAILABLE, machine, reason: STOPPED };
}
