// What a variable's declaration may say and which values it takes (#310; the integer kind #1221), out of template.ts, which is at its 400 lines.
// Node-free like it: the server's render and the UI's form check a value with the same words.
import { valueProblem as problemOf } from './template-variables.js';
import type { TemplateVariable } from './template.js';

const DECLARATION_KEYS = ['type', 'min', 'max', 'values', 'default', 'required', 'workspaces'];
/** What a value is checked against: the declaration's kind with its values or its range. */
export type ValueRule = Pick<TemplateVariable, 'kind' | 'values' | 'min' | 'max'>;

/** Temporary (#1262): a header's declaration says `kind` where a definition says `type`. Task 17 removes it with the declarations. */
export const valueProblem = ({ kind, ...rule }: ValueRule, value: unknown): string | undefined => problemOf({ type: kind, ...rule }, value);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isValueList = (value: unknown): boolean =>
  Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string') && new Set(value).size === value.length;

function integerProblem(raw: Record<string, unknown>): string | undefined {
  if (raw.values !== undefined) return 'an integer has no values';
  const bad = ['min', 'max'].find((key) => raw[key] !== undefined && !Number.isSafeInteger(raw[key]));
  if (bad !== undefined) return `${bad} must be an integer`;
  if (raw.min !== undefined && raw.max !== undefined && Number(raw.min) > Number(raw.max)) return 'min must not be above max';
  return (raw.default ?? null) === null && raw.required !== true ? 'an integer needs a default or required: true' : undefined;
}

/** The first reason a declaration's keys are refused, its values aside, or undefined. */
export function declarationProblem(raw: Record<string, unknown>): string | undefined {
  const unknownKey = Object.keys(raw).find((key) => !DECLARATION_KEYS.includes(key));
  if (unknownKey !== undefined) return `unknown key "${unknownKey}" (known: ${DECLARATION_KEYS.join(', ')})`;
  if (raw.type !== undefined && raw.type !== 'boolean' && raw.type !== 'integer') return 'type may only be boolean or integer';
  if (raw.type !== 'integer' && (raw.min !== undefined || raw.max !== undefined)) return 'min and max are for an integer';
  if (raw.type === 'boolean' && raw.values !== undefined) return 'a boolean has no values';
  if (raw.values !== undefined && raw.type !== 'integer' && !isValueList(raw.values)) return 'values must be a non-empty list of distinct strings';
  if (raw.required !== undefined && typeof raw.required !== 'boolean') return 'required must be true or false';
  // required means each workspace sets it: a default would make it never missing
  if (raw.required === true && Object.hasOwn(raw, 'default')) return 'a required variable has no default';
  if (raw.workspaces !== undefined && !isRecord(raw.workspaces)) return 'workspaces must map a workspace to its value';
  return raw.type === 'integer' ? integerProblem(raw) : undefined;
}

const DEFINITION_KEYS = ['type', 'values', 'min', 'max', 'required'];
const TYPES = ['text', 'list', 'boolean', 'integer'];

/** The first thing wrong with a variable's definition (#1262), worded to follow its name, or undefined: the config's, the plugin's file's and
 * the one a save sends are checked here. */
export function definitionProblem(raw: unknown): string | undefined {
  const isShape = isRecord(raw) && Object.keys(raw).every((key) => DEFINITION_KEYS.includes(key)) && (raw.required === undefined || raw.required === true);
  if (!isShape) return `must be a definition: ${DEFINITION_KEYS.join(', ')}`;
  if (typeof raw.type !== 'string' || !TYPES.includes(raw.type)) return 'type must be text, list, boolean or integer';
  if (raw.type === 'list' && !isValueList(raw.values)) return 'values must be a non-empty list of distinct strings';
  if (raw.type !== 'list' && raw.values !== undefined) return 'values are for a list';
  if (raw.type !== 'integer') return raw.min === undefined && raw.max === undefined ? undefined : 'min and max are for an integer';
  const bad = ['min', 'max'].find((key) => raw[key] !== undefined && !Number.isSafeInteger(raw[key]));
  if (bad !== undefined) return `${bad} must be an integer`;
  return raw.min !== undefined && raw.max !== undefined && Number(raw.min) > Number(raw.max) ? 'min must not be above max' : undefined;
}
