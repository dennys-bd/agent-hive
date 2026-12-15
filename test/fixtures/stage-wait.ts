// The wait-stage reducer tests' fixture (#1181), shared by every test/stage-wait*.test.ts. Built from the types, not the parser, so a wait with
// conditions the parser does not admit yet can be tested.
import { activityOf } from '../../src/activities.js';
import { initialState, reduce, type Reduced } from '../../src/orchestrator.js';
import type { Activity, Item, SourceItem, Stage, State, Transition } from '../../src/types.js';
import { flowed } from './main-flow.js';

export const ID = 'board:item1';
const item: Item = { itemId: ID, id: '1', title: 'Task 1', body: '', url: 'https://github.com/o/r/issues/1', source: 'board' };
export const listed = (column: string, extra: Partial<Item> = {}): SourceItem => ({ item: { ...item, ...extra }, column });
export const BUILD: Stage = { name: 'Build', from: { board: ['Build'] }, prompt: '/build {url}' };
export const WAIT: Stage = { name: 'PR', from: { board: ['PR'] }, action: 'wait', conditions: ['approval'] };
export const DONE: Stage = { name: 'Done', from: { board: ['Done'] } };
export const PASSED: Transition = { from: 'PR', to: 'Done', when: 'passed' };
export const FEEDBACK: Transition = { from: 'PR', to: 'Build', when: 'feedback', prompt: 'Fix: {feedback}' };
// red: no fill spawns anything, so every effect is the stage's own; a workerless stage still acts under red (#727)
export const base = (transitions: Transition[] = [PASSED, FEEDBACK], wait: Partial<Stage> = {}, state: Partial<State> = {}): State =>
  ({ ...initialState(1), signal: 'red', workspaces: ['hive'], syncs: { board: {} }, ...flowed([BUILD, { ...WAIT, ...wait }, DONE], transitions), ...state });
export const polled = (transitions?: Transition[], wait?: Partial<Stage>, state?: Partial<State>, extra: Partial<Item> = {}): Reduced =>
  reduce(base(transitions, wait, state), { type: 'poll', source: 'board', items: [listed('PR', extra)] });
export const live = (s: State): Activity | undefined => activityOf(s, ID);
export const approve = (s: State): Reduced => reduce(s, { type: 'approve', activityId: live(s)?.id ?? 'none' });
export const feedback = (s: State, text = 'please rename it'): Reduced => reduce(s, { type: 'feedback', activityId: live(s)?.id ?? 'none', text, start: false });
// Every fixture is frozen deep: a rule that wrote to its input would throw here (ESM is strict mode)
export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}
