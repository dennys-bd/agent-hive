// The process tables on the main thread (#978): the cache, the cpu between two tables, and the rows by activity.
import { LOCAL_MACHINE } from '../types.js';
import { byRam, orphansOf } from './orphans.js';
import type { HealthOwners, PtyOwner } from './pty-owners.js';
import { asEnded, type PtyRecord } from './pty-records.js';
import { type ActivityProcesses, type Asked, type ProcessEntry, type ProcessesSnapshot, type ProcessRow, type ProcessTable, TABLE_IDLE_MS, TABLE_TTL_MS } from './types.js';

const PERCENT = 100;
type CpuOf = (row: ProcessRow) => number | undefined;

const keyOf = ({ pid, startKey }: ProcessRow): string => `${pid} ${startKey}`; // a pid alone may be another process's by now

// No baseline across two boots (#979): on WSL 1 a pid and its ticks can repeat after a restart. Cores are 0 until the thread has counted them
function cpuBetween(before: ProcessTable | undefined, { at, cores, bootId }: ProcessTable): CpuOf {
  const elapsed = before === undefined ? 0 : at - before.at;
  if (before === undefined || before.bootId !== bootId || cores <= 0 || elapsed <= 0 || elapsed > TABLE_IDLE_MS) return () => undefined;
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

const WRAPPER = 'sh';

// The Hive's wrapper of a live pty on Linux whose pid nobody gave (#979): the daemon knows only wsl.exe's. A captured session's agent has its
// parent in the table, the terminal it was started in, so it is never taken for one
function wrapperOf(rows: readonly ProcessRow[], table: ProcessTable): number | undefined {
  const first = firstOf(rows);
  return first !== undefined && first.name === WRAPPER && !table.rows.some(({ pid }) => pid === first.ppid) ? first.pid : undefined;
}

function withRoot(owner: PtyOwner, rows: readonly ProcessRow[], table: ProcessTable, platform: NodeJS.Platform): PtyOwner {
  if (platform !== 'linux' || !owner.isLive || owner.root !== undefined) return owner;
  const root = wrapperOf(rows, table);
  return root === undefined ? owner : { ...owner, root };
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
      ...(row.ports === undefined ? {} : { ports: row.ports }),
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

type Place = Pick<TableDeps, 'platform' | 'machine'>;
interface Known { owners: HealthOwners; records: readonly PtyRecord[] }

const isPartialOn = (platform: NodeJS.Platform): boolean => platform === 'win32'; // #981: only a pty's direct children are found there

function snapshotOf(table: ProcessTable, before: ProcessTable | undefined, { owners, records }: Known, { platform, machine }: Place): ProcessesSnapshot {
  const cpuOf = cpuBetween(before, table);
  const entries = owners.ptys.map((owner) => {
    const rows = table.rows.filter(({ ptyId }) => ptyId === owner.id);
    return { activityId: owner.activityId, processes: entriesOf(rows, withRoot(owner, rows, table, platform), cpuOf, platform) };
  });
  const ids = [...new Set(entries.filter(({ processes }) => processes.length > 0).map(({ activityId }) => activityId))];
  return {
    at: table.at, ram: table.ram,
    activities: ids.map((id) => withSums(id, entries.filter(({ activityId }) => activityId === id).flatMap(({ processes }) => processes))),
    ...(machine === undefined || table.bootId === undefined ? {} : { distros: [{ machine, at: table.at, bootId: table.bootId }] }),
    orphans: { processes: orphansOf({ table, cpuOf, records, owners, machine: machine ?? LOCAL_MACHINE, platform }), isPartial: isPartialOn(platform) },
  };
}

/** The host's answer with the distros' that were read (#979). An activity runs on one machine, so none is in two of them. */
export function joined(host: ProcessesSnapshot, distros: readonly ProcessesSnapshot[]): ProcessesSnapshot {
  const read = distros.filter(({ at }) => at !== undefined);
  if (read.length === 0) return host;
  const all = [host, ...read];
  return {
    ...(host.at === undefined ? {} : { at: host.at, ram: all.reduce((sum, { ram = 0 }) => sum + ram, 0) }),
    activities: all.flatMap(({ activities }) => activities), distros: read.flatMap(({ distros: tables = [] }) => tables),
    orphans: { processes: all.flatMap(({ orphans }) => orphans.processes).sort(byRam), isPartial: host.orphans.isPartial },
  };
}

export interface TableDeps {
  ask(asked: Asked): Promise<ProcessTable | undefined>;
  owners(): HealthOwners; // read again when the answer comes: a pty may have ended meanwhile
  records(): readonly PtyRecord[]; // #981: this machine's that are not live, read again as the owners are
  platform: NodeJS.Platform;
  machine?: string; // #979: the distro whose tables these are; absent for the host's
  now(): number;
}

export interface ProcessTables {
  read(): Promise<ProcessesSnapshot>; // the last table while it is fresh, else a new one
  latest(): ProcessesSnapshot | undefined; // the last table read, whatever its age, with the owners of now
  expire(): void; // #981: the next read takes a new table, however fresh the last one is
}

/** What to look for on one machine: its owners' ptys, then the ended ones of its records (#981). */
export const askedOf = ({ ptys }: HealthOwners, records: readonly PtyRecord[]): Asked =>
  ({ ptys: ptys.map(({ id, root }) => (root === undefined ? { id } : { id, root })), ended: records.map(asEnded) });

export function createProcessTables({ ask, owners, records, platform, machine, now }: TableDeps): ProcessTables {
  const unread: ProcessesSnapshot = { activities: [], orphans: { processes: [], isPartial: isPartialOn(platform) } };
  let last: ProcessTable | undefined;
  let before: ProcessTable | undefined;
  let taking: Promise<boolean> | undefined;
  let expiries = 0; // a table counts as fresh only when it was asked for after the last one
  let lastOf = 0;
  let takingOf = 0;
  const take = async (): Promise<boolean> => {
    const askedAt = expiries;
    const table = await ask(askedOf(owners(), records()));
    if (table === undefined) return false;
    before = last;
    last = table;
    lastOf = askedAt;
    return true;
  };
  const isFresh = (): boolean => lastOf === expiries && last !== undefined && now() >= last.at && now() - last.at < TABLE_TTL_MS;
  const latest = (): ProcessesSnapshot | undefined => (last === undefined ? undefined : snapshotOf(last, before, { owners: owners(), records: records() }, { platform, machine }));
  return {
    latest,
    expire: () => { expiries += 1; },
    read: async () => {
      while (taking !== undefined && takingOf !== expiries) await taking; // one that began before the end may still show what was ended
      if (!isFresh()) {
        if (taking === undefined) {
          takingOf = expiries;
          taking = take().finally(() => { taking = undefined; });
        }
        if (!(await taking)) return unread;
      }
      return latest() ?? unread;
    },
  };
}
