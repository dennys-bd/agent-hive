// Which pty a process belongs to (#978). Its own HIVE_PTY_ID alone is not enough: macOS hides the environment of /bin/sh and /bin/zsh, and a
// node program that sets its title overwrites it, so a process with none takes its nearest ancestor's.
import type { ProcessRow, ProcessTable, PtyRef, RawProcess } from './types.js';

type ByPid = ReadonlyMap<number, RawProcess>;
const byPid = (rows: readonly RawProcess[]): ByPid => new Map(rows.map((row) => [row.pid, row]));

// The process, then its parents. Windows gives a dead parent's pid to another process, so a parent younger than its child is none
function* lineage(row: RawProcess, all: ByPid): Generator<RawProcess> {
  const seen = new Set<number>();
  for (let at: RawProcess | undefined = row; at !== undefined && !seen.has(at.pid);) {
    yield at;
    seen.add(at.pid);
    const parent = all.get(at.ppid);
    at = parent !== undefined && parent.startedAt <= at.startedAt ? parent : undefined;
  }
}

/** The pty of each process that has one of `ptys`, by pid: the first known tag or known root, from the process up. */
export function ptyOf(rows: readonly RawProcess[], ptys: readonly PtyRef[]): ReadonlyMap<number, string> {
  const all = byPid(rows);
  const ids = new Set(ptys.map(({ id }) => id));
  const roots = new Map(ptys.flatMap(({ id, root }): [number, string][] => (root === undefined ? [] : [[root, id]])));
  const own = ({ pid, tag }: RawProcess): string | undefined => (tag !== undefined && ids.has(tag) ? tag : roots.get(pid));
  const find = (row: RawProcess): string | undefined => {
    for (const ancestor of lineage(row, all)) {
      const id = own(ancestor);
      if (id !== undefined) return id;
    }
    return undefined;
  };
  return new Map(rows.flatMap((row): [number, string][] => {
    const id = find(row);
    return id === undefined ? [] : [[row.pid, id]];
  }));
}

/** The Hive's resident bytes: every process of a pty, the daemon and all it started. */
export function hiveRam(rows: readonly RawProcess[], owned: ReadonlyMap<number, string>, daemonPid: number): number {
  const all = byPid(rows);
  const isDaemons = (row: RawProcess): boolean => {
    for (const { pid } of lineage(row, all)) if (pid === daemonPid) return true;
    return false;
  };
  return rows.filter((row) => owned.has(row.pid) || isDaemons(row)).reduce((sum, { ram }) => sum + ram, 0);
}

// Named field by field, so nothing a reader adds to a raw row crosses by accident
function rowOf({ pid, ppid, startKey, startedAt, name, cpuMs, ram }: RawProcess, ptyId: string): ProcessRow {
  return { pid, ppid, startKey, startedAt, name, cpuMs, ram, ptyId };
}

/** What leaves the worker thread, or a distro's helper (#979), of a whole system's processes: those of `ptys`, and the Hive's total. */
export function tableOf(raw: readonly RawProcess[], ptys: readonly PtyRef[], daemonPid: number, at: number, cores: number): ProcessTable {
  const owned = ptyOf(raw, ptys);
  const rows = raw.flatMap((row): ProcessRow[] => {
    const ptyId = owned.get(row.pid);
    return ptyId === undefined ? [] : [rowOf(row, ptyId)];
  });
  return { at, cores, ram: hiveRam(raw, owned, daemonPid), rows };
}
