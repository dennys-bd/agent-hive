// A distro's disk in memory (#1348): POSIX paths on every OS, so the Windows lane runs what the others do. Every file is executable.
import { MachineError, type MachineFs } from '../src/machine.js';
import type { ServerId } from '../src/types.js';
import { statsOf } from './fake-machine.js';

export type MemoryFs = Pick<MachineFs, 'access' | 'stat' | 'readFile' | 'writeFile' | 'mkdir' | 'chmod' | 'rename' | 'rm'>;

export function memoryDisk(files: Record<string, string> = {}): { files: Map<string, string>; fs: MemoryFs } {
  const held = new Map(Object.entries(files));
  const read = (path: string): string => {
    const text = held.get(path);
    if (text === undefined) throw new MachineError(`ENOENT: ${path}`, { code: 'ENOENT' });
    return text;
  };
  const fs: MemoryFs = {
    access: async (path) => { read(path); },
    stat: async (path) => {
      read(path);
      return statsOf('file');
    },
    readFile: (async (path: string) => read(path)) as unknown as MachineFs['readFile'],
    writeFile: async (path, data) => { held.set(path, typeof data === 'string' ? data : Buffer.from(data).toString('utf8')); },
    mkdir: async () => undefined,
    chmod: async () => undefined,
    rename: async (from, to) => {
      held.set(to, read(from));
      held.delete(from);
    },
    rm: async (path) => { held.delete(path); },
  };
  return { files: held, fs };
}

/** A server's install record under `root`, as an entry of memoryDisk's files: all a launch reads of an installed server. */
export const installRecord = (root: string, id: ServerId): [string, string] =>
  [`${root}/editor/servers/${id}/installed.json`, JSON.stringify({ version: '1.0.0', installedAt: '2026-12-25T00:00:00.000Z' })];
