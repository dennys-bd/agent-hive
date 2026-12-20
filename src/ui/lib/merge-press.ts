// The merges this window pressed (#1240), until their approval ends: only that window tells of a refusal the user is not looking at.
import type { ApprovalMerge } from '../../types.js';

/** What a press started: the task's ref and what it created, for the toast's words, and the run it found, which is not its own answer. */
export interface MergePress { ref: string; created?: 'issues' | 'tasks'; before?: ApprovalMerge }

const presses = new Map<string, MergePress>();

/** Remembers the press of an approval that merges; the activity's next one replaces it. */
export function pressMerge(activityId: string, press: MergePress): void {
  presses.set(activityId, press);
}
export const pressedMerges = (): [string, MergePress][] => [...presses];
export function forgetMerge(activityId: string): void {
  presses.delete(activityId);
}
