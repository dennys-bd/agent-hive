import type { MachineIo, SystemReading } from './types.js';

/** What Node gives for free on Windows (#975), the one system where freemem() is the memory available. Swap and pressure are #977's. */
export async function readWin32(io: MachineIo): Promise<SystemReading> {
  const total = io.totalmem();
  return { memory: { used: total - io.freemem(), total } };
}
