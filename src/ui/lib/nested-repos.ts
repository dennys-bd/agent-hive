import { createContext, useContext } from 'react';
import type { Config } from '../../types.js';

/** Each workspace's nested repos by name, from the config (#1087): the benchmark seed's read row lists them when the seed takes them. */
export const NestedReposContext = createContext<Readonly<Record<string, readonly string[]>>>({});

const NONE: readonly string[] = [];

export const nestedReposOf = (config: Config | undefined): Record<string, readonly string[]> =>
  Object.fromEntries((config?.comb.workspaces ?? []).map((workspace) => [workspace.name, workspace.nestedRepos]));

// hasOwn: a workspace may be called "constructor", which a plain lookup would read off Object.prototype
export function useNestedRepos(name: string): readonly string[] {
  const all = useContext(NestedReposContext);
  return Object.hasOwn(all, name) ? all[name] : NONE;
}
