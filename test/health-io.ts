import type { MachineIo } from '../src/health/types.js';

const missing = (what: string): Promise<never> => Promise.reject(new Error(`ENOENT: ${what}`));
const noLibrary = (): never => { throw new Error('no native library'); };
const CORE = { times: { user: 10, nice: 1, sys: 4, idle: 80, irq: 5 } }; // 20 busy of 100

/** A machine with nothing to run, no file (#975) and no native library (#977): a test gives the ones its reader reads. */
export const fakeIo = (over: Partial<MachineIo> = {}): MachineIo => ({
  exec: (file) => missing(file), readText: (path) => missing(path),
  cpus: () => [CORE, CORE, CORE, CORE], totalmem: () => 1000, freemem: () => 400, rss: () => 50, diskFree: async () => 700,
  highMemory: noLibrary, pageFiles: noLibrary,
  ...over,
});
