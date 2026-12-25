import { useEffect, useRef, useState } from 'react';
import { type MessageKey, t } from '../i18n.js';
import { getJson, postJson } from './api.js';
import { toast } from './toast.js';
import { AGENT_IDS, type HostFacts, LOCAL_MACHINE, type MachineId, type MachinesAnswer, type MachineStatus, WSL_MACHINE_PREFIX } from '../../types.js';

interface Read { machines: readonly MachineStatus[]; host: HostFacts }

const NO_FACTS: HostFacts = {};
const FAILED_READ: Read = { machines: [{ id: LOCAL_MACHINE, status: 'ready', used: false, lacks: [] }], host: NO_FACTS };
const AGENT = 'claude'; // the agent named on a distro with none at all, and the only one whose login is read

/** A copy line of a distro's problems: its i18n key and params. */
export interface MachineProblem { key: MessageKey; vars: Record<string, string> }

const isStatus = (m: unknown): m is MachineStatus => typeof m === 'object' && m !== null && typeof (m as { id?: unknown }).id === 'string'
  && typeof (m as { status?: unknown }).status === 'string' && Array.isArray((m as { lacks?: unknown }).lacks);
// a row without a string id or status, or with no lacks, would throw in render, so any such row makes the whole answer malformed
const isAnswer = (answer: unknown): answer is MachinesAnswer => {
  const machines = typeof answer === 'object' && answer !== null ? (answer as { machines?: unknown }).machines : undefined;
  return Array.isArray(machines) && machines.every(isStatus);
};

function readOf(answer: unknown): Read {
  if (!isAnswer(answer)) throw new Error('malformed answer');
  const { machines, ...host } = answer;
  return { machines, host };
}

/** host: {} before the answer, off Windows and after a failed read. recheck (#1343): every machine again, and the unused distro it names. */
export interface MachinesRead {
  machines: readonly MachineStatus[] | undefined;
  host: HostFacts;
  check(id: MachineId): Promise<void>;
  recheck(id?: MachineId): Promise<void>;
}

const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
// The refusal of a distro that stopped since the list was read (POST /tools/check's 409)
const isStopped = (err: unknown): boolean => (err as { body?: { reason?: unknown } }).body?.reason === 'stopped';
// The named distro is stopped or gone: the route refuses before it reads anything
const isNotThere = (err: unknown): boolean => [HTTP_NOT_FOUND, HTTP_CONFLICT].some((status) => (err as { status?: unknown }).status === status);

// A check reads one unused distro: another one read before stays as it was, never back to not checked. stopped is no read: it may run by now
const withRead = (next: readonly MachineStatus[], before: readonly MachineStatus[] = []): readonly MachineStatus[] =>
  next.map((m) => (m.status === 'not_checked' ? (before.find((known) => known.id === m.id && known.status !== 'stopped') ?? m) : m));

// Named first: a "stopped" on the page may be old. Refused, it asks again with no machine, so the others are still read
async function checkAll(id: MachineId | undefined): Promise<unknown> {
  try {
    return await postJson<unknown>('/tools/check', id === undefined ? undefined : { machine: id });
  } catch (err) {
    if (id === undefined || !isNotThere(err)) throw err;
    return postJson<unknown>('/tools/check');
  }
}

/** GET /machines, read once per mount (#933): Settings reads it when the workspaces open, never again until they reopen. A failed or malformed
 *  answer is the local machine alone, so the card shows no field. Undefined until it answers: a saved distro would otherwise flash as not found.
 *  check (#1324) asks for the read of a distro no workspace uses, which the list leaves unread; recheck (#1343) reads all of them and leaves a
 *  failure to its caller. */
export function useMachines(): MachinesRead {
  const [read, setRead] = useState<Read>();
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    // a check that answered first read more, and later
    const settle = (first: Read): void => { if (live.current) setRead((before) => before ?? first); };
    getJson<unknown>('/machines').then((answer) => settle(readOf(answer))).catch(() => settle(FAILED_READ));
    return () => { live.current = false; };
  }, []);
  const take = (answer: unknown): void => {
    const { machines, host } = readOf(answer);
    if (live.current) setRead((before) => ({ machines: withRead(machines, before?.machines), host }));
  };
  const check = async (id: MachineId): Promise<void> => {
    try {
      take(await postJson<unknown>('/tools/check', { machine: id }));
    } catch (err) {
      if (!live.current) return;
      if (isStopped(err)) setRead((before) => before && { ...before, machines: before.machines.map((m) => (m.id === id ? { ...m, status: 'stopped' } : m)) });
      else toast.error(t('settings.workspaces.machineCheckFailed'));
    }
  };
  const recheck = async (id?: MachineId): Promise<void> => take(await checkAll(id));
  return { machines: read?.machines, host: read?.host ?? NO_FACTS, check, recheck };
}

export const distroOf = (id: MachineId): string => id.slice(WSL_MACHINE_PREFIX.length);

const isAgent = (what: string): boolean => (AGENT_IDS as readonly string[]).includes(what);
const isBlocking = ({ kind, level }: MachineStatus['lacks'][number], wanted: 'install' | 'login'): boolean => kind === wanted && level === 'blocking';

// #1330: the agents a stage runs, once a workspace is there. Before that no lack is blocking, and any one agent is enough to start with
function missingAgents({ used, lacks, agents = [] }: MachineStatus): string[] {
  if (used) return lacks.filter((lack) => isBlocking(lack, 'install') && isAgent(lack.what)).map((lack) => lack.what);
  return agents.length > 0 && !agents.some((a) => a.available) ? [AGENT] : [];
}

const isClaudeOut = ({ used, lacks, logins }: MachineStatus): boolean =>
  (used ? lacks.some((lack) => isBlocking(lack, 'login') && lack.what === AGENT) : logins?.claude?.loggedIn === false);

/** What stops a worker on this distro, one line each; none for the local machine, an unlisted one, one that was not read (#1324) or a ready
 *  distro with nothing missing. */
export function machineProblems(machine: MachineStatus | undefined): MachineProblem[] {
  if (machine === undefined || machine.id === LOCAL_MACHINE || machine.status === 'not_checked') return [];
  const distro = distroOf(machine.id);
  if (machine.status === 'stopped' || machine.status === 'node_missing' || machine.status === 'node_old') return [{ key: `machine.status.${machine.status}` as const, vars: { distro } }];
  if (machine.status !== 'ready') return [{ key: 'machine.status.unreachable' as const, vars: { distro, reason: machine.status } }];
  const hasNoGh = machine.tools?.some((tool) => tool.tool === 'gh' && !tool.available) ?? false;
  return [
    ...missingAgents(machine).map((agent) => ({ key: 'machine.status.noAgent' as const, vars: { distro, agent } })),
    ...(isClaudeOut(machine) ? [{ key: 'machine.agentLoggedOut' as const, vars: { agent: AGENT, machine: distro } }] : []),
    ...(hasNoGh || machine.logins?.gh?.loggedIn === false ? [{ key: 'machine.status.noGh' as const, vars: { distro } }] : []),
  ];
}
