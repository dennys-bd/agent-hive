import { EPIC_FOLLOWS, EPICS_MODES, type SourceConfig, type Stage } from './types.js';
import { failField } from './reason.js';

// A source's epics keys in hive.config.json (#30), out of config.ts, which is over 400 lines.

export type SourceEpics = Pick<SourceConfig, 'epics' | 'epicFollows' | 'switchAt'>;

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (!allowed.includes(value as T)) failField(field, 'oneOf', { values: allowed.join(', ') });
  return value as T;
}

/** The three epics keys both source types carry, required whatever the mode (#30): one message for missing and unknown. switchAt is judged
 * against the stages by requireSwitchAt, where they are known. */
export function parseEpicKeys(raw: Record<string, unknown>, field: string): SourceEpics {
  // #1303: a removed mode, named apart so the reader learns that show is now "don't run"
  if (raw.epics === 'hide') failField(`${field}.epics`, 'epicsHide');
  const epics = oneOf(raw.epics, EPICS_MODES, `${field}.epics`);
  const epicFollows = oneOf(raw.epicFollows, EPIC_FOLLOWS, `${field}.epicFollows`);
  if (raw.switchAt === undefined) failField(`${field}.switchAt`, 'required');
  if (typeof raw.switchAt !== 'string' || raw.switchAt === '') return failField(`${field}.switchAt`, 'nonEmptyString');
  return { epics, epicFollows, switchAt: raw.switchAt };
}

/** #856: a GitHub source's own key. A Jira epic never deletes its activity (#820), so the jira member has no such key. */
export function parseEpicDeleteActivity(raw: Record<string, unknown>, field: string): boolean {
  if (typeof raw.epicDeleteActivity !== 'boolean') return failField(`${field}.epicDeleteActivity`, 'boolean');
  return raw.epicDeleteActivity;
}

/** Every source's switchAt names a stage of the flow (#30). Stage names are unique and compared exactly; both members carry
 * switchAt. */
export function requireSwitchAt(sources: readonly SourceConfig[], stages: readonly Stage[]): void {
  const i = sources.findIndex((s) => !stages.some((stage) => stage.name === s.switchAt));
  if (i !== -1) failField(`comb.sources[${i}].switchAt`, 'switchAtStage', { stage: sources[i].switchAt });
}
