// Why a config or a start was refused, as a code and its values (#1321), so the viewer can say it in the user's language. The message of the
// error stays the English sentence the CLI, hive.log and the settings routes show. Node-free: the settings form's modules import it.
import { type ErrorTextKey, errorTextsEn, fill, type TextValues } from './ui/error-texts.js';

export type { TextValues };

const FILE = 'hive.config.json'; // config.ts's CONFIG_FILE, written out: config.ts imports this file
const KINDS = ['config', 'start'] as const;

export interface Reason { kind: (typeof KINDS)[number]; key: ErrorTextKey; values?: TextValues }
export type ConfigProblem = Omit<Reason, 'kind'>;
/** A config problem's key without its prefix, what every validator writes. */
export type ConfigProblemName = ErrorTextKey extends infer K ? (K extends `config.problem.${infer Name}` ? Name : never) : never;

/** The English text of a problem, without the file's name. */
export const problemText = ({ key, values }: ConfigProblem): string => fill(errorTextsEn[key], values);

export class ReasonError extends Error {
  readonly reason: Reason;
  constructor(reason: Reason, message: string = problemText(reason), options?: ErrorOptions) {
    super(message, options);
    this.reason = reason;
  }
}

export const problem = (name: ConfigProblemName, values?: TextValues): ConfigProblem => {
  const key: ErrorTextKey = `config.problem.${name}`;
  return values === undefined ? { key } : { key, values };
};

/** Tells a validator's problem from what it parsed: no parsed key of the config has a `key` of its own. */
export const isProblem = (value: unknown): value is ConfigProblem => typeof value === 'object' && value !== null && 'key' in value;

export const configError = (found: ConfigProblem): ReasonError => new ReasonError({ kind: 'config', ...found }, `${FILE}: ${problemText(found)}`);

// Declared functions, not arrows: TypeScript ends the flow after a call only for a declared `never`
export function failWith(found: ConfigProblem): never {
  throw configError(found);
}

export function failConfig(name: ConfigProblemName, values?: TextValues): never {
  throw configError(problem(name, values));
}

export function failField(field: string, name: ConfigProblemName, values?: TextValues): never {
  throw configError(problem(name, { field, ...values }));
}

/** A start's own failure: its message stays as it was, the text is the window's. */
export const startError = (key: ErrorTextKey, message: string, values?: TextValues, options?: ErrorOptions): ReasonError =>
  new ReasonError(values === undefined ? { kind: 'start', key } : { kind: 'start', key, values }, message, options);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isKind = (value: unknown): value is Reason['kind'] => KINDS.some((kind) => kind === value);
const isKey = (value: unknown): value is ErrorTextKey => typeof value === 'string' && Object.hasOwn(errorTextsEn, value);
const isValues = (value: unknown): value is TextValues => isRecord(value) && Object.values(value).every((v) => typeof v === 'string' || typeof v === 'number');

/** A reason read back from a file another process wrote; undefined for anything else. */
export function reasonOf(value: unknown): Reason | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, key, values } = value;
  if (!isKind(kind) || !isKey(key)) return undefined;
  if (values === undefined) return { kind, key };
  return isValues(values) ? { kind, key, values } : undefined;
}
