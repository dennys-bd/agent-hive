// Which pty a process belongs to (#978). Its own HIVE_PTY_ID alone is not enough: macOS hides the environment of /bin/sh and /bin/zsh, and a
// node program that sets its title overwrites it, so a process with none takes its nearest ancestor's.
import type { Asked, EndedPty, ProcessRow, ProcessTable, PtyRef, RawProcess } from './types.js';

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

/** What a reader keeps of the HIVE_PTY_ID a process shows: one asked about, or only that it is another's (#981). An empty one is none. */
export function shownTag(id: string | undefined, ids: ReadonlySet<string>): Pick<RawProcess, 'tag' | 'isForeign'> {
  if (id === undefined || id === '') return { tag: undefined };
  return ids.has(id) ? { tag: id } : { tag: undefined, isForeign: true };
}

const isUnder = (all: ByPid, top: number) => (row: RawProcess): boolean => {
  for (const { pid } of lineage(row, all)) if (pid === top) return true;
  return false;
};

// The first tag from the process up decides, a foreign one included: what another Hive runs below a leftover is not this one's
function leftTo(row: RawProcess, all: ByPid, ids: ReadonlySet<string>): string | undefined {
  for (const { tag, isForeign } of lineage(row, all)) {
    if (isForeign) return undefined;
    if (tag !== undefined) return ids.has(tag) ? tag : undefined;
  }
  return undefined;
}

// Windows shows no environment, and gives a dead pid to another process: only a child created in its pty's life is surely its
// The exit is heard after the shell died (ConPTY drains its output first), so the span may outlive the pid: who holds it now has its own children
function childOf({ ppid, startedAt, isForeign }: RawProcess, all: ByPid, ended: readonly EndedPty[]): string | undefined {
  const holder = all.get(ppid);
  if (isForeign || (holder !== undefined && holder.startedAt <= startedAt)) return undefined;
  return ended.find(({ span }) => span !== undefined && ppid === span.pid && startedAt >= span.from && startedAt <= span.to)?.id;
}

/** The ended pty of each process no live pty has (#981), by pid. Never the daemon's own tree: started from a Hive terminal, it carries that
 *  terminal's id, and would read as what the terminal left. */
export function endedOf(
  rows: readonly RawProcess[], ended: readonly EndedPty[], live: ReadonlyMap<number, string>, daemonPid: number, platform: NodeJS.Platform,
): ReadonlyMap<number, string> {
  const all = byPid(rows);
  const ids = new Set(ended.map(({ id }) => id));
  const isDaemons = isUnder(all, daemonPid);
  return new Map(rows.flatMap((row): [number, string][] => {
    if (live.has(row.pid) || isDaemons(row)) return [];
    const id = platform === 'win32' ? childOf(row, all, ended) : leftTo(row, all, ids);
    return id === undefined ? [] : [[row.pid, id]];
  }));
}

/** Whether a row of an ended pty is proven this Hive's (#981), for the list and for the end: by its own tag, or on Windows by how it was found. */
export const isProvenRow = ({ tag, ptyId }: Pick<ProcessRow, 'tag' | 'ptyId'>, platform: NodeJS.Platform): boolean => platform === 'win32' || tag === ptyId;

/** The Hive's resident bytes: every process of a pty, the daemon and all it started. */
export function hiveRam(rows: readonly RawProcess[], owned: ReadonlyMap<number, string>, daemonPid: number): number {
  const isDaemons = isUnder(byPid(rows), daemonPid);
  return rows.filter((row) => owned.has(row.pid) || isDaemons(row)).reduce((sum, { ram }) => sum + ram, 0);
}

// Named field by field, so nothing a reader adds to a raw row crosses by accident
function rowOf({ pid, ppid, startKey, startedAt, name, cpuMs, ram, tag }: RawProcess, ptyId: string): ProcessRow {
  return { pid, ppid, startKey, startedAt, name, cpuMs, ram, ptyId, ...(tag === undefined ? {} : { tag }) };
}

export interface TableFacts { daemonPid: number; at: number; cores: number; platform: NodeJS.Platform }

/** What leaves the worker thread, or a distro's helper (#979), of a whole system's processes: those of the ptys asked about, and the Hive's total. */
export function tableOf(raw: readonly RawProcess[], { ptys, ended }: Asked, { daemonPid, at, cores, platform }: TableFacts): ProcessTable {
  const live = ptyOf(raw, ptys);
  const owned = new Map([...live, ...endedOf(raw, ended, live, daemonPid, platform)]);
  const rows = raw.flatMap((row): ProcessRow[] => {
    const ptyId = owned.get(row.pid);
    return ptyId === undefined ? [] : [rowOf(row, ptyId)];
  });
  return { at, cores, ram: hiveRam(raw, owned, daemonPid), rows };
}
