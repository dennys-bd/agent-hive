// Copilot's folder trust (#880, node 8 of #608): Copilot asks once per folder no trustedFolders entry of <copilot home>/config.json covers, and an
// entry covers its subfolders (spike §8). Read only: the file is the CLI's managed state and may change shape between versions, so any shape
// this module does not know reads as unknown (undefined), never as an error and never as a log line. Read through the machine whose Copilot it is (#1332)
import { posix, win32 } from 'node:path';
import type { Machine } from '../machine.js';
import { copilotHomeOf } from './copilot-home.js';

const CONFIG_FILE = 'config.json';
const CONFIG_MAX = 1 << 20;
const TOP_COMMENTS = /^(?:[ \t\r]*(?:\/\/[^\n]*)?\n)+/; // Copilot 1.0.129 writes two // lines above the JSON (#1332)

export type TrustMachine = Pick<Machine, 'fs' | 'paths' | 'info'>;

/** trustedFolders' string entries, or undefined when the file is missing, unreadable, not JSON, or holds no trustedFolders array. */
export async function trustedFolders({ fs, paths, info }: TrustMachine): Promise<readonly string[] | undefined> {
  let read: unknown;
  try {
    const text = await fs.readFile(paths.join(copilotHomeOf(info(), paths), CONFIG_FILE), { maxBytes: CONFIG_MAX, encoding: 'utf8' });
    read = JSON.parse(text.replace(TOP_COMMENTS, ''));
  } catch {
    return undefined; // missing, unreadable or not JSON: unknown by design (spec, "Unreadable state")
  }
  const entries = typeof read === 'object' && read !== null ? (read as { trustedFolders?: unknown }).trustedFolders : undefined;
  // one odd entry should not hide a correct answer: the strings still cover
  return Array.isArray(entries) ? entries.filter((entry): entry is string => typeof entry === 'string') : undefined;
}

/** Whether `entry` is `folder` or one of its ancestors, by name, no I/O: never a sibling, a child or a prefix-only name. win32 ignores case,
 * as samePath does, and takes / for \. */
export function covers(entry: string, folder: string, platform: NodeJS.Platform): boolean {
  const path = platform === 'win32' ? win32 : posix;
  const fold = (p: string): string => (platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const rel = path.relative(fold(entry), fold(folder));
  // another drive answers an absolute path; an ancestor answers a relative one that never climbs
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

// macOS's /tmp vs /private/tmp, a link to the repository: compare where both lead; a path realpath cannot read is compared as written
const resolved = (fs: Machine['fs'], path: string): Promise<string> => fs.realpath(path).catch(() => path);

/** The folders no entry covers, in input order and as passed (not resolved); undefined when the entries are unknown. */
export async function uncoveredFolders(machine: TrustMachine, folders: readonly string[]): Promise<readonly string[] | undefined> {
  const entries = await trustedFolders(machine);
  if (entries === undefined) return undefined;
  const { platform } = machine.info();
  const real = await Promise.all(entries.map((entry) => resolved(machine.fs, entry)));
  const checked = await Promise.all(folders.map(async (folder) => ({ folder, path: await resolved(machine.fs, folder) })));
  return checked.filter(({ path }) => !real.some((entry) => covers(entry, path, platform))).map(({ folder }) => folder);
}
