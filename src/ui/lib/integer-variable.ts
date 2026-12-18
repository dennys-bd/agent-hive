// An integer variable in the forms (#1221): its field's raw text as a number, and its range in words. Pure, with relative imports: the root tsc
// compiles it with chain-draft.ts.
import type { ValueRule } from '../../template-declaration.js';
import { t } from '../i18n.js';

export type Range = Pick<ValueRule, 'min' | 'max'>;
const INTEGER = /^-?\d+$/;

/** The raw text as a safe integer, or undefined: never NaN, never a fraction. */
export const numberOf = (raw: string): number | undefined =>
  INTEGER.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : undefined;

/** What an integer declaration accepts, in words. */
export function acceptedWords({ min, max }: Range): string {
  if (min !== undefined && max !== undefined) return t('plugins.variables.integer.between', { min, max });
  if (min !== undefined) return t('plugins.variables.integer.min', { min });
  return max === undefined ? t('plugins.variables.integer.any') : t('plugins.variables.integer.max', { max });
}
