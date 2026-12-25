import { useEffect, useRef, useState } from 'react';
import { type MessageKey, t } from '../i18n.js';
import { getJson, postJson } from './api.js';
import { toast } from './toast.js';
import { LOCAL_MACHINE, type MachineId, type MachineStatus, WSL_MACHINE_PREFIX } from '../../types.js';

const LOCAL_ONLY: readonly MachineStatus[] = [{ id: LOCAL_MACHINE, status: 'ready', used: false, lacks: [] }];
const AGENT = 'claude'; // the one agent a workspace's worker needs on a distro

/** A copy line of a distro's problems: its i18n key and params. */
export interface MachineProblem { key: MessageKey; vars: Record<string, string> }

const isStatus = (m: unknown): m is MachineStatus => typeof m === 'object' && m !== null && typeof (m as { id?: unknown }).id === 'string' && typeof (m as { status?: unknown }).status === 'string';
// a row without a string id or status would throw in render, so any such row makes the whole answer malformed
const isList = (answer: unknown): answer is { machines: MachineStatus[] } => {
  const machines = typeof answer === 'object' && answer !== null ? (answer as { machines?: unknown }).machines : undefined;
  return Array.isArray(machines) && machines.every(isStatus);
};

export interface MachinesRead { machines: readonly MachineStatus[] | undefined; check(id: MachineId): Promise<void> }

// The refusal of a distro that stopped since the list was read (POST /tools/check's 409)
const isStopped = (err: unknown): boolean => (err as { body?: { reason?: unknown } }).body?.reason === 'stopped';

// A check reads one unused distro: another one read before stays as it was, never back to not checked. stopped is no read: it may run by now
const withRead = (next: readonly MachineStatus[], before: readonly MachineStatus[] = []): readonly MachineStatus[] =>
  next.map((m) => (m.status === 'not_checked' ? (before.find((known) => known.id === m.id && known.status !== 'stopped') ?? m) : m));

/** GET /machines, read once per mount (#933): Settings reads it when the workspaces open, never again until they reopen. A failed or malformed
 *  answer is the local machine alone, so the card shows no field. Undefined until it answers: a saved distro would otherwise flash as not found.
 *  check (#1324) asks for the read of a distro no workspace uses, which the list leaves unread. */
export function useMachines(): MachinesRead {
  const [machines, setMachines] = useState<readonly MachineStatus[]>();
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    const settle = (list: readonly MachineStatus[]): void => { if (live.current) setMachines(list); };
    getJson<unknown>('/machines').then((answer) => settle(isList(answer) ? answer.machines : LOCAL_ONLY), () => settle(LOCAL_ONLY));
    return () => { live.current = false; };
  }, []);
  const check = async (id: MachineId): Promise<void> => {
    try {
      const answer = await postJson<unknown>('/tools/check', { machine: id });
      if (!isList(answer)) throw new Error('malformed answer');
      if (live.current) setMachines((before) => withRead(answer.machines, before));
    } catch (err) {
      if (!live.current) return;
      if (isStopped(err)) setMachines((list) => list?.map((m) => (m.id === id ? { ...m, status: 'stopped' } : m)));
      else toast.error(t('settings.workspaces.machineCheckFailed'));
    }
  };
  return { machines, check };
}

export const distroOf = (id: MachineId): string => id.slice(WSL_MACHINE_PREFIX.length);

/** What stops a worker on this distro, one line each; none for the local machine, an unlisted one, one that was not read (#1324) or a ready
 *  distro with nothing missing. */
export function machineProblems(machine: MachineStatus | undefined): MachineProblem[] {
  if (machine === undefined || machine.id === LOCAL_MACHINE || machine.status === 'not_checked') return [];
  const distro = distroOf(machine.id);
  if (machine.status === 'stopped' || machine.status === 'node_missing' || machine.status === 'node_old') return [{ key: `machine.status.${machine.status}` as const, vars: { distro } }];
  if (machine.status !== 'ready') return [{ key: 'machine.status.unreachable' as const, vars: { distro, reason: machine.status } }];
  const hasNoAgent = machine.agents?.some((a) => a.agent === AGENT && !a.available) ?? false;
  const hasNoGh = machine.tools?.some((tool) => tool.tool === 'gh' && !tool.available) ?? false;
  return [
    ...(hasNoAgent ? [{ key: 'machine.status.noAgent' as const, vars: { distro, agent: AGENT } }] : []),
    ...(!hasNoAgent && machine.logins?.claude?.loggedIn === false ? [{ key: 'machine.agentLoggedOut' as const, vars: { agent: AGENT, machine: distro } }] : []),
    ...(hasNoGh || machine.logins?.gh?.loggedIn === false ? [{ key: 'machine.status.noGh' as const, vars: { distro } }] : []),
  ];
}
