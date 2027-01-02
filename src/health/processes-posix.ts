// The process table on macOS and Linux (#978). Only the tag rule and types are imported: a WSL distro's helper will load this file too (#979).
// Both readers see every environment of the user's processes, and macOS's every argument: what they answer holds the tag asked about and nothing else of them.
import { shownTag } from './attribution.js';
import type { ProcessIo, ProcIo, RawProcess } from './types.js';

const KB = 1024;
const MS = 1000;
const TICK_MS = 10; // USER_HZ is 100 on every Linux the Hive runs on
const PS = '/bin/ps';
// lstart follows the locale and the time zone. 64 MB: with the environments, a Mac in use prints half of execFile's default
const PS_OPTIONS = { env: { LC_ALL: 'C', TZ: 'UTC' }, timeout: 5000, maxBuffer: 64 * KB * KB };
const PS_ROW = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(\d+)\s+([\d:.]+)\s+(.*\S)\s*$/;
const TAG = 'HIVE_PTY_ID=';

const secondsOf = (time: string): number => time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);

// ps -E prints the arguments and then the environment, all split by spaces; a line break inside a value comes as \012. An argument may name a tag
// too, so the line's last one counts, asked about or not (#981): the environment follows the arguments
function tagsIn(stdout: string): ReadonlyMap<number, string> {
  return new Map(stdout.split('\n').flatMap((line): [number, string][] => {
    const tag = line.split(' ').filter((word) => word.startsWith(TAG)).at(-1)?.slice(TAG.length);
    return tag === undefined ? [] : [[Number.parseInt(line, 10), tag]];
  }));
}

export async function readDarwinProcesses(io: ProcessIo, ids: ReadonlySet<string>): Promise<RawProcess[]> {
  const [table, environments] = await Promise.all([
    io.exec(PS, ['-axo', 'pid=,ppid=,lstart=,rss=,time=,ucomm='], PS_OPTIONS),
    io.exec(PS, ['-axEww', '-o', 'pid=,command='], PS_OPTIONS),
  ]);
  const tags = tagsIn(environments.stdout);
  return table.stdout.split('\n').flatMap((line): RawProcess[] => {
    const match = PS_ROW.exec(line);
    if (match === null) return [];
    const [, pid, ppid, startKey, rss, time, name] = match; // ucomm, cut to 16 characters, since comm follows a title the program gave itself
    return [{
      pid: Number(pid), ppid: Number(ppid), startKey, startedAt: Date.parse(`${startKey} UTC`), name,
      cpuMs: Math.round(secondsOf(time) * MS), ram: Number(rss) * KB, ...shownTag(tags.get(Number(pid)), ids),
    }];
  });
}

// Node names its main thread MainThread, and the kernel shows that as the process's name. A title a program gave itself is its name here too, and may
// hold its arguments: only the first word is kept, and one that is a path gives way to the executable's name
function linuxName(io: ProcIo, pid: string, comm: string): string {
  const word = comm.split(' ')[0];
  if (word !== 'MainThread' && !word.includes('/')) return word;
  return io.readLink(`/proc/${pid}/exe`)?.replace(/ \(deleted\)$/, '').split('/').at(-1) ?? word.split('/')[0];
}

function linuxProcess(io: ProcIo, pid: string, bootAt: number, ids: ReadonlySet<string>): RawProcess[] {
  const stat = io.readProc(`/proc/${pid}/stat`);
  const status = io.readProc(`/proc/${pid}/status`);
  if (stat === undefined || status === undefined) return []; // it ended meanwhile
  const close = stat.lastIndexOf(')'); // a name may hold one
  const fields = stat.slice(close + 2).split(' '); // from field 3 on
  const startKey = fields[19];
  const tag = (io.readProc(`/proc/${pid}/environ`) ?? '').split('\0').find((entry) => entry.startsWith(TAG))?.slice(TAG.length);
  return [{
    pid: Number(pid), ppid: Number(fields[1]), startKey, startedAt: Math.round(bootAt + Number(startKey) * TICK_MS),
    name: linuxName(io, pid, stat.slice(stat.indexOf('(') + 1, close)),
    cpuMs: (Number(fields[11]) + Number(fields[12])) * TICK_MS, ram: Number(/^VmRSS:\s+(\d+) kB/m.exec(status)?.[1] ?? 0) * KB,
    ...shownTag(tag, ids),
  }];
}

/** Synchronous under its promise: over a thousand async reads would queue on the thread pool the daemon shares. */
export async function readLinuxProcesses(io: ProcIo, ids: ReadonlySet<string>): Promise<RawProcess[]> {
  const uptime = Number.parseFloat(io.readProc('/proc/uptime') ?? '');
  if (Number.isNaN(uptime)) throw new Error('no /proc/uptime');
  const bootAt = io.now() - uptime * MS;
  return io.listProc().flatMap((pid) => linuxProcess(io, pid, bootAt, ids));
}
