// The definitions the template tests render with (#1262): one made up for a test, and the shipped plugin's own
import { readHiveVariables } from '../src/hive-variables.js';
import { pluginSource } from '../src/hooks-settings.js';
import type { Variable } from '../src/template-variables.js';

/** A text variable of the Hive's with no default, but for the fields given. */
export const defined = (name: string, fields: Partial<Omit<Variable, 'name'>> = {}): Variable => ({ name, owner: 'hive', type: 'text', default: null, required: false, ...fields });

export const HIVE_VARIABLES: readonly Variable[] = readHiveVariables(pluginSource(), { error: (line) => { throw new Error(line); } });
