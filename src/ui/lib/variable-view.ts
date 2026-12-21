// A variable in words (#1262), for its row in Settings and its card in the plugins view: the value a workspace reads, where it comes from and
// what is wrong with it. Pure.
import type { BUILT_INS } from '../../template.js';
import { valueFor, type ValueLevels, valueProblem, type ValueRule, valueSource, type ValueSource, type Variable } from '../../template-variables.js';
import type { BuiltIns, VariableUse, VariableValue } from '../../types.js';
import { type MessageKey, t } from '../i18n.js';

export interface ValueLine { text: string; tone: 'set' | 'none' | 'bad'; note?: string }
export type BuiltInName = (typeof BUILT_INS)[number];

const MISSING = '—';
const SOURCE: Record<ValueSource, MessageKey> = { workspace: 'variables.source.workspace', global: 'variables.source.global', default: 'variables.source.hive' };

export const sourceWords = (source: ValueSource): string => t(SOURCE[source]);

export const yesNo = (value: boolean): string => t(value ? 'variables.yes' : 'variables.no');
export const valueWords = (value: VariableValue): string => {
  if (value === null) return t('variables.none');
  return typeof value === 'boolean' ? yesNo(value) : String(value);
};

function rangeWords(value: VariableValue, { min, max }: ValueRule): string {
  if (!Number.isSafeInteger(value)) return t('variables.wrong.integer');
  if (min !== undefined && max !== undefined) return t('variables.wrong.between', { min, max });
  return min === undefined ? t('variables.wrong.above', { max: max ?? '' }) : t('variables.wrong.below', { min });
}

/** What is wrong with the value, in the interface's words; undefined when the definition takes it. */
export function problemWords(rule: ValueRule, value: VariableValue): string | undefined {
  if (valueProblem(rule, value) === undefined) return undefined;
  if (rule.type === 'integer') return rangeWords(value, rule);
  if (rule.type === 'text') return t('variables.wrong.text');
  return t('variables.wrong.values', { values: (rule.type === 'boolean' ? [yesNo(true), yesNo(false)] : rule.values ?? []).join(', ') });
}

/** The value a workspace reads, with its source, or with the finding in the source's place. */
export function valueLine(variable: Variable, levels: ValueLevels): ValueLine {
  const value = valueFor(variable, levels);
  const source = valueSource(variable, levels);
  if (value === null && variable.required) return { text: MISSING, tone: 'bad', note: t('variables.missing') };
  const wrong = source === 'default' ? undefined : problemWords(variable, value);
  if (wrong !== undefined) return { text: valueWords(value), tone: 'bad', note: wrong };
  if (value === null && source === 'default') return { text: t('variables.none'), tone: 'none' };
  return { text: valueWords(value), tone: value === null ? 'none' : 'set', note: sourceWords(source) };
}

const userOf = ({ item, version }: VariableUse): string => {
  if (item === undefined) return t('variables.passage');
  return version === undefined ? item : `${item} · ${version}`;
};
/** Who reads it, each once: a template's versions are one name. */
export const useNames = (uses: readonly VariableUse[]): string[] => [...new Set(uses.map(({ item }) => item ?? t('variables.passage')))];
export const useWords = (use: VariableUse): string => t(use.lines.length === 1 ? 'variables.use' : 'variables.use.lines', { name: userOf(use), lines: use.lines.join(', ') });

export const BUILT_IN_WHAT: Record<BuiltInName, MessageKey> = {
  workspace: 'variables.builtIns.workspace.what', fork: 'variables.builtIns.fork.what',
  baseBranch: 'variables.builtIns.baseBranch.what', nestedRepos: 'variables.builtIns.nestedRepos.what', gitlabHosts: 'variables.builtIns.gitlabHosts.what',
};

/** A built-in's value for the workspace. Absence is valid here (not a fork, no nested repo), so it reads as words and never as a finding. */
export function builtInShown(name: BuiltInName, workspace: string, builtIns: BuiltIns): { text: string; isAbsent: boolean } {
  const absent = (key: MessageKey) => ({ text: t(key), isAbsent: true });
  switch (name) {
    case 'workspace': return { text: workspace, isAbsent: false };
    case 'fork': return builtIns.fork === null ? absent('variables.builtIns.fork.none')
      : { text: t(`variables.builtIns.fork.${builtIns.fork.pr}`, { remote: builtIns.fork.remote }), isAbsent: false };
    case 'baseBranch': return builtIns.baseBranch === null ? absent('variables.builtIns.baseBranch.none') : { text: builtIns.baseBranch, isAbsent: false };
    case 'nestedRepos': return builtIns.nestedRepos.length === 0 ? absent('variables.builtIns.nestedRepos.none') : { text: builtIns.nestedRepos.join(', '), isAbsent: false };
    case 'gitlabHosts': return { text: builtIns.gitlabHosts.join(', '), isAbsent: false }; // #1044: gitlab.com is always there, so never "none"
  }
}
