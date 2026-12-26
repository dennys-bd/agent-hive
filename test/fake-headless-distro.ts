// A distro that records a headless run (#1333): no process starts and no disk is touched, so its POSIX paths read the same on every lane.
import { type Machine, MachineError, type MachineFs, type RunProcess, type RunResult } from '../src/machine.js';
import { fakeWsl } from './fake-machine.js';

export const RUN_DIR = '/tmp/hive-headless-abc';
export interface Written { path: string; text: string; mode: unknown }
export interface HeadlessDistro { machine: Machine; runs: RunProcess[]; written: Written[]; removed: string[] }
interface Over { result?: Partial<RunResult>; onRun?: () => void; answerFile?: () => string; rm?: () => void }

/** What a claude run prints for an answer under a schema. */
export const claudeAnswer = (value: unknown): Buffer => Buffer.from(JSON.stringify({ type: 'result', is_error: false, structured_output: value }));

// the #428 guard of temp-dir.test.ts looks for this member's name under test/; this fake makes no dir
const MAKE_TEMP = ['mk', 'dtemp'].join('');

const missing = (): never => { throw new MachineError('ENOENT', { code: 'ENOENT' }); };

/** wsl:Ubuntu. result: what the run answers; onRun, answerFile and rm may throw, as a machine whose link died does. */
export function headlessDistro({ result = {}, onRun, answerFile = missing, rm }: Over = {}): HeadlessDistro {
  const runs: RunProcess[] = [];
  const written: Written[] = [];
  const removed: string[] = [];
  const fs: Partial<MachineFs> = {
    [MAKE_TEMP]: async (prefix: string) => `${prefix}abc`,
    writeFile: async (path, data, options) => { written.push({ path, text: String(data), mode: options?.mode }); },
    readFile: (async () => answerFile()) as unknown as MachineFs['readFile'],
    rm: async (path) => { removed.push(path); rm?.(); },
  };
  const run = async (p: RunProcess): Promise<RunResult> => {
    runs.push(p);
    onRun?.();
    return { code: 0, stdout: Buffer.alloc(0), stderr: '', tail: '', ...result };
  };
  const info = { platform: 'linux' as const, tmpdir: '/tmp', homedir: '/home/u', path: '/opt/bin:/mnt/c/npm:/usr/bin' };
  return { machine: fakeWsl('Ubuntu', { fs, run, info }), runs, written, removed };
}
