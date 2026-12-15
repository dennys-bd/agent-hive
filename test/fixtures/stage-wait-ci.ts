// The fixture of a wait stage checking ci (#1183), over stage-wait.ts's flow and stage-ci.ts's reads, shared by the stage-wait-ci*.test.ts files.
import { resultOf } from '../../src/activities.js';
import { reduce, type Reduced } from '../../src/orchestrator.js';
import type { CiPrRead, Effect, Stage, State, Transition } from '../../src/types.js';
import { ID, live, PASSED, polled } from './stage-wait.js';

export const CI_FAILS: Transition = { from: 'PR', to: 'Build', when: 'ciFailed', prompt: 'Fix CI: {result.ci.output}' };
export const ONLY_CI: Partial<Stage> = { conditions: ['ci'], ciChecks: 'all', rerunOnce: false };
export const WITH_APPROVAL: Partial<Stage> = { ...ONLY_CI, conditions: ['approval', 'ci'] };
export const waiting = (wait: Partial<Stage> = WITH_APPROVAL, transitions: Transition[] = [PASSED, CI_FAILS]): State => polled(transitions, wait).state;
/** `minutes` after the wait's CI clock: every read of these tests is in the wait's future. */
export const after = (s: State, minutes: number): string => new Date(Date.parse(live(s)?.ci?.since ?? '') + minutes * 60_000).toISOString();
export const read = (s: State, prs: CiPrRead[], at = after(s, 1)): Reduced => reduce(s, { type: 'ciRead', activityId: live(s)?.id ?? 'none', at, prs });
export const clock = (s: State, at: string): Reduced => reduce(s, { type: 'ciClock', activityId: live(s)?.id ?? 'none', at });
export const logsIn = (s: State, names: string[], output = 'logs'): Reduced => reduce(s, { type: 'ciFailed', activityId: live(s)?.id ?? 'none', names, output });
export const stageOf = (s: State): string | undefined => s.tasks[0]?.stage;
export const ciResult = (s: State): unknown => resultOf(s, ID)?.ci;
export const typesOf = (effects: Effect[]): string[] => effects.map((e) => e.type);
