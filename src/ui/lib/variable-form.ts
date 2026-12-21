// A variable's form in Settings (#1262): what its controls hold, as raw text with '' for none, and what its save sends. Pure.
import { isInRange, type ValueLevels, valueProblem, type ValueRule, type Variable } from '../../template-variables.js';
import type { VariableDefinition, VariableKind, VariablesRead, VariableValue } from '../../types.js';
import type { VariableBody } from '../../variable-save.js';
import type { MessageKey } from '../i18n.js';
import { numberOf } from './integer-variable.js';

export interface VariableDraft {
  name: string; type: VariableKind; values: string; min: string; max: string; isRequired: boolean;
  global: string; workspaces: Readonly<Record<string, string>>;
}

const ownOf = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);
const rawOf = (value: VariableValue | undefined): string => (value === undefined || value === null ? '' : String(value));
const savedGlobal = (read: VariablesRead, variable: Variable | undefined): VariableValue | undefined => (variable === undefined ? undefined : ownOf(read.globals, variable.name));
const savedIn = (read: VariablesRead, variable: Variable | undefined, workspace: string): VariableValue | undefined =>
  (variable === undefined ? undefined : ownOf(ownOf(read.variables, workspace) ?? {}, variable.name));

/** The form as saved; with no variable, a new one's, `name` already typed. */
export function draftOf(variable: Variable | undefined, read: VariablesRead, name = ''): VariableDraft {
  return {
    name: variable?.name ?? name, type: variable?.type ?? 'text', values: (variable?.values ?? []).join('\n'),
    min: rawOf(variable?.min), max: rawOf(variable?.max), isRequired: variable?.required ?? false,
    global: rawOf(savedGlobal(read, variable)), workspaces: Object.fromEntries(Object.keys(read.variables).map((w) => [w, rawOf(savedIn(read, variable, w))])),
  };
}

const isCrossed = ({ min, max }: VariableDraft): boolean => (numberOf(min) ?? -Infinity) > (numberOf(max) ?? Infinity);

/** What is wrong with a limit; a minimum above the maximum shows on the maximum. */
export function limitProblem(draft: VariableDraft, key: 'min' | 'max'): MessageKey | undefined {
  if (draft[key] !== '' && numberOf(draft[key]) === undefined) return 'variables.wrong.integer';
  return key === 'max' && isCrossed(draft) ? 'variables.form.belowMin' : undefined;
}

/** What a value is checked against while the form is typed: crossed limits hold nothing, so every value is not red for the limits' mistake. */
export function ruleOf(draft: VariableDraft): ValueRule {
  const { type } = draft;
  if (type === 'list') return { type, values: [...new Set(draft.values.split('\n').map((value) => value.trim()).filter((value) => value !== ''))] };
  if (type !== 'integer' || isCrossed(draft)) return { type };
  const [min, max] = [numberOf(draft.min), numberOf(draft.max)];
  return { type, ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
}

// A raw the type cannot read stays text, which the definition then refuses, instead of becoming a value nobody typed
function typedValue(type: VariableKind, raw: string): VariableValue | undefined {
  if (raw === '') return undefined;
  if (type === 'integer') return numberOf(raw) ?? raw;
  if (type === 'boolean' && (raw === 'true' || raw === 'false')) return raw === 'true';
  return raw;
}

// An untouched value the definition takes, or an explicit null, which an empty field shows, goes back as it was saved
function valueRead(draft: VariableDraft, raw: string, saved: VariableValue | undefined): VariableValue | undefined {
  const isKept = saved !== undefined && raw === rawOf(saved) && (saved === null || valueProblem(ruleOf(draft), saved) === undefined);
  return isKept ? saved : typedValue(draft.type, raw);
}

/** The variable the form would save, for the findings its values show while they are typed. */
export const variableOf = (draft: VariableDraft, variable: Variable | undefined): Variable =>
  ({ name: draft.name, owner: variable?.owner ?? 'user', ...ruleOf(draft), default: variable?.default ?? null, required: draft.isRequired });

/** What a workspace would read. */
export function levelsOf(draft: VariableDraft, variable: Variable | undefined, read: VariablesRead, workspace: string): ValueLevels {
  const level = (value: VariableValue | undefined): Record<string, VariableValue> => (value === undefined ? {} : { [draft.name]: value });
  return {
    variables: level(valueRead(draft, ownOf(draft.workspaces, workspace) ?? '', savedIn(read, variable, workspace))),
    globals: level(valueRead(draft, draft.global, savedGlobal(read, variable))),
  };
}

/** Whether the save waits: a limit or a number typed wrong. One saved that way does not hold it. */
export function isHeld(draft: VariableDraft, saved: VariableDraft): boolean {
  if (draft.type !== 'integer') return false;
  const rule = ruleOf(draft);
  const isWrong = (raw: string, before: string): boolean => raw !== before && raw !== '' && !isInRange(numberOf(raw), rule);
  return limitProblem(draft, 'min') !== undefined || limitProblem(draft, 'max') !== undefined || isWrong(draft.global, saved.global)
    || Object.entries(draft.workspaces).some(([w, raw]) => isWrong(raw, ownOf(saved.workspaces, w) ?? ''));
}

/** The whole variable as PUT /api/variables/:name takes it: an empty value is left out, which removes it. */
export function bodyOf(draft: VariableDraft, variable: Variable | undefined, read: VariablesRead): VariableBody {
  const definition: VariableDefinition = { ...ruleOf(draft), ...(draft.isRequired ? { required: true } : {}) };
  const global = valueRead(draft, draft.global, savedGlobal(read, variable));
  const workspaces = Object.entries(draft.workspaces).flatMap(([w, raw]): [string, VariableValue][] => {
    const value = valueRead(draft, raw, savedIn(read, variable, w));
    return value === undefined ? [] : [[w, value]];
  });
  return {
    ...(variable === undefined ? { create: true } : {}), ...(variable?.owner === 'hive' ? {} : { definition }),
    ...(global === undefined ? {} : { global }), workspaces: Object.fromEntries(workspaces),
  };
}
