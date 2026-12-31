import { createContext, useContext } from 'react';
import { onSource } from '../../tasks.js';

/** Each workspace's command names (#300), by its name: State.commands alone, since the monitor does not see the State (#973). The dashboard
 * provides it. */
export const WorkspaceCommandsContext = createContext<Readonly<Record<string, string[]>>>({});

/** The names of the workspace's commands, as the config last set them; [] when it has none. */
export const useWorkspaceCommands = (workspace: string): readonly string[] => onSource(useContext(WorkspaceCommandsContext), workspace) ?? [];
