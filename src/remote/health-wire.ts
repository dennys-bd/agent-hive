// A distro's health as it comes back from its helper (#979), rebuilt field by field: a wrong one is refused, an unknown one dropped. Free of
// node: like the rest of src/remote/.
import { isPort } from '../health/ports.js';
import { type DistroReading, END_OUTCOMES, type EndOutcome, type ProcessRow, type ProcessTable, type Usage } from '../health/types.js';
import type { AskedPtys } from '../machine.js';
import { isRecord, isString } from './frames.js';
import { badAnswer } from './machine-wire.js';

const WHAT = 'health';

function recordOf(wire: unknown): Record<string, unknown> {
  if (!isRecord(wire)) throw badAnswer(WHAT);
  return wire;
}

function numberOf(wire: unknown): number {
  if (typeof wire !== 'number' || !Number.isFinite(wire)) throw badAnswer(WHAT);
  return wire;
}

function textOf(wire: unknown): string {
  if (!isString(wire)) throw badAnswer(WHAT);
  return wire;
}

function portsOf(wire: unknown): number[] {
  if (!Array.isArray(wire) || !wire.every(isPort)) throw badAnswer(WHAT);
  return [...wire];
}

function usageOf(wire: unknown): Usage {
  const { used, total } = recordOf(wire);
  return { used: numberOf(used), total: numberOf(total) };
}

function rowOf(wire: unknown, asked: ReadonlySet<string>): ProcessRow {
  const row = recordOf(wire);
  const idIn = (value: unknown): string => {
    const id = textOf(value);
    if (!asked.has(id)) throw badAnswer(WHAT);
    return id;
  };
  return {
    pid: numberOf(row.pid), ppid: numberOf(row.ppid), startKey: textOf(row.startKey), startedAt: numberOf(row.startedAt),
    name: textOf(row.name), cpuMs: numberOf(row.cpuMs), ram: numberOf(row.ram), ptyId: idIn(row.ptyId), ...(row.tag === undefined ? {} : { tag: idIn(row.tag) }),
    ...(row.ports === undefined ? {} : { ports: portsOf(row.ports) }),
  };
}

// asked: undefined when no table was asked for, and then there must be none
function tableOf(wire: unknown, asked: AskedPtys | undefined): ProcessTable {
  const { at, cores, ram, bootId, rows } = recordOf(wire);
  if (asked === undefined || !Array.isArray(rows)) throw badAnswer(WHAT);
  const ids = new Set([...asked.ptyIds, ...asked.endedIds]);
  return { at: numberOf(at), cores: numberOf(cores), ram: numberOf(ram), bootId: textOf(bootId), rows: rows.map((row: unknown) => rowOf(row, ids)) };
}

export function distroReadingOf(wire: unknown, asked: AskedPtys | undefined): DistroReading {
  const { memory, stalled, bootId, table } = recordOf(wire);
  return {
    ...(memory === undefined ? {} : { memory: usageOf(memory) }), ...(stalled === undefined ? {} : { stalled: numberOf(stalled) }),
    ...(bootId === undefined ? {} : { bootId: textOf(bootId) }), ...(table === undefined ? {} : { table: tableOf(table, asked) }),
  };
}

/** How an end went in the distro (#981); a word not of the list is refused, never taken for an end. */
export function endOutcomeOf(wire: unknown): EndOutcome {
  const outcome = END_OUTCOMES.find((known) => known === wire);
  if (outcome === undefined) throw badAnswer('outcome');
  return outcome;
}
