import { useEffect, useRef, useState } from 'react';
import { type MessageKey, t } from '../i18n.js';
import { getJson, postJson } from './api.js';
import { toast } from './toast.js';
import { AGENT_IDS, LOCAL_MACHINE, type MachineId, type MachineStatus, WSL_MACHINE_PREFIX } from '../../types.js';
import type { WslFacts } from '../../workspace-place.js';

const LOCAL_ONLY: readonly MachineStatus[] = [{ id: LOCAL_MACHINE, status: 'ready', used: false, lacks: [] }];
const AGENT = 'claude'; // the agent named on a distro with none at all, and the only one whose login is read

/** A copy line of a distro's problems: its i18n key and params. isNode (#1327): the card adds how to install it. */
export interface MachineProblem { key: MessageKey; vars: Record<string, string>; isNode?: true }

const isStatus = (m: unknown): m is MachineStatus => typeof m === 'object' && m !== null && typeof (m as { id?: unknown }).id === 'string'
  && typeof (m as { status?: unknown }).status === 'string' && Array.isArray((m as { lacks?: unknown }).lacks);
interface Answer { machines: MachineStatus[]; wsl?: unknown; defaultDistro?: unknown }
// a row without a string id or status, or with no lacks, would throw in render, so any such row makes the whole answer malformed
const isList = (answer: unknown): answer is Answer => {
  const machines = typeof answer === 'object' && answer !== null ? (answer as { machines?: unknown }).machines : undefined;
  return Array.isArray(machines) && machines.every(isStatus);
};

export const distroOf = (id: MachineId): string => id.slice(WSL_MACHINE_PREFIX.length);

// #1327: what the folder's rule needs of the host. No wsl is not a Windows
function factsOf({ machines, wsl, defaultDistro }: Answer): WslFacts | undefined {
  if (typeof wsl !== 'boolean' || (defaultDistro !== undefined && typeof defaultDistro !== 'string')) return undefined;
  const distros = wsl ? machines.filter((m) => m.id.startsWith(WSL_MACHINE_PREFIX)).map((m) => distroOf(m.id)) : [];
  return { wsl, distros, ...(defaultDistro === undefined ? {} : { defaultDistro }) };
}

interface Read { machines?: readonly MachineStatus[]; facts?: WslFacts }
export interface MachinesRead { machines: readonly MachineStatus[] | undefined; facts: WslFacts | undefined; check(id: MachineId): Promise<void> }

/** The refusal of a distro that is stopped (a machine route's 409). */
export const isStopped = (err: unknown): boolean => (err as { body?: { reason?: unknown } }).body?.reason === 'stopped';

// A check reads one unused distro: another one read before stays as it was, never back to not checked. stopped is no read: it may run by now
const withRead = (next: readonly MachineStatus[], before: readonly MachineStatus[] = []): readonly MachineStatus[] =>
  next.map((m) => (m.status === 'not_checked' ? (before.find((known) => known.id === m.id && known.status !== 'stopped') ?? m) : m));

/** GET /machines, read once per mount (#933): Settings reads it when the workspaces open, never again until they reopen. A failed or malformed
 *  answer is the local machine alone with no facts (#1327), so the card shows no switch. Undefined until it answers: a saved distro would
 *  otherwise flash as not found. check (#1324) asks for the read of a distro no workspace uses, which the list leaves unread, once at a time. */
export function useMachines(): MachinesRead {
  const [read, setRead] = useState<Read>({});
  const live = useRef(false);
  const checking = useRef<ReadonlySet<MachineId>>(new Set());
  useEffect(() => {
    live.current = true;
    const settle = (next: Read): void => { if (live.current) setRead(next); };
    getJson<unknown>('/machines').then(
      (answer) => settle(isList(answer) ? { machines: answer.machines, facts: factsOf(answer) } : { machines: LOCAL_ONLY }),
      () => settle({ machines: LOCAL_ONLY }),
    );
    return () => { live.current = false; };
  }, []);
  const check = async (id: MachineId): Promise<void> => {
    if (checking.current.has(id)) return;
    checking.current = new Set([...checking.current, id]);
    try {
      const answer = await postJson<unknown>('/tools/check', { machine: id });
      if (!isList(answer)) throw new Error('malformed answer');
      if (live.current) setRead((before) => ({ machines: withRead(answer.machines, before.machines), facts: factsOf(answer) ?? before.facts }));
    } catch (err) {
      if (!live.current) return;
      if (isStopped(err)) setRead((before) => ({ ...before, machines: before.machines?.map((m) => (m.id === id ? { ...m, status: 'stopped' } : m)) }));
      else toast.error(t('settings.workspaces.machineCheckFailed'));
    } finally {
      checking.current = new Set([...checking.current].filter((other) => other !== id));
    }
  };
  return { machines: read.machines, facts: read.facts, check };
}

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
  if (machine.status === 'stopped') return [{ key: 'machine.status.stopped', vars: { distro } }];
  if (machine.status === 'node_missing' || machine.status === 'node_old') return [{ key: 'settings.workspaces.place.node', vars: { distro }, isNode: true }];
  if (machine.status !== 'ready') return [{ key: 'machine.status.unreachable' as const, vars: { distro, reason: machine.status } }];
  const hasNoGh = machine.tools?.some((tool) => tool.tool === 'gh' && !tool.available) ?? false;
  return [
    ...missingAgents(machine).map((agent) => ({ key: 'machine.status.noAgent' as const, vars: { distro, agent } })),
    ...(isClaudeOut(machine) ? [{ key: 'machine.agentLoggedOut' as const, vars: { agent: AGENT, machine: distro } }] : []),
    ...(hasNoGh || machine.logins?.gh?.loggedIn === false ? [{ key: 'machine.status.noGh' as const, vars: { distro } }] : []),
  ];
}
