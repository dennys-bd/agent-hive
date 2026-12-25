// What a variable's definition may say (#1262), in the config, in the plugin's file and in a save. Node-free: Settings' form asks it too.
import { type ConfigProblem, problem, problemText } from './reason.js';

const DEFINITION_KEYS = ['type', 'values', 'min', 'max', 'required'];
const TYPES = ['text', 'list', 'boolean', 'integer'];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isValueList = (value: unknown): boolean =>
  Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string') && new Set(value).size === value.length;

/** The first thing wrong with a variable's definition (#1262), or undefined; `field` names the variable. The config's definitions, the plugin's
 * file's and the one a save sends are checked here. */
export function definitionProblem(field: string, raw: unknown): ConfigProblem | undefined {
  const isShape = isRecord(raw) && Object.keys(raw).every((key) => DEFINITION_KEYS.includes(key)) && (raw.required === undefined || raw.required === true);
  if (!isShape) return problem('definition', { field, keys: DEFINITION_KEYS.join(', ') });
  if (typeof raw.type !== 'string' || !TYPES.includes(raw.type)) return problem('definitionType', { field });
  if (raw.type === 'list' && !isValueList(raw.values)) return problem('definitionValues', { field });
  if (raw.type !== 'list' && raw.values !== undefined) return problem('definitionValuesList', { field });
  if (raw.type !== 'integer') return raw.min === undefined && raw.max === undefined ? undefined : problem('definitionRange', { field });
  const bound = ['min', 'max'].find((key) => raw[key] !== undefined && !Number.isSafeInteger(raw[key]));
  if (bound !== undefined) return problem('definitionBound', { field, bound });
  return raw.min !== undefined && raw.max !== undefined && Number(raw.min) > Number(raw.max) ? problem('definitionOrder', { field }) : undefined;
}

/** The same in English, worded to follow a name the caller writes itself. */
export function definitionProblemText(raw: unknown): string | undefined {
  const found = definitionProblem('', raw);
  return found && problemText(found).slice('"" '.length);
}
