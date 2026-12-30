import { createContext, useContext } from 'react';

// A workspace's colour (redesign 08, #78): the one exception to "colour only for status" (docs/agent/design-system.md). The config holds it;
// this file has what the squares read.

/** The Comb's workspace colours by name (#78): the dashboard provides state.workspaceColors, Settings its draft rows. */
export const WorkspaceColorsContext = createContext<Readonly<Record<string, string>>>({});

// hasOwn: a workspace may be called "constructor", which a plain lookup would read off Object.prototype
export function useWorkspaceColor(name: string | undefined): string | undefined {
  const colors = useContext(WorkspaceColorsContext);
  return name !== undefined && Object.hasOwn(colors, name) ? colors[name] : undefined;
}
