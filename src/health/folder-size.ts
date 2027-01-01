// What a folder takes on the disk (#982). Synchronous, for a worker thread alone: a walk of 592k entries took 24 s so, against 58 s with
// node:fs/promises, whose every call goes through the thread pool the daemon's own file work shares.
import { type BigIntStats, type Dirent, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FolderReading } from './types.js';

const BLOCK_BYTES = 512n; // stat's unit, whatever the disk's own block
const NO_CODE = 'unknown';

/** An error's code. Never its message: fs writes the path into it. */
export function codeOf(err: unknown): string {
  const code = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
  return typeof code === 'string' || typeof code === 'number' ? String(code) : NO_CODE;
}

// Workers write in the worktrees during the walk: what is gone, or shut, by the time it is read costs only itself
function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

const entriesOf = (folder: string): Dirent[] => readdirSync(folder, { withFileTypes: true });
// bigint: an NTFS file id passes 2^53, and as a number two files can round to one
const statsOf = (path: string): BigIntStats | undefined => attempt(() => lstatSync(path, { bigint: true }));

// pnpm hard-links from its store: every worktree would count the same file again
function createCounter(): (stats: BigIntStats | undefined) => bigint {
  const seen = new Set<string>();
  return (stats) => {
    if (stats === undefined) return 0n;
    if (stats.nlink > 1n && !stats.isDirectory()) {
      const id = `${stats.dev}:${stats.ino}`;
      if (seen.has(id)) return 0n;
      seen.add(id);
    }
    return stats.blocks * BLOCK_BYTES;
  };
}

// A folder that is not there has nothing in it; any other failure is the caller's
function topEntries(folder: string): Dirent[] | undefined {
  try {
    return entriesOf(folder);
  } catch (err) {
    if (codeOf(err) === 'ENOENT') return undefined;
    throw err;
  }
}

/** Bytes on the disk, as `du -s` counts them. Throws when the folder itself cannot be listed. Follows no symbolic link and no junction inside it. */
export function folderSize(folder: string): number {
  const top = topEntries(folder);
  if (top === undefined) return 0;
  const count = createCounter();
  const pending: string[] = [];
  let total = count(statsOf(folder));
  const take = (parent: string, entries: readonly Dirent[]): void => {
    for (const entry of entries) {
      const path = join(parent, entry.name);
      total += count(statsOf(path));
      if (entry.isDirectory()) pending.push(path); // false for a link to a folder, and for a junction
    }
  };
  take(folder, top);
  while (pending.length > 0) {
    const next = pending.pop() as string;
    take(next, attempt(() => entriesOf(next)) ?? []);
  }
  return Number(total);
}

/** folderSize as the thread posts it. Never throws. */
export function readFolder(folder: string): FolderReading {
  try {
    return { size: folderSize(folder) };
  } catch (err) {
    return { code: codeOf(err) };
  }
}
