// The process tables on the main thread (#978): the cache, the cpu between two tables, and the rows by activity.
import type { HealthOwners, PtyOwner } from './pty-owners.js';
import { type ActivityProcesses, type ProcessEntry, type ProcessesSnapshot, type ProcessRow, type ProcessTable, type PtyRef, TABLE_IDLE_MS, TABLE_TTL_MS } from './types.js';

const PERCENT = 100;
type CpuOf = (row: ProcessRow) => number | undefined;

const keyOf = ({ pid, startKey }: ProcessRow): string => `${pid} ${startKey}`; // a pid alone may be another process's by now

function cpuBetween(before: ProcessTable | undefined, { at, cores }: ProcessTable): CpuOf {
  const elapsed = before === undefined ? 0 : at - before.at;
  if (before === undefined || elapsed <= 0 || elapsed > TABLE_IDLE_MS) return () => undefined;
  const used = new Map(before.rows.map((row) => [keyOf(row), row.cpuMs]));
  return (row) => {
    const was = used.get(keyOf(row));
    return was === undefined || row.cpuMs < was ? undefined : ((row.cpuMs - was) / (elapsed * cores)) * PERCENT;
  };
}

const LAUNCHED = /^(?:ba)?sh$/;
const SHELLS_PASSED = 2; // past root

// The earliest of the rows with no parent among them
function firstOf(rows: readonly ProcessRow[]): ProcessRow | undefined {
  const pids = new Set(rows.map(({ pid }) => pid));
  return rows.filter(({ ppid }) => !pids.has(ppid)).reduce<ProcessRow | undefined>((first, row) => (first === undefined || row.startedAt < first.startedAt ? row : first), undefined);
}

// The pty's own process, and its rows without the Hive's wrapper. On Windows that is up to three: root is Git's bin\sh.exe, a launcher; the shell it
// starts runs the line; and when the line starts a native program on a console, that shell's fork waits for it. Each is the child of the one before. A
// shell of the user's own is not: what a fork execs has lost its parent. While nothing else runs, the last shell stays
function leadOf(rows: readonly ProcessRow[], { root, isLive }: PtyOwner, platform: NodeJS.Platform): { lead?: ProcessRow; rows: readonly ProcessRow[] } {
  const inner = rows.filter(({ pid }) => pid !== root);
  if (!isLive) return { rows: inner };
  let [lead, shown, parent] = [firstOf(inner), inner, root];
  for (let passed = 0; platform === 'win32' && passed < SHELLS_PASSED; passed += 1) {
    const shell = lead;
    if (shell === undefined || shell.ppid !== parent || !LAUNCHED.test(shell.name)) break;
    const rest = shown.filter((row) => row !== shell);
    const next = firstOf(rest);
    if (next === undefined) break;
    [lead, shown, parent] = [next, rest, shell.pid];
  }
  return { lead, rows: shown };
}

function entriesOf(all: readonly ProcessRow[], owner: PtyOwner, cpuOf: CpuOf, platform: NodeJS.Platform): ProcessEntry[] {
  const { lead, rows } = leadOf(all, owner, platform);
  const entry = (row: ProcessRow): ProcessEntry => {
    const cpu = cpuOf(row);
    return {
      pid: row.pid, startedAt: row.startedAt, name: row.name,
      ptyId: owner.id, role: owner.role, isChild: row !== lead, ...(cpu === undefined ? {} : { cpu }), ram: row.ram,
    };
  };
  return rows.map(entry).sort((a, b) => Number(a.isChild) - Number(b.isChild) || a.startedAt - b.startedAt);
}

function withSums(activityId: string, processes: ProcessEntry[]): ActivityProcesses {
  const cpus = processes.flatMap(({ cpu }) => (cpu === undefined ? [] : [cpu]));
  return {
    activityId, ...(cpus.length === 0 ? {} : { cpu: cpus.reduce((sum, cpu) => sum + cpu, 0) }),
    ram: processes.reduce((sum, { ram }) => sum + ram, 0), processes,
  };
}

function snapshotOf(table: ProcessTable, before: ProcessTable | undefined, owners: readonly PtyOwner[], platform: NodeJS.Platform): ProcessesSnapshot {
  const cpuOf = cpuBetween(before, table);
  const entries = owners.map((owner) => ({ activityId: owner.activityId, processes: entriesOf(table.rows.filter(({ ptyId }) => ptyId === owner.id), owner, cpuOf, platform) }));
  const ids = [...new Set(entries.filter(({ processes }) => processes.length > 0).map(({ activityId }) => activityId))];
  return {
    at: table.at, ram: table.ram,
    activities: ids.map((id) => withSums(id, entries.filter(({ activityId }) => activityId === id).flatMap(({ processes }) => processes))),
  };
}

export interface TableDeps {
  ask(ptys: PtyRef[]): Promise<ProcessTable | undefined>;
  owners(): HealthOwners; // read again when the answer comes: a pty may have ended meanwhile
  platform: NodeJS.Platform;
  now(): number;
}

export interface ProcessTables {
  read(): Promise<ProcessesSnapshot>; // the last table while it is fresh, else a new one
  latest(): ProcessesSnapshot | undefined; // the last table read, whatever its age, with the owners of now
}

export function createProcessTables({ ask, owners, platform, now }: TableDeps): ProcessTables {
  let last: ProcessTable | undefined;
  let before: ProcessTable | undefined;
  let taking: Promise<boolean> | undefined;
  const take = async (): Promise<boolean> => {
    const table = await ask(owners().ptys.map(({ id, root }) => (root === undefined ? { id } : { id, root })));
    if (table === undefined) return false;
    before = last;
    last = table;
    return true;
  };
  const isFresh = (): boolean => last !== undefined && now() >= last.at && now() - last.at < TABLE_TTL_MS;
  const latest = (): ProcessesSnapshot | undefined => (last === undefined ? undefined : snapshotOf(last, before, owners().ptys, platform));
  return {
    latest,
    read: async () => {
      if (!isFresh()) {
        taking ??= take().finally(() => { taking = undefined; });
        if (!(await taking)) return { activities: [] };
      }
      return latest() ?? { activities: [] };
    },
  };
}
