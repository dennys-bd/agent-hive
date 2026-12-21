import { BUILT_INS, isVariableName } from './template.js';
import { definitionProblem } from './template-declaration.js';
import type { VariableDefinition, VariableValue } from './types.js';

// The variable values: a workspace's (#621) or the global ones at the top level (#1173), out of config.ts, which is past 400 lines. Required, {} for none: the boot migration writes the key into a
// file from before it (plugin-variables-migrate.ts); an older file gets the top-level key from config-migrate.ts. A name is one a template may declare; the value is checked against the templates that
// read it by the lint, not here (decision 6)
const FILE = 'hive.config.json';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isValue = (value: unknown): value is VariableValue => value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isSafeInteger(value);

const nameProblem = (at: string, name: string): string => `${FILE}: "${at}.${name}" is not a variable name: a letter or _ followed by letters, digits or _, and never a built-in: ${BUILT_INS.join(', ')}`;

/** A map of variable values at `at` (`comb.workspaces[0].variables`, or `variables` at the top level, #1173). */
export function parseVariables(raw: unknown, at: string): Record<string, VariableValue> {
  if (!isRecord(raw)) throw new Error(`${FILE}: "${at}" must be an object of variable values, {} for none (#621)`);
  // fromEntries, never an assignment by key: a name like __proto__ stays an own entry
  return Object.fromEntries(Object.entries(raw).map(([name, value]): [string, VariableValue] => {
    if (!isVariableName(name)) throw new Error(nameProblem(at, name));
    if (!isValue(value)) throw new Error(`${FILE}: "${at}.${name}" must be a string, an integer, true, false or null`);
    return [name, value];
  }));
}

/** The user's variables by name (#1262). A value that does not fit its definition is a finding, never a file the Hive cannot open, and a shipped
 * name is no error here: the parser does not read the plugin, and the Hive's own definition wins. */
export function parseDefinitions(raw: unknown): Record<string, VariableDefinition> {
  const at = 'variableDefinitions';
  if (!isRecord(raw)) throw new Error(`${FILE}: "${at}" must be an object of variable definitions, {} for none (#1262)`);
  return Object.fromEntries(Object.entries(raw).map(([name, definition]): [string, VariableDefinition] => {
    if (!isVariableName(name)) throw new Error(nameProblem(at, name));
    const problem = definitionProblem(definition);
    if (problem !== undefined) throw new Error(`${FILE}: "${at}.${name}" ${problem}`);
    return [name, definition as VariableDefinition]; // definitionProblem checked every key
  }));
}
