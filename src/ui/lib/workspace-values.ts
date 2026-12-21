import { createContext } from 'react';
import { NO_BUILT_INS, type RenderWorkspace } from '../../template.js';
import type { LintInputRead } from '../../types.js';

/** What a render in the editor reads beside the text (#621, #742): each workspace's variables and built-ins and the global values, as GET /api/lint-input answers them. */
export type WorkspaceRenders = Pick<LintInputRead, 'definitions' | 'variables' | 'globals' | 'builtIns'>;

/** A variable was saved or removed in Settings, over the plugins view, which stays mounted (#1262): what reads the values reads them again. */
export const VARIABLES_CHANGED = 'hive:variables-changed';

/** The "view as" preview, a chain's reach and a passage's render read it. Empty until the plugins dock provides the read, so a render with
 * none has no variable and no workspace's Settings. */
export const WorkspaceValuesContext = createContext<WorkspaceRenders>({ definitions: [], variables: {}, globals: {}, builtIns: {} });

/** The workspace a render is for, with its values, the global values and its built-ins; none for a name the read does not hold. */
export const renderFor = (values: WorkspaceRenders, name: string): RenderWorkspace => ({
  name,
  variables: Object.hasOwn(values.variables, name) ? values.variables[name] : {},
  globals: values.globals,
  definitions: values.definitions,
  builtIns: Object.hasOwn(values.builtIns, name) ? values.builtIns[name] : NO_BUILT_INS,
});
