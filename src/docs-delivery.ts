import { savedValueProblem, valueFor, type ValueLevels, type Variable } from './template-variables.js';

const NAME = 'docsDelivery';

/** Whether a workspace keeps its docs uncommitted (#1352), so the Hive leaves a decomposition's file local as it does an ignored one. A saved
 * value that does not fit the definition counts as the default, and a plugin without the variable delivers as before it. */
export function docsStayLocal(workspace: ValueLevels & { definitions: readonly Variable[] }): boolean {
  const variable = workspace.definitions.find((v) => v.name === NAME && v.owner === 'hive');
  if (variable === undefined) return false;
  const value = savedValueProblem(variable, workspace) === undefined ? valueFor(variable, workspace) : variable.default;
  return value === 'none';
}
