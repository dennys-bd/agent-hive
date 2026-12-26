// A distro an account's login runs in (#1335): its disk in memory, its processes and execs recorded, so its POSIX paths read the same on
// every lane. gh auth token answers what the test put in the scratch hosts.yml, and fails when there is none, as gh does.
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { Wanted } from '../src/agent-machine.js';
import { type ExecOptions, type MachineChild, MachineError, type MachineFs, type ProcessOptions } from '../src/machine.js';
import { AGENT_IDS } from '../src/types.js';
import type { VersionedMachine } from '../src/wsl/distro-status.js';
import { fakeWsl, statsOf } from './fake-machine.js';

export const DISTRO_PATH = '/opt/bin:/usr/bin:/home/u/.local/bin'; // info().path without the Windows drive's folder, then ~/.local/bin
export const LOGINS = '/home/u/.config/agent-hive/wsl/logins';

export class FakeGh extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  kills = 0;
  kill(): boolean {
    this.kills += 1;
    return true;
  }
}

export interface LoginDistro {
  machine: VersionedMachine;
  files: Map<string, string>;
  modes: Map<string, unknown>; // every folder and file made, by the last mode given
  calls: string[]; // every call that would reach the distro's disk
  processes: { command: string; args: string[]; options: ProcessOptions; child: FakeGh }[];
  execs: { file: string; args: string[]; opts: ExecOptions }[];
  failing: { error?: Error }; // set: every disk call rejects with it
}

export function loginDistro(has: readonly Wanted[] = ['claude', 'gh']): LoginDistro {
  const files = new Map<string, string>();
  const modes = new Map<string, unknown>();
  const calls: string[] = [];
  const processes: LoginDistro['processes'] = [];
  const execs: LoginDistro['execs'] = [];
  const failing: LoginDistro['failing'] = {};
  const at = (call: string): void => {
    calls.push(call);
    if (failing.error !== undefined) throw failing.error;
  };
  const fs = {
    stat: async () => statsOf('folder'),
    mkdir: async (path: string, options?: { mode?: unknown }) => { at(`mkdir ${path}`); modes.set(path, options?.mode); return undefined; },
    chmod: async (path: string, mode: unknown) => { at(`chmod ${path}`); modes.set(path, mode); },
    writeFile: async (path: string, data: string, options?: { mode?: unknown }) => { at(`writeFile ${path}`); files.set(path, data); modes.set(path, options?.mode); },
    readFile: async (path: string, { maxBytes }: { maxBytes: number }) => {
      at(`readFile ${path}`);
      const text = files.get(path);
      if (text === undefined) throw new MachineError('ENOENT', { code: 'ENOENT' });
      if (text.length > maxBytes) throw new MachineError('too large', { code: MachineError.TOO_LARGE });
      return text;
    },
    rm: async (path: string) => {
      at(`rm ${path}`);
      for (const held of [files, modes]) for (const key of [...held.keys()]) if (key === path || key.startsWith(`${path}/`)) held.delete(key);
    },
  } as unknown as Partial<MachineFs>;
  const base = fakeWsl('Ubuntu', { info: { platform: 'linux', homedir: '/home/u', tmpdir: '/tmp', path: '/opt/bin:/mnt/c/npm:/usr/bin' } });
  const machine: VersionedMachine = {
    ...base, fs: { ...base.fs, ...fs },
    exec: async (file, args, opts = {}) => {
      execs.push({ file, args, opts });
      const token = files.get(`${opts.env?.GH_CONFIG_DIR}/hosts.yml`);
      if (token === undefined) throw new MachineError('gh failed', { code: 1 });
      return { stdout: `${token}\n` };
    },
    process: (command, args, options) => {
      const child = new FakeGh();
      processes.push({ command, args, options, child });
      return child as unknown as MachineChild;
    },
    readTools: async () => ({
      agents: AGENT_IDS.map((agent) => ({ agent, available: has.includes(agent) })), tools: [{ tool: 'gh', available: has.includes('gh') }], path: '/usr/bin',
    }),
  };
  return { machine, files, modes, calls, processes, execs, failing };
}
