// What a variable's declaration may say and which values it takes (#310; the integer kind #1221), out of template.ts, which is at its 400 lines.
// Node-free like it: the server's render and the UI's form check a value with the same words.
import type { TemplateVariable } from './template.js';

const DECLARATION_KEYS = ['type', 'min', 'max', 'values', 'default', 'required', 'workspaces'];
/** What a value is checked against: the declaration's kind with its values or its range. */
export type ValueRule = Pick<TemplateVariable, 'kind' | 'values' | 'min' | 'max'>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isValueList = (value: unknown): boolean =>
  Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string') && new Set(value).size === value.length;

function rangeWords({ min, max }: Pick<ValueRule, 'min' | 'max'>): string {
  if (min !== undefined && max !== undefined) return ` from ${min} to ${max}`;
  if (min !== undefined) return ` of at least ${min}`;
  return max === undefined ? '' : ` of at most ${max}`;
}

/** Whether an integer variable takes the value: a safe integer inside the range. */
export const isInRange = (value: unknown, { min, max }: Pick<ValueRule, 'min' | 'max'>): boolean =>
  Number.isSafeInteger(value) && Number(value) >= (min ?? -Infinity) && Number(value) <= (max ?? Infinity);

/** Why a declaration cannot take the value, or undefined. Null is a value of every kind but the integer: a count that renders as nothing
 * leaves a hole in the sentence that states it. */
export function valueProblem(rule: ValueRule, value: unknown): string | undefined {
  if (rule.kind === 'integer') return isInRange(value, rule) ? undefined : `must be an integer${rangeWords(rule)}`;
  if (value === null) return undefined;
  if (rule.kind === 'boolean') return typeof value === 'boolean' ? undefined : 'must be true or false';
  const values = rule.values ?? [];
  if (rule.kind === 'list') return typeof value === 'string' && values.includes(value) ? undefined : `must be one of ${values.join(', ')}`;
  return typeof value === 'string' ? undefined : 'must be text';
}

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
