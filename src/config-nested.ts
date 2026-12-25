import { isAbsolute } from 'node:path';
import type { Workspace } from './types.js';
import { type ConfigProblem, failField, failWith, problem } from './reason.js';

// A workspace's nested repos (#653), by shape only: git's checks (a top level, ignored, not a submodule) need the disk and run at save time,
// in nested-check.ts. Out of config.ts, which is past 400 lines.

const HIVE = '.hive'; // HIVE_DIR (hooks-settings.ts), spelled here so the config parser imports no protocol module
// #642: a Windows path climbs with \.. too; the value is a relative path the user types, so a \ only ever refuses more
const SEPARATORS = /[\\/]/;

/** Why `path` cannot name a nested repo by its shape (#653), undefined when it can: relative, normalized, never .hive or under it. */
export function nestedPathProblem(path: unknown, field: string): ConfigProblem | undefined {
  if (typeof path !== 'string' || path === '' || isAbsolute(path) || path.split(SEPARATORS).some((s) => s === '' || s === '.' || s === '..')) return problem('nestedPath', { field });
  return path.split(SEPARATORS)[0] === HIVE ? problem('nestedInHive', { field }) : undefined; // #642: .hive\x is inside it too
}

function parseList(raw: unknown, field: string): string[] {
  if (!Array.isArray(raw)) return failField(field, 'nestedPaths');
  return raw.map((path: unknown, i) => {
    const found = nestedPathProblem(path, `${field}[${i}]`);
    if (found) failWith(found);
    if (raw.indexOf(path) !== i) failField(`${field}[${i}]`, 'nestedRepeats', { path: String(path) });
    return path as string;
  });
}

/** A workspace's nested repos and the paths the user said are not ones (#653): both required, [] for none, no migration, never in both lists. */
export function parseNestedRepos(raw: Record<string, unknown>, field: string): Pick<Workspace, 'nestedRepos' | 'notNestedRepos'> {
  const nestedRepos = parseList(raw.nestedRepos, `${field}.nestedRepos`);
  const notNestedRepos = parseList(raw.notNestedRepos, `${field}.notNestedRepos`);
  const both = notNestedRepos.findIndex((path) => nestedRepos.includes(path));
  if (both !== -1) failField(`${field}.notNestedRepos[${both}]`, 'nestedInBoth', { path: notNestedRepos[both] });
  return { nestedRepos, notNestedRepos };
}
