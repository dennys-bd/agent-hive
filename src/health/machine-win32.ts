import { attempt } from './attempt.js';
import type { MachineIo, Pressure, SystemReading, Usage } from './types.js';

/** Windows' own limit (#977). Its low-memory flag is not read: it comes late and flips within seconds. */
export const windowsPressure = (highMemory: boolean): Pressure => (highMemory ? 'normal' : 'high');

// Windows is the one system where freemem() is the memory available
function memoryOf(io: MachineIo): Usage {
  const total = io.totalmem();
  return { used: total - io.freemem(), total };
}

const sumOf = (files: readonly Usage[]): Usage =>
  files.reduce((sum, file) => ({ used: sum.used + file.used, total: sum.total + file.total }), { used: 0, total: 0 });

/** Memory from Node (#975), swap and pressure from the native library (#977). Each fails alone: with no library only memory is left. */
export async function readWin32(io: MachineIo): Promise<SystemReading> {
  const [memory, swap, pressure] = await Promise.all([
    attempt(() => memoryOf(io)), attempt(() => sumOf(io.pageFiles())), attempt(() => windowsPressure(io.highMemory())),
  ]);
  return { memory, swap, pressure };
}
