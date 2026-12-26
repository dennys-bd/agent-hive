import { type Dispatch, type SetStateAction, useEffect, useState } from 'react';
import { type MessageKey, t } from '../i18n.js';
import { getJson, postJson, sendJson } from './api.js';
import { onMachineInstall, onMachines } from './machine-events.js';
import { refusalToast } from './refusal-toast.js';
import { toast } from './toast.js';
import {
  AGENT_IDS, type HostFacts, LOCAL_MACHINE, type MachineId, type MachineInstallEvent, type MachineInstallsAnswer, type MachineInstallState, type MachineLack, type MachinesAnswer, type MachinesEvent, type MachineStatus,
  type WingetTool, WSL_MACHINE_PREFIX,
} from '../../types.js';
import type { WslFacts } from '../../workspace-place.js';

const LOCAL_ONLY: readonly MachineStatus[] = [{ id: LOCAL_MACHINE, status: 'ready', used: false, lacks: [] }];
const AGENT = 'claude'; // the agent named on a distro with none at all, and the only one whose login is read
const WINGET_INSTALLS = `/machines/${LOCAL_MACHINE}/installs`;

/** A copy line of a distro's problems: its i18n key and params. isNode (#1327): the card adds how to install it. isNote (#1314): nothing is
 *  wrong, so the line has no alert. */
export interface MachineProblem { key: MessageKey; vars: Record<string, string>; isNode?: true; isNote?: true }

export const distroOf = (id: MachineId): string => id.slice(WSL_MACHINE_PREFIX.length);

const isStatus = (m: unknown): m is MachineStatus => typeof m === 'object' && m !== null && typeof (m as { id?: unknown }).id === 'string'
  && typeof (m as { status?: unknown }).status === 'string' && Array.isArray((m as { lacks?: unknown }).lacks);
// a row without a string id or status, or with no lacks, would throw in render, so any such row makes the whole answer malformed
const isList = (answer: unknown): answer is MachinesAnswer => {
  const machines = typeof answer === 'object' && answer !== null ? (answer as { machines?: unknown }).machines : undefined;
  return Array.isArray(machines) && machines.every(isStatus);
};

// #1327: what the folder's rule needs of the host. No wsl is not a Windows
function factsOf(machines: readonly MachineStatus[], { wsl, defaultDistro }: { wsl?: unknown; defaultDistro?: unknown }): WslFacts | undefined {
  if (typeof wsl !== 'boolean' || (defaultDistro !== undefined && typeof defaultDistro !== 'string')) return undefined;
  const distros = wsl ? machines.filter((m) => m.id.startsWith(WSL_MACHINE_PREFIX)).map((m) => distroOf(m.id)) : [];
  return { wsl, distros, ...(defaultDistro === undefined ? {} : { defaultDistro }) };
}

/** Each tool's last winget job since the Hive started (#1337). */
export type WingetJobs = Partial<Record<WingetTool, MachineInstallState>>;
/** host: {} before the answer, off Windows and after a failed read. facts (#1327): the same, checked, with the distros' names; undefined where
 *  host is {}. */
interface Held { machines: readonly MachineStatus[] | undefined; host: HostFacts; facts: WslFacts | undefined; jobs: WingetJobs }
export interface MachinesRead extends Held {
  check(id: MachineId): Promise<void>;
  recheck(id?: MachineId): Promise<void>; // #1343: every machine again, and the unused distro it names; a failure is its caller's
  reload(): Promise<void>;
  install(tool: WingetTool): void; // through winget, on Windows
  cancel(tool: WingetTool): Promise<boolean>; // false: the request failed, so the job still runs
}

// One mount's reads. started numbers every read and event; applied is the newest one shown, so an older answer never comes back over it.
// heard: the number of each tool's last event, which a jobs' answer asked before it must not undo
interface Reader { set: Dispatch<SetStateAction<Held>>; isLive: boolean; started: number; applied: number; heard: Partial<Record<WingetTool, number>>; hasJobs: boolean; checking: ReadonlySet<MachineId> }

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
/** The refusal of a distro that is stopped (a machine route's 409). */
export const isStopped = (err: unknown): boolean => (err as { body?: { reason?: unknown } }).body?.reason === 'stopped';
// The named distro is stopped or gone: the route refuses before it reads anything
const isNotThere = (err: unknown): boolean => [HTTP_NOT_FOUND, HTTP_CONFLICT].some((status) => (err as { status?: unknown }).status === status);

// A check reads one unused distro: another one read before stays as it was, never back to not checked. stopped is no read: it may run by now
const withRead = (next: readonly MachineStatus[], before: readonly MachineStatus[] = []): readonly MachineStatus[] =>
  next.map((m) => (m.status === 'not_checked' ? (before.find((known) => known.id === m.id && known.status !== 'stopped') ?? m) : m));

const withAnswer = ({ machines, wsl, defaultDistro, winget }: MachinesAnswer) => (before: Held): Held =>
  ({ ...before, machines: withRead(machines, before.machines), host: { wsl, defaultDistro, winget }, facts: factsOf(machines, { wsl, defaultDistro }) ?? before.facts });

const withRow = (id: MachineId, change: (row: MachineStatus) => MachineStatus) => (before: Held): Held =>
  ({ ...before, machines: before.machines?.map((m) => (m.id === id ? change(m) : m)) });

function claim(r: Reader, n: number): boolean {
  if (!r.isLive || n < r.applied) return false;
  r.applied = n;
  return true;
}

function take(r: Reader, n: number, answer: MachinesAnswer): boolean {
  if (!claim(r, n)) return false;
  r.set(withAnswer(answer));
  if (answer.winget !== undefined && !r.hasJobs) void readJobs(r); // win32 alone has winget's answer, true or false
  return true;
}

async function readMachines(): Promise<MachinesAnswer | undefined> {
  const answer = await getJson<unknown>('/machines').catch(() => undefined);
  return isList(answer) ? answer : undefined;
}

async function readJobs(r: Reader): Promise<void> {
  r.hasJobs = true;
  const n = ++r.started;
  const answer = await getJson<Partial<MachineInstallsAnswer>>(WINGET_INSTALLS).catch(() => undefined);
  if (!r.isLive || !Array.isArray(answer?.installs)) return;
  const jobs: WingetJobs = Object.fromEntries(answer.installs.filter(({ tool }) => (r.heard[tool] ?? 0) < n).map(({ tool, state }) => [tool, state]));
  r.set((before) => ({ ...before, jobs: { ...before.jobs, ...jobs } }));
}

// A job's end is shown with the list it changed, or its row would offer the install again in between. The server ends a job after its own
// detection (#1337), so one read is enough
async function follow(r: Reader, { machine, tool, state }: MachineInstallEvent): Promise<void> {
  if (machine !== LOCAL_MACHINE) return;
  const n = ++r.started;
  r.heard = { ...r.heard, [tool]: n };
  const answer = state.state === 'running' ? undefined : await readMachines();
  if (!r.isLive || r.heard[tool] !== n) return;
  const change = answer !== undefined && claim(r, n) ? withAnswer(answer) : (before: Held): Held => before;
  r.set((before) => ({ ...change(before), jobs: { ...before.jobs, [tool]: state } }));
}

// Shown at once, then read again: the server began the event's read when the terminal ended (#1338), so a winget job that ended since is not in it
async function hear(r: Reader, event: MachinesEvent): Promise<void> {
  if (!isList(event)) return;
  take(r, ++r.started, event);
  await reload(r);
}

function open(r: Reader): () => void {
  r.isLive = true;
  const stops = [
    onMachines((event) => void hear(r, event)),
    onMachineInstall((event) => void follow(r, event)),
  ];
  const n = ++r.started;
  void readMachines().then((answer) => {
    if (answer !== undefined) take(r, n, answer);
    else if (claim(r, n)) r.set((before) => ({ ...before, machines: before.machines ?? LOCAL_ONLY }));
  });
  return () => {
    r.isLive = false;
    for (const stop of stops) stop();
  };
}

async function reload(r: Reader): Promise<void> {
  const n = ++r.started;
  const answer = await readMachines();
  if (answer !== undefined) take(r, n, answer);
}

// One distro no workspace uses, once at a time
async function check(r: Reader, id: MachineId): Promise<void> {
  if (r.checking.has(id)) return;
  r.checking = new Set([...r.checking, id]);
  const n = ++r.started;
  try {
    const answer = await postJson<unknown>('/tools/check', { machine: id });
    if (!isList(answer)) throw new Error('malformed answer');
    // a newer answer left this distro unread, and no one asks for it again
    if (!take(r, n, answer) && r.isLive) r.set(withRow(id, (row) => answer.machines.find((m) => m.id === id) ?? row));
  } catch (err) {
    if (!r.isLive) return;
    if (isStopped(err)) r.set(withRow(id, (row) => ({ ...row, status: 'stopped' })));
    else toast.error(t('settings.workspaces.machineCheckFailed'));
  } finally {
    r.checking = new Set([...r.checking].filter((other) => other !== id));
  }
}

// Named first: a "stopped" on the page may be old. Refused, it asks again with no machine, so the others are still read
async function checkAll(id: MachineId | undefined): Promise<unknown> {
  try {
    return await postJson<unknown>('/tools/check', id === undefined ? undefined : { machine: id });
  } catch (err) {
    if (id === undefined || !isNotThere(err)) throw err;
    return postJson<unknown>('/tools/check');
  }
}

async function recheck(r: Reader, id?: MachineId): Promise<void> {
  const n = ++r.started;
  const answer = await checkAll(id);
  if (!isList(answer)) throw new Error('malformed answer');
  // a newer answer is shown, but maybe read before this check looked at the PATH again
  if (!take(r, n, answer) && r.isLive) {
    if (id !== undefined) r.set(withRow(id, (row) => answer.machines.find((m) => m.id === id) ?? row));
    await reload(r);
  }
  if (r.isLive && answer.winget !== undefined) await readJobs(r); // a last event lost while the stream was down
}

// Running at once, so a second press finds the buttons disabled; a refusal shows the server's words and what is really running
function install(r: Reader, tool: WingetTool): void {
  r.heard = { ...r.heard, [tool]: ++r.started };
  r.set((before) => ({ ...before, jobs: { ...before.jobs, [tool]: { state: 'running' } } }));
  postJson(`${WINGET_INSTALLS}/${tool}`).catch((err: Error) => {
    refusalToast(err);
    if (!r.isLive) return;
    r.set((before) => ({ ...before, jobs: { ...before.jobs, [tool]: undefined } }));
    void readJobs(r);
  });
}

const cancel = (tool: WingetTool): Promise<boolean> =>
  sendJson('DELETE', `${WINGET_INSTALLS}/${tool}`).then(() => true, (err: Error) => { refusalToast(err); return false; });

function readerOf(set: Dispatch<SetStateAction<Held>>) {
  const r: Reader = { set, isLive: false, started: 0, applied: 0, heard: {}, hasJobs: false, checking: new Set() };
  return {
    open: () => open(r),
    actions: { check: (id: MachineId) => check(r, id), recheck: (id?: MachineId) => recheck(r, id), reload: () => reload(r), install: (tool: WingetTool) => install(r, tool), cancel },
  };
}

/** GET /machines, read once per mount (#933) and kept by the state stream since (#1340): a winget job's end and a distro install's end both
 *  bring the list again. A failed or malformed first answer is the local machine alone with no facts, so nothing about WSL shows. Undefined
 *  until it answers: a saved distro would otherwise flash as not found. check (#1324) asks for the read of a distro no
 *  workspace uses, which the list leaves unread; recheck (#1343) reads all of them and leaves a failure to its caller. */
export function useMachines(): MachinesRead {
  const [held, setHeld] = useState<Held>({ machines: undefined, host: {}, facts: undefined, jobs: {} });
  const [reader] = useState(() => readerOf(setHeld));
  useEffect(() => reader.open(), [reader]);
  return { ...held, ...reader.actions };
}

/** Git for Windows, when the local machine lacks it (#1342): at any level, since no workspace may use the machine yet. */
export const gitLack = (machines: readonly MachineStatus[] | undefined): MachineLack | undefined =>
  machines?.find(({ id }) => id === LOCAL_MACHINE)?.lacks.find(({ what, kind }) => what === 'git' && kind === 'install');

const isAgent = (what: string): boolean => (AGENT_IDS as readonly string[]).includes(what);
const isBlocking = ({ kind, level }: MachineStatus['lacks'][number], wanted: 'install' | 'login'): boolean => kind === wanted && level === 'blocking';

// #1330: the agents a stage runs, once a workspace is there. Before that no lack is blocking, and any one agent is enough to start with
function missingAgents({ used, lacks, agents = [] }: MachineStatus): string[] {
  if (used) return lacks.filter((lack) => isBlocking(lack, 'install') && isAgent(lack.what)).map((lack) => lack.what);
  return agents.length > 0 && !agents.some((a) => a.available) ? [AGENT] : [];
}

const isClaudeOut = ({ used, lacks, logins }: MachineStatus): boolean =>
  (used ? lacks.some((lack) => isBlocking(lack, 'login') && lack.what === AGENT) : logins?.claude?.loggedIn === false);

/** What a distro's status says of the Hive's own Node (#1314); undefined for every other status. */
export function nodeProblem(status: string, distro: string): MachineProblem | undefined {
  const vars = { distro };
  if (status === 'node_downloading') return { key: 'machine.status.nodeDownloading', vars, isNote: true };
  if (status === 'node_needed') return { key: 'machine.status.nodeNeeded', vars, isNote: true };
  return status === 'node_failed' ? { key: 'machine.status.nodeFailed', vars, isNode: true } : undefined;
}

/** What stops a worker on this distro, one line each; none for the local machine, an unlisted one, one that was not read (#1324) or a ready
 *  distro with nothing missing. */
export function machineProblems(machine: MachineStatus | undefined): MachineProblem[] {
  if (machine === undefined || machine.id === LOCAL_MACHINE || machine.status === 'not_checked') return [];
  const distro = distroOf(machine.id);
  if (machine.status === 'stopped') return [{ key: 'machine.status.stopped', vars: { distro } }];
  if (machine.status === 'node_missing' || machine.status === 'node_old') return [{ key: 'settings.workspaces.place.node', vars: { distro }, isNode: true }];
  const ofNode = nodeProblem(machine.status, distro);
  if (ofNode !== undefined) return [ofNode];
  if (machine.status !== 'ready') return [{ key: 'machine.status.unreachable' as const, vars: { distro, reason: machine.status } }];
  const hasNoGh = machine.tools?.some((tool) => tool.tool === 'gh' && !tool.available) ?? false;
  return [
    ...missingAgents(machine).map((agent) => ({ key: 'machine.status.noAgent' as const, vars: { distro, agent } })),
    ...(isClaudeOut(machine) ? [{ key: 'machine.agentLoggedOut' as const, vars: { agent: AGENT, machine: distro } }] : []),
    ...(hasNoGh || machine.logins?.gh?.loggedIn === false ? [{ key: 'machine.status.noGh' as const, vars: { distro } }] : []),
  ];
}
