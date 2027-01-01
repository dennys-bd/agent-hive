// Linux's reads (#975). Types only: a WSL distro's helper will load this file too (#979), and it bundles nothing of the daemon's
import type { MachineIo, Pressure, SystemReading, Usage } from './types.js';

const KB = 1024;

function bytesOf(text: string, row: string): number | undefined {
  const kb = new RegExp(`^${row}:\\s+(\\d+) kB`, 'm').exec(text)?.[1];
  return kb === undefined ? undefined : Number(kb) * KB;
}

const usage = (total: number | undefined, free: number | undefined): Usage | undefined =>
  total === undefined || free === undefined ? undefined : { used: total - free, total };

/** MemAvailable, not MemFree: the file cache a program can take back is not in use. A kernel without it gives no memory, unless the caller lets
 *  MemFree stand for it: WSL 1 has no MemAvailable, and its two figures are the Windows machine's (#979). */
export const parseMeminfo = (text: string, canUseFree = false): { memory?: Usage; swap?: Usage } => ({
  memory: usage(bytesOf(text, 'MemTotal'), bytesOf(text, 'MemAvailable') ?? (canUseFree ? bytesOf(text, 'MemFree') : undefined)),
  swap: usage(bytesOf(text, 'SwapTotal'), bytesOf(text, 'SwapFree')),
});

/** The share of the last 60 s some task stalled on memory, in percent. */
export function parsePsi(text: string): number | undefined {
  const avg60 = /^some .*\bavg60=([\d.]+)/m.exec(text)?.[1];
  return avg60 === undefined ? undefined : Number(avg60);
}

/** Linux has a figure and no word of its own, so the limit makes it one. No figure, no word: never `normal`. */
export function linuxPressure(stalled: number | undefined, limit: number): Pressure | undefined {
  if (stalled === undefined) return undefined;
  return stalled >= limit ? 'high' : 'normal';
}

// A kernel with PSI off has no pressure file: an empty text leaves its figures out
const textOf = (io: MachineIo, path: string): Promise<string> => io.readText(path).catch(() => '');

export async function readLinux(io: MachineIo): Promise<SystemReading> {
  const [meminfo, psi] = await Promise.all([textOf(io, '/proc/meminfo'), textOf(io, '/proc/pressure/memory')]);
  return { ...parseMeminfo(meminfo), stalled: parsePsi(psi) };
}
