// A variable on its own (#1262): its definition, whose it is, and the value a workspace reads. Node-free like template.ts, which is at its 400
// lines: the server's render, the lint and Settings read a value and check it with the same words.
import { Liquid } from 'liquidjs';
import type { ParsedTemplate } from './template.js';
import type { VariableDefinition, VariableValue } from './types.js';

/** A variable as a render and the UI read it: the Hive's or the user's. default: null for the user's, and for one that has none. */
export interface Variable extends Omit<VariableDefinition, 'required'> { name: string; owner: 'hive' | 'user'; default: VariableValue; required: boolean }
/** What a value is checked against: the definition's type with its values or its range. */
export type ValueRule = Pick<VariableDefinition, 'type' | 'values' | 'min' | 'max'>;
/** The values a workspace reads from: its own and the config's global ones. */
export interface ValueLevels { variables: Record<string, VariableValue>; globals: Record<string, VariableValue> }
/** Where a variable's value comes from for a workspace. */
export type ValueSource = 'workspace' | 'global' | 'default';

/** Every variable a template may read: the Hive's, then the user's. The Hive's wins a name both have, which a Hive update can bring. */
export function definitionsOf(hive: readonly Variable[], user: Record<string, VariableDefinition>): Variable[] {
  const taken = new Set(hive.map((variable) => variable.name));
  const own = Object.entries(user)
    .filter(([name]) => !taken.has(name))
    .map(([name, { required, ...definition }]): Variable => ({ name, owner: 'user', ...definition, default: null, required: required === true }));
  return [...hive, ...own];
}

/** First match wins; an explicit null is a value at each step. */
export function valueSource(variable: Pick<Variable, 'name'>, levels: ValueLevels): ValueSource {
  if (Object.hasOwn(levels.variables, variable.name)) return 'workspace';
  return Object.hasOwn(levels.globals, variable.name) ? 'global' : 'default';
}

export function valueFor(variable: Pick<Variable, 'name' | 'default'>, levels: ValueLevels): VariableValue {
  const source = valueSource(variable, levels);
  if (source === 'workspace') return levels.variables[variable.name];
  return source === 'global' ? levels.globals[variable.name] : variable.default;
}

function rangeWords({ min, max }: Pick<ValueRule, 'min' | 'max'>): string {
  if (min !== undefined && max !== undefined) return ` from ${min} to ${max}`;
  if (min !== undefined) return ` of at least ${min}`;
  return max === undefined ? '' : ` of at most ${max}`;
}

/** Whether an integer variable takes the value: a safe integer inside the range. */
export const isInRange = (value: unknown, { min, max }: Pick<ValueRule, 'min' | 'max'>): boolean =>
  Number.isSafeInteger(value) && Number(value) >= (min ?? -Infinity) && Number(value) <= (max ?? Infinity);

/** Why a definition cannot take the value, or undefined. Null is a value of every type but the integer: a count that renders as nothing
 * leaves a hole in the sentence that states it. */
export function valueProblem(rule: ValueRule, value: unknown): string | undefined {
  if (rule.type === 'integer') return isInRange(value, rule) ? undefined : `must be an integer${rangeWords(rule)}`;
  if (value === null) return undefined;
  if (rule.type === 'boolean') return typeof value === 'boolean' ? undefined : 'must be true or false';
  const values = rule.values ?? [];
  if (rule.type === 'list') return typeof value === 'string' && values.includes(value) ? undefined : `must be one of ${values.join(', ')}`;
  return typeof value === 'string' ? undefined : 'must be text';
}

/** Why a value saved in the config does not hold, or undefined. The default is checked where it is written, and a required variable's null is
 * already reported as missing. */
export function savedValueProblem(variable: Variable, levels: ValueLevels): string | undefined {
  if (valueSource(variable, levels) === 'default') return undefined;
  const value = valueFor(variable, levels);
  return value === null && variable.required ? undefined : valueProblem(variable, value);
}

// Parses and analyses, never renders, with the strict settings of template.ts's engine; templates: {} keeps a partial off the disk
const analyser = new Liquid({ strictVariables: true, strictFilters: true, ownPropertyOnly: true, templates: {} });

/** Every name the body reads, with its file lines, ascending, each once (#1262). The analysis walks every branch, where a render only walks the
 * one it takes, so a use in an {% else %} counts. Empty when the body is not valid Liquid: the render and the lint report that on their own. */
export function namesRead(parsed: Pick<ParsedTemplate, 'body' | 'bodyLine'>): Map<string, number[]> {
  try {
    const { globals } = analyser.analyzeSync(analyser.parse(parsed.body), { partials: false });
    return new Map(Object.entries(globals).map(([name, uses]) => {
      const lines = uses.map((use) => parsed.bodyLine + use.location.row - 1);
      return [name, [...new Set(lines)].sort((a, b) => a - b)];
    }));
  } catch {
    return new Map();
  }
}

/** The defined variables a body reads, each with the first line that does: what a render needs a value for, and where its refusal points. */
export const usedVariables = (read: ReadonlyMap<string, number[]>, definitions: readonly Variable[]): { variable: Variable; line: number }[] =>
  definitions.flatMap((variable) => {
    const line = read.get(variable.name)?.[0];
    return line === undefined ? [] : [{ variable, line }];
  });
