// What a variable's definition may say (#1262), in the config, in the plugin's file and in a save. Node-free: Settings' form asks it too.
const DEFINITION_KEYS = ['type', 'values', 'min', 'max', 'required'];
const TYPES = ['text', 'list', 'boolean', 'integer'];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isValueList = (value: unknown): boolean =>
  Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string') && new Set(value).size === value.length;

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
