// The processes without an activity (#981): a table's rows whose pty ended, joined with that pty's record. Pure, on the main thread.
import { isProvenRow } from './attribution.js';
import type { HealthOwners } from './pty-owners.js';
import type { PtyRecord } from './pty-records.js';
import type { OrphanEntry, ProcessRow, ProcessTable } from './types.js';

export interface OrphansFrom {
  table: ProcessTable;
  cpuOf(row: ProcessRow): number | undefined;
  records: readonly PtyRecord[]; // the machine's that are not live
  owners: HealthOwners;
  machine: string;
  platform: NodeJS.Platform;
}

// A terminal that woke has a record per start: the latest says when it ended and where it ran
const latestById = (records: readonly PtyRecord[]): ReadonlyMap<string, PtyRecord> =>
  new Map([...records].sort((a, b) => a.startedAt - b.startedAt).map((record) => [record.id, record]));

function entryOf(row: ProcessRow, record: PtyRecord, { table, cpuOf, owners, machine, platform }: OrphansFrom): OrphanEntry {
  const { role, exitedAt, branch, activityId } = record;
  const cpu = cpuOf(row);
  const isGone = branch !== undefined && !(activityId !== undefined && owners.worktrees.has(activityId));
  return {
    machine, ...(table.bootId === undefined ? {} : { bootId: table.bootId }), pid: row.pid, startKey: row.startKey, startedAt: row.startedAt, name: row.name,
    ptyId: row.ptyId, ...(role === undefined ? {} : { role }), ...(cpu === undefined ? {} : { cpu }), ram: row.ram, isProven: isProvenRow(row, platform),
    why: isGone ? 'worktreeGone' : 'ended', ...(exitedAt === undefined ? {} : { endedAt: exitedAt }), ...(isGone ? { branch } : {}),
  };
}

export const byRam = (a: OrphanEntry, b: OrphanEntry): number => b.ram - a.ram;

/** The rows no activity owns now and whose pty had ended when the table was read: what was still dying with its pty is not listed. */
export function orphansOf(from: OrphansFrom): OrphanEntry[] {
  const { table, records, owners } = from;
  const owned = new Set(owners.ptys.map(({ id }) => id));
  const latest = latestById(records);
  return table.rows.flatMap((row): OrphanEntry[] => {
    const record = latest.get(row.ptyId);
    const isLeft = record !== undefined && !owned.has(row.ptyId) && (record.exitedAt === undefined || record.exitedAt < table.at);
    return isLeft ? [entryOf(row, record, from)] : [];
  }).sort(byRam);
}
