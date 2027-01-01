import { execFile } from 'node:child_process';
import { readFile, statfs } from 'node:fs/promises';
import { cpus, freemem, totalmem } from 'node:os';
import { promisify } from 'node:util';
import { readDarwin } from './machine-darwin.js';
import { readLinux } from './machine-linux.js';
import { readWin32 } from './machine-win32.js';
import type { CoreTimes, CpuTicks, MachineIo, MachineReading, SystemReading } from './types.js';

const execFileAsync = promisify(execFile);
const READERS: Partial<Record<NodeJS.Platform, (io: MachineIo) => Promise<SystemReading>>> = { darwin: readDarwin, linux: readLinux, win32: readWin32 };

/** The real reads, for the worker thread alone (#975): on Linux cpus(), totalmem() and rss() read /proc, which the main thread must not do per sample. */
export const machineIo = (home: string): MachineIo => ({
  exec: (file, args, opts) => execFileAsync(file, args, opts),
  readText: (path) => readFile(path, 'utf8'),
  cpus, totalmem, freemem,
  rss: () => process.memoryUsage.rss(), // the whole process's, though a thread asks
  diskFree: async () => {
    const { bavail, bsize } = await statfs(home);
    return bavail * bsize;
  },
});

// A figure that does not read is absent and the page shows a dash for it: one of them must not cost the others, and every 10 s is no place for a log line
async function attempt<T>(read: () => T | Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch {
    return undefined;
  }
}

function ticksOf(cores: readonly CoreTimes[]): CpuTicks {
  const all = cores.map(({ times }) => ({ idle: times.idle, total: times.user + times.nice + times.sys + times.idle + times.irq }));
  const total = all.reduce((sum, core) => sum + core.total, 0);
  return { busy: total - all.reduce((sum, core) => sum + core.idle, 0), total };
}

/** One reading of the machine on `platform`. Never rejects. */
export async function readMachine(platform: NodeJS.Platform, io: MachineIo): Promise<MachineReading> {
  const [cores, rss, diskFree, system] = await Promise.all([
    attempt(() => io.cpus()), attempt(() => io.rss()), attempt(() => io.diskFree()), attempt(async () => READERS[platform]?.(io)),
  ]);
  // os.cpus() answers an empty list where the system does not say: that is no figure, not a machine of 0 cores
  const listed = cores === undefined || cores.length === 0 ? {} : { cores: cores.length, cpuTicks: ticksOf(cores) };
  return { ...listed, rss, diskFree, ...system };
}
