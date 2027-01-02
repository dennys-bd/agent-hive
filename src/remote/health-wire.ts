// A distro's health as it comes back from its helper (#979), rebuilt field by field: a wrong one is refused, an unknown one dropped. Free of
// node: like the rest of src/remote/.
import { isPort } from '../health/ports.js';
import type { DistroReading, ProcessRow, ProcessTable, Usage } from '../health/types.js';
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

function rowOf(wire: unknown, asked: readonly string[]): ProcessRow {
  const row = recordOf(wire);
  const ptyId = textOf(row.ptyId);
  if (!asked.includes(ptyId)) throw badAnswer(WHAT);
  return {
    pid: numberOf(row.pid), ppid: numberOf(row.ppid), startKey: textOf(row.startKey), startedAt: numberOf(row.startedAt),
    name: textOf(row.name), cpuMs: numberOf(row.cpuMs), ram: numberOf(row.ram), ptyId,
    ...(row.ports === undefined ? {} : { ports: portsOf(row.ports) }),
  };
}

// asked: undefined when no table was asked for, and then there must be none
function tableOf(wire: unknown, asked: readonly string[] | undefined): ProcessTable {
  const { at, cores, ram, bootId, rows } = recordOf(wire);
  if (asked === undefined || !Array.isArray(rows)) throw badAnswer(WHAT);
  return { at: numberOf(at), cores: numberOf(cores), ram: numberOf(ram), bootId: textOf(bootId), rows: rows.map((row: unknown) => rowOf(row, asked)) };
}

export function distroReadingOf(wire: unknown, asked: readonly string[] | undefined): DistroReading {
  const { memory, stalled, table } = recordOf(wire);
  return {
    ...(memory === undefined ? {} : { memory: usageOf(memory) }), ...(stalled === undefined ? {} : { stalled: numberOf(stalled) }),
    ...(table === undefined ? {} : { table: tableOf(table, asked) }),
  };
}
