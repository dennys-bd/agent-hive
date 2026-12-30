import type { MachineIo, Pressure, SystemReading, Usage } from './types.js';

const MB = 1024 * 1024; // the M sysctl prints
const CHILD = { env: { LC_ALL: 'C' }, timeout: 5000 }; // under the user's locale sysctl prints 2489,44M
// The kernel's warn (2) counts as high beside its critical (4): the alert has to come before the machine is stuck
const PRESSURE: Readonly<Record<string, Pressure | undefined>> = { 1: 'normal', 2: 'high', 4: 'high' };

/** The pressure level and the swap out of sysctl's named lines. The level is a private name, so an unknown value has no word. */
export function parseSysctl(text: string): { pressure?: Pressure; swap?: Usage } {
  const level = /^kern\.memorystatus_vm_pressure_level:[ \t]*(\d+)[ \t]*$/m.exec(text)?.[1];
  const swap = /^vm\.swapusage:[ \t]*total = ([\d.]+)M\s+used = ([\d.]+)M/m.exec(text);
  return {
    pressure: level === undefined ? undefined : PRESSURE[level],
    swap: swap === null ? undefined : { used: Number(swap[2]) * MB, total: Number(swap[1]) * MB },
  };
}

// The count's closing dot is required: a text cut short by a timeout must not give a shorter number
function pagesOf(text: string, row: string): number | undefined {
  const count = new RegExp(`^${row}:[ \\t]+(\\d+)\\.`, 'm').exec(text)?.[1];
  return count === undefined ? undefined : Number(count);
}

/** The bytes in use out of vm_stat, as Activity Monitor counts them; os.freemem() counts the file cache as used. */
export function parseVmStat(text: string): number | undefined {
  const pageSize = /page size of (\d+) bytes/.exec(text)?.[1];
  const anonymous = pagesOf(text, 'Anonymous pages');
  const purgeable = pagesOf(text, 'Pages purgeable');
  const wired = pagesOf(text, 'Pages wired down');
  const compressor = pagesOf(text, 'Pages occupied by compressor');
  if (pageSize === undefined || anonymous === undefined || purgeable === undefined || wired === undefined || compressor === undefined) return undefined;
  return (anonymous - purgeable + wired + compressor) * Number(pageSize);
}

// With a name it does not know sysctl exits 1 and still prints the others, so a failed run's output is read too. A child that never ran has none
async function outputOf(io: MachineIo, file: string, args: string[]): Promise<string> {
  try {
    return (await io.exec(file, args, CHILD)).stdout;
  } catch (err) {
    const { stdout } = err as { stdout?: unknown };
    return typeof stdout === 'string' ? stdout : '';
  }
}

export async function readDarwin(io: MachineIo): Promise<SystemReading> {
  const [sysctl, vmStat] = await Promise.all([
    outputOf(io, '/usr/sbin/sysctl', ['kern.memorystatus_vm_pressure_level', 'vm.swapusage']),
    outputOf(io, '/usr/bin/vm_stat', []),
  ]);
  const used = parseVmStat(vmStat);
  return { ...parseSysctl(sysctl), memory: used === undefined ? undefined : { used, total: io.totalmem() } };
}
