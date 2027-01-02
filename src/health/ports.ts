// The TCP ports of a table's processes (#980): what is kept between two reads, and Linux's read. A WSL distro's helper and the page's wire load
// this file too, so it imports the types alone; the systems that need a command are in ports-commands.ts.
import { PORTS_TTL_MS, type ProcessRow, type ProcessTable, type ProcIo } from './types.js';

export type PidPorts = ReadonlyMap<number, readonly number[]>;
export type PidPort = readonly [pid: number, port: number];
/** pids: of the table's rows. Linux reads only theirs; the others may answer more, which is dropped. */
export type ReadPorts = (pids: readonly number[]) => Promise<PidPorts>;

/** One per machine, held by whoever reads its table. */
export interface Ports {
  addTo(table: ProcessTable): Promise<ProcessTable>; // never rejects, and never changes the table it is given
}

const PORT_MAX = 65_535;
const HEX = 16;
const TABLES = ['/proc/net/tcp', '/proc/net/tcp6'];
const LISTEN = '0A';
const SOCKET = /^socket:\[(\d+)\]$/;

export const isPort = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= PORT_MAX;

/** Each pid's ports, once each and ascending: a server on IPv4 and IPv6 has two sockets. A pair that did not parse is dropped alone. */
export function portsByPid(pairs: readonly PidPort[]): PidPorts {
  const valid = pairs.filter(([pid, port]) => Number.isInteger(pid) && pid > 0 && isPort(port));
  const portsOf = (pid: number): number[] => [...new Set(valid.filter(([owner]) => owner === pid).map(([, port]) => port))].sort((a, b) => a - b);
  return new Map([...new Set(valid.map(([pid]) => pid))].map((pid) => [pid, portsOf(pid)]));
}

const keyOf = ({ pid, startKey }: ProcessRow): string => `${pid} ${startKey}`; // a pid alone may be another process's by now

export function createPorts(read: ReadPorts, now: () => number): Ports {
  let kept: ReadonlyMap<string, readonly number[]> = new Map();
  let startedAt: number | undefined; // of the last read, a failed one included: it is not tried again at every table
  let reading: Promise<void> | undefined;
  const take = async (rows: readonly ProcessRow[]): Promise<void> => {
    const found = await read(rows.map(({ pid }) => pid)).catch((): PidPorts => new Map()); // ports never cost the table
    kept = new Map(rows.flatMap((row): [string, readonly number[]][] => {
      const ports = found.get(row.pid);
      return ports === undefined ? [] : [[keyOf(row), ports]];
    }));
  };
  const isFresh = (): boolean => startedAt !== undefined && now() >= startedAt && now() - startedAt < PORTS_TTL_MS;
  const withPorts = (row: ProcessRow): ProcessRow => {
    const ports = kept.get(keyOf(row));
    return ports === undefined ? row : { ...row, ports: [...ports] };
  };
  return {
    addTo: async (table) => {
      if (table.rows.length === 0) return table;
      if (!isFresh()) {
        startedAt = now();
        reading = take(table.rows);
      }
      await reading;
      return { ...table, rows: table.rows.map(withPorts) };
    },
  };
}

// [inode, port] of each listening line: "0: 0100007F:1F90 00000000:0000 0A … inode", the port in hexadecimal
function listenersIn(text: string): [string, number][] {
  return text.split('\n').flatMap((line): [string, number][] => {
    const fields = line.trim().split(/\s+/);
    return fields[3] === LISTEN ? [[fields[9], Number.parseInt(fields[1].slice(fields[1].lastIndexOf(':') + 1), HEX)]] : [];
  });
}

/** Linux and WSL 2: a socket is its inode, in the system's list and among the files a process holds. WSL 1's list is empty, so it has no port. */
export function linuxPorts(io: ProcIo): ReadPorts {
  return async (pids) => {
    const byInode = new Map(TABLES.flatMap((path) => listenersIn(io.readProc(path) ?? '')));
    if (byInode.size === 0) return new Map();
    const portsOf = (pid: number): PidPort[] => io.listFds(pid).flatMap((fd): PidPort[] => {
      const inode = SOCKET.exec(io.readLink(`/proc/${pid}/fd/${fd}`) ?? '')?.[1];
      const port = inode === undefined ? undefined : byInode.get(inode);
      return port === undefined ? [] : [[pid, port]];
    });
    return portsByPid(pids.flatMap(portsOf));
  };
}
