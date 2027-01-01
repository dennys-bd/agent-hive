// The process table on macOS and Linux (#978). Only types and script-name.ts are imported: a WSL distro's helper will load this file too (#979).
// Both readers see every environment of the user's processes: what they answer holds the tag asked about and nothing else of it.
import { scriptName } from './script-name.js';
import type { ProcessIo, RawProcess } from './types.js';

const KB = 1024;
const MS = 1000;
const TICK_MS = 10; // USER_HZ is 100 on every Linux the Hive runs on
const PS = '/bin/ps';
// lstart follows the locale and the time zone. 64 MB: with the environments, a Mac in use prints half of execFile's default
const PS_OPTIONS = { env: { LC_ALL: 'C', TZ: 'UTC' }, timeout: 5000, maxBuffer: 64 * KB * KB };
const PS_ROW = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(\d+)\s+([\d:.]+) (.{16}) (.+)$/; // ucomm is padded to its 16
const TAG = 'HIVE_PTY_ID=';

const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/^-/, '');

// A program may replace its command line with a title of its own, whose words may be its arguments: what it runs is read from a line only when the
// line still names the program the system started. name: the system's own, cut to 15 or 16 characters
const scriptOf = (name: string, program: string, argv: readonly string[]): string | undefined =>
  (baseOf(program).slice(0, name.length).toLowerCase() === name.toLowerCase() ? scriptName(name, argv) : undefined);

const secondsOf = (time: string): number => time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);

// ps -E prints the arguments and then the environment, all split by spaces; a line break inside a value comes as \012. The arguments end at
// the first word that assigns, which an environment always starts with. The program is cut first: its own path may hold a space or a `=`. An
// argument may name a tag too, so the last one asked about counts
function seenIn(line: string, comm: string, ids: ReadonlySet<string>): { argv: string[]; tag?: string } {
  const words = (line.startsWith(`${comm} `) ? line.slice(comm.length + 1) : line.split(' ').slice(1).join(' ')).split(' ');
  const env = words.findIndex((word) => word.includes('=') && !word.startsWith('-'));
  const tag = words.filter((word) => word.startsWith(TAG)).map((word) => word.slice(TAG.length)).filter((id) => ids.has(id)).at(-1);
  return { argv: words.slice(0, env < 0 ? undefined : env), tag };
}

const linesByPid = (stdout: string): ReadonlyMap<number, string> => new Map(stdout.split('\n').flatMap((line): [number, string][] => {
  const match = /^\s*(\d+) (.*)$/.exec(line);
  return match === null ? [] : [[Number(match[1]), match[2]]];
}));

export async function readDarwinProcesses(io: ProcessIo, ids: ReadonlySet<string>): Promise<RawProcess[]> {
  const [table, environments] = await Promise.all([
    io.exec(PS, ['-axo', 'pid=,ppid=,lstart=,rss=,time=,ucomm=,comm='], PS_OPTIONS),
    io.exec(PS, ['-axEww', '-o', 'pid=,command='], PS_OPTIONS),
  ]);
  const lines = linesByPid(environments.stdout);
  return table.stdout.split('\n').flatMap((line): RawProcess[] => {
    const match = PS_ROW.exec(line);
    if (match === null) return [];
    const [, pid, ppid, startKey, rss, time, ucomm, comm] = match;
    const name = ucomm.trimEnd(); // comm follows the program's title, ucomm never does
    const { argv, tag } = seenIn(lines.get(Number(pid)) ?? '', comm, ids);
    return [{
      pid: Number(pid), ppid: Number(ppid), startKey, startedAt: Date.parse(`${startKey} UTC`), name, script: scriptOf(name, comm, argv),
      cpuMs: Math.round(secondsOf(time) * MS), ram: Number(rss) * KB, tag,
    }];
  });
}

// Node names its main thread MainThread, and the kernel shows that as the process's name: the program is then its executable's. cmdline is read for
// an interpreter and for no other process. A title may be the kernel's name here, so only its first word, its program, is kept
const READS_ARGV = /^(?:node|bun|deno|python|ruby|perl)/i;
function linuxProgram(io: ProcessIo, pid: string, comm: string): Pick<RawProcess, 'name' | 'script'> {
  const name = comm === 'MainThread' ? baseOf((io.readLink(`/proc/${pid}/exe`) ?? comm).replace(/ \(deleted\)$/, '')) : baseOf(comm.split(' ')[0]);
  if (!READS_ARGV.test(name)) return { name, script: undefined };
  const [program, ...argv] = (io.readProc(`/proc/${pid}/cmdline`) ?? '').split('\0');
  return { name, script: scriptOf(name, program, argv) };
}

function linuxProcess(io: ProcessIo, pid: string, bootAt: number, ids: ReadonlySet<string>): RawProcess[] {
  const stat = io.readProc(`/proc/${pid}/stat`);
  const status = io.readProc(`/proc/${pid}/status`);
  if (stat === undefined || status === undefined) return []; // it ended meanwhile
  const close = stat.lastIndexOf(')'); // a name may hold one
  const fields = stat.slice(close + 2).split(' '); // from field 3 on
  const startKey = fields[19];
  const tag = (io.readProc(`/proc/${pid}/environ`) ?? '').split('\0').find((entry) => entry.startsWith(TAG))?.slice(TAG.length);
  return [{
    pid: Number(pid), ppid: Number(fields[1]), startKey, startedAt: Math.round(bootAt + Number(startKey) * TICK_MS),
    ...linuxProgram(io, pid, stat.slice(stat.indexOf('(') + 1, close)),
    cpuMs: (Number(fields[11]) + Number(fields[12])) * TICK_MS, ram: Number(/^VmRSS:\s+(\d+) kB/m.exec(status)?.[1] ?? 0) * KB,
    tag: tag !== undefined && ids.has(tag) ? tag : undefined,
  }];
}

/** Synchronous under its promise: over a thousand async reads would queue on the thread pool the daemon shares. */
export async function readLinuxProcesses(io: ProcessIo, ids: ReadonlySet<string>): Promise<RawProcess[]> {
  const uptime = Number.parseFloat(io.readProc('/proc/uptime') ?? '');
  if (Number.isNaN(uptime)) throw new Error('no /proc/uptime');
  const bootAt = io.now() - uptime * MS;
  return io.listProc().flatMap((pid) => linuxProcess(io, pid, bootAt, ids));
}
