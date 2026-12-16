import { isRepositoryPath } from '../../run-commands.js';
import { WAIT_CONDITIONS, type WaitCondition } from '../../types.js';
import { t } from '../i18n.js';
import { triggerLabel } from './flow-labels.js';
import type { SettingsDraft, SettingsProblem } from './settings-form.js';
import { readsCi, type StageDraft } from './settings-stages.js';
import { CONDITION_TRIGGER, type TransitionDraft } from './settings-transitions.js';

// Settings › fluxo's wait stage (#1187): its own rules, pure, so node:test checks them; the components only render them.

/** The conditions once one is switched, always in WAIT_CONDITIONS order: the parser refuses any other. */
export const withCondition = (conditions: readonly WaitCondition[], condition: WaitCondition, isOn: boolean): WaitCondition[] =>
  WAIT_CONDITIONS.filter((c) => (c === condition ? isOn : conditions.includes(c)));

/** What a wait's typed list holds: check names, matched with case, or repositories, matched without it. */
export type EntryKind = 'check' | 'repository';
/** What a typed list does with its text: the new list, the refused text still typed ('' = none) and the first refusal's message. */
export interface SplitEntries { list: string[]; refused: string; message?: string }

const keyOf = (name: string, kind: EntryKind): string => (kind === 'repository' ? name.toLowerCase() : name);

function refusalOf(name: string, list: readonly string[], kind: EntryKind): string | undefined {
  if (kind === 'repository' && !isRepositoryPath(name)) return t('settings.stages.entries.invalid', { name });
  return list.some((entry) => keyOf(entry, kind) === keyOf(name, kind)) ? t('settings.stages.entries.repeated', { name }) : undefined;
}

// A matrix job's check is named like "test (ubuntu-latest, 20)": a comma in its parentheses is part of the name
const BETWEEN_ENTRIES = /,(?![^()]*\))/;
/** Whether a comma typed after this text belongs to the name: a parenthesis is still open. */
export const isNameOpen = (typed: string): boolean => /\([^()]*$/.test(typed);

/** A typed or pasted text into its list: split on the commas outside parentheses, trimmed, blanks dropped. What is refused stays typed, to be corrected. */
export function splitEntries(typed: string, list: readonly string[], kind: EntryKind): SplitEntries {
  const next = [...list];
  const refused: string[] = [];
  let message: string | undefined;
  for (const name of typed.split(BETWEEN_ENTRIES).map((part) => part.trim()).filter((part) => part !== '')) {
    const why = refusalOf(name, next, kind);
    if (why === undefined) next.push(name);
    else refused.push(name);
    message ??= why;
  }
  return { list: next, refused: refused.join(', '), ...(message === undefined ? {} : { message }) };
}

/** The transition a condition fires, while there is one. */
export const exitOf = (stage: StageDraft, condition: WaitCondition, transitions: readonly TransitionDraft[]): TransitionDraft | undefined =>
  transitions.find((d) => d.from === stage.id && d.when === CONDITION_TRIGGER[condition]);

// The refused text of the lists the stage shows: the checks under só estes, the repositories the reviews leave out
function entryProblem(stage: StageDraft): string | undefined {
  const check = readsCi(stage) && stage.ciChecks === 'list' ? splitEntries(stage.refusedCheck, stage.checks, 'check').message : undefined;
  return check ?? (stage.conditions.includes('reviews') ? splitEntries(stage.refusedRepository, stage.reviewsExcept, 'repository').message : undefined);
}

function waitProblem(stage: StageDraft, transitions: readonly TransitionDraft[]): string | undefined {
  if (stage.conditions.length === 0) return t('settings.stages.conditions.error.none');
  const left = WAIT_CONDITIONS.find((c) => !stage.conditions.includes(c) && exitOf(stage, c, transitions) !== undefined);
  if (left !== undefined) return t('settings.stages.conditions.error.off', { trigger: triggerLabel(CONDITION_TRIGGER[left]), condition: t(`wait.cond.${left}`) });
  if (readsCi(stage) && stage.ciChecks === 'list' && stage.checks.length === 0) return t('settings.stages.ci.checks.empty');
  return entryProblem(stage);
}

/** The first wait stage the parser would refuse, or whose typed list still holds a refused entry, in flow order, landing on its conditions. */
export function waitsProblem({ stages, transitions }: Pick<SettingsDraft, 'stages' | 'transitions'>): SettingsProblem | undefined {
  for (const stage of stages.filter((s) => s.action === 'wait')) {
    const problem = waitProblem(stage, transitions);
    if (problem !== undefined) return { section: 'flow', message: t('settings.stages.conditions.error', { stage: stage.name.trim(), problem }), stage: stage.id, setting: 'settings.stages.conditions' };
  }
  return undefined;
}
