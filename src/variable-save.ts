// A whole variable saved or removed (#1262): why a save is refused, naming the field Settings marks, and the config it writes. Pure: the route
// (server-variables.ts) queues it and writes the file.
import { BUILT_INS, isVariableName } from './template.js';
import { definitionProblemText } from './template-declaration.js';
import { definitionsOf, type Variable, valueProblem } from './template-variables.js';
import type { Config, VariableDefinition, VariableValue } from './types.js';

/** The form whole: a value left out is removed. `definition` is the user's own variable's; without one, the saved definition stays. */
export interface VariableBody { create?: boolean; definition?: VariableDefinition; global?: VariableValue; workspaces: Record<string, VariableValue> }
/** `field`: name, definition, global or workspaces.<workspace>. */
export interface VariableRefusal { error: string; code: 'name' | 'builtIn' | 'taken' | 'unknown' | 'shipped' | 'workspace' | 'definition' | 'noValue' | 'value'; field: string }
type Values = Pick<VariableBody, 'global' | 'workspaces'>;

const refusal = (code: VariableRefusal['code'], field: string, error: string): VariableRefusal => ({ code, field, error });
const ownOf = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

function nameRefusal(known: readonly Variable[], name: string, isNew: boolean): VariableRefusal | undefined {
  if ((BUILT_INS as readonly string[]).includes(name)) return refusal('builtIn', 'name', `${name} is a built-in variable`);
  if (!isVariableName(name)) return refusal('name', 'name', 'a name is a letter or _ followed by letters, digits or _');
  const isKnown = known.some((variable) => variable.name === name);
  if (isNew && isKnown) return refusal('taken', 'name', `${name} already exists`);
  return isNew || isKnown ? undefined : refusal('unknown', 'name', `no variable ${name}`);
}

/** The variable's values as saved today: what a body must carry to leave them as they are. */
export const savedValues = (config: Config, name: string): Values => ({
  global: ownOf(config.variables, name),
  workspaces: Object.fromEntries(config.comb.workspaces.flatMap((w) => (Object.hasOwn(w.variables, name) ? [[w.name, w.variables[name]]] : []))),
});

// A wrong value that was already saved does not block a save: it is a finding the user may leave for later
function valuesRefusal(config: Config, name: string, rule: VariableDefinition, body: VariableBody): VariableRefusal | undefined {
  const saved = savedValues(config, name);
  const stranger = Object.keys(body.workspaces).find((workspace) => !config.comb.workspaces.some((w) => w.name === workspace));
  if (stranger !== undefined) return refusal('workspace', `workspaces.${stranger}`, `no workspace ${stranger}`);
  const sent: [field: string, value: VariableValue | undefined, before: VariableValue | undefined][] = [
    ['global', body.global, saved.global],
    ...Object.entries(body.workspaces).map(([w, value]): [string, VariableValue, VariableValue | undefined] => [`workspaces.${w}`, value, ownOf(saved.workspaces, w)]),
  ];
  for (const [field, value, before] of sent) {
    const problem = value === undefined || value === before ? undefined : valueProblem(rule, value);
    if (problem !== undefined) return refusal('value', field, `${field} ${problem}`);
  }
  return undefined;
}

/** Why the save is refused, or undefined. */
export function saveRefusal(config: Config, hive: readonly Variable[], name: string, body: VariableBody): VariableRefusal | undefined {
  const named = nameRefusal(definitionsOf(hive, config.variableDefinitions), name, body.create === true);
  if (named !== undefined) return named;
  const shipped = hive.find((variable) => variable.name === name);
  if (shipped !== undefined) {
    if (body.definition !== undefined) return refusal('shipped', 'definition', `${name} is the Hive's: only its values can be set`);
    const { type, values, min, max } = shipped;
    return valuesRefusal(config, name, { type, values, min, max }, body);
  }
  const definition = body.definition ?? ownOf(config.variableDefinitions, name);
  const problem = definitionProblemText(definition);
  if (definition === undefined || problem !== undefined) return refusal('definition', 'definition', problem ?? '');
  if (definition.type === 'integer' && definition.required !== true && body.global === undefined) {
    return refusal('noValue', 'global', 'an integer needs a global value or required: true');
  }
  return valuesRefusal(config, name, definition, body);
}

export function removalRefusal(config: Config, hive: readonly Variable[], name: string): VariableRefusal | undefined {
  if (hive.some((variable) => variable.name === name)) return refusal('shipped', 'name', `${name} is the Hive's and cannot be removed`);
  return Object.hasOwn(config.variableDefinitions, name) ? undefined : refusal('unknown', 'name', `no variable ${name}`);
}

// A new map with `name` set, or without it. fromEntries, never an assignment by key: a name like __proto__ stays an own entry; a name already
// there keeps its place, so the file's diff is the value alone
function withEntry<T>(map: Record<string, T>, name: string, value: T | undefined): Record<string, T> {
  if (value === undefined) return Object.fromEntries(Object.entries(map).filter(([key]) => key !== name));
  return Object.fromEntries(Object.hasOwn(map, name) ? Object.entries(map).map(([key, old]) => [key, key === name ? value : old]) : [...Object.entries(map), [name, value]]);
}

const withValues = (config: Config, name: string, values: Values): Config => ({
  ...config,
  variables: withEntry(config.variables, name, values.global),
  comb: { ...config.comb, workspaces: config.comb.workspaces.map((w) => ({ ...w, variables: withEntry(w.variables, name, ownOf(values.workspaces, w.name)) })) },
});

/** The config with the variable as the body gives it, definition and values in one. */
export function withVariable(config: Config, name: string, body: VariableBody): Config {
  const next = withValues(config, name, body);
  return body.definition === undefined ? next : { ...next, variableDefinitions: withEntry(config.variableDefinitions, name, body.definition) };
}

/** The config without the variable: its definition and its value in every workspace. */
export const withoutVariable = (config: Config, name: string): Config => ({
  ...withValues(config, name, { workspaces: {} }), variableDefinitions: withEntry(config.variableDefinitions, name, undefined),
});
