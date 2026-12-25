// The Hive's own variables (#1262): variables.yaml at the plugin's root, read from the plugin the server renders from. Synchronous, since the
// server builds its renders synchronously, and read once: that folder does not change while the server runs.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { Logger } from './log.js';
import { isVariableName } from './template.js';
import { definitionProblemText } from './template-declaration.js';
import { valueProblem, type Variable } from './template-variables.js';
import type { VariableDefinition, VariableValue } from './types.js';

export const HIVE_VARIABLES_FILE = 'variables.yaml';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function variableOf(name: string, raw: unknown): Variable {
  if (!isVariableName(name)) throw new Error(`"${name}" is not a variable name`);
  if (!isRecord(raw)) throw new Error(`"${name}" ${definitionProblemText(raw) ?? ''}`);
  const { default: written, ...rest } = raw;
  const problem = definitionProblemText(rest);
  if (problem !== undefined) throw new Error(`"${name}" ${problem}`);
  const { required, ...definition } = rest as unknown as VariableDefinition; // definitionProblem checked every key
  if (required === true && written !== undefined && written !== null) throw new Error(`"${name}" is required and has a default`); // the default would hide every missing value
  const fallback = written ?? null;
  const wrong = required === true && fallback === null ? undefined : valueProblem(definition, fallback);
  if (wrong !== undefined) throw new Error(`"${name}" default ${wrong}`);
  return { name, owner: 'hive', ...definition, default: fallback as VariableValue, required: required === true };
}

function textOf(pluginSource: string): string | undefined {
  try {
    return readFileSync(join(pluginSource, HIVE_VARIABLES_FILE), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(err instanceof Error ? err.name : typeof err); // the class only: an fs error's message holds the path
  }
}

/** The definitions of the plugin's file, in its order. A broken file defines nothing and is logged, so every template that reads one of the
 * Hive's variables fails its render by the name it misses; a plugin with no file has none. */
export function readHiveVariables(pluginSource: string, log: Pick<Logger, 'error'>): Variable[] {
  try {
    const text = textOf(pluginSource);
    if (text === undefined) return [];
    const raw: unknown = parse(text);
    if (!isRecord(raw)) throw new Error('must be a mapping of definitions');
    return Object.entries(raw).map(([name, definition]) => variableOf(name, definition));
  } catch (err) {
    log.error(`${HIVE_VARIABLES_FILE}: ${(err instanceof Error ? err.message : String(err)).split('\n')[0]}`);
    return [];
  }
}
