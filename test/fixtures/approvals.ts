import { type ApprovalMerger, type ApprovalMergerDeps, createApprovalMerger, type MergeHosts } from '../../src/approval-merge.js';
import type { CombConfig, HiveEvent, State } from '../../src/types.js';

const unasked = async (): Promise<never> => { throw new Error('no host was expected to be asked'); };

/** The end of an approval (#1240) over a test's own state and dispatch. hosts: absent, a merge that asks one fails the test's press. */
export const approvalsOf = (
  state: () => State, comb: unknown, dispatch: (event: HiveEvent) => Promise<unknown>, hosts: MergeHosts = { read: unasked, shown: unasked, merge: unasked },
  log: ApprovalMergerDeps['log'] = { error: () => undefined, warn: () => undefined, info: () => undefined },
): ApprovalMerger => createApprovalMerger({ hosts, state, config: () => ({ comb: comb as CombConfig }), dispatch, log });

/** Hosts where every PR is open, ready and merges (#1240): `merged` records the links, in order. */
export function readyHosts(): { hosts: MergeHosts; merged: string[] } {
  const merged: string[] = [];
  const read: MergeHosts['read'] = async (url) => ({ state: merged.includes(url) ? 'merged' : 'open', head: 'a'.repeat(40), canPush: true, methods: ['squash', 'merge'], mergeState: 'clean' });
  return {
    merged,
    hosts: { read, shown: read, merge: async (url) => { merged.push(url); return { kind: 'merged', publish: async () => undefined }; } },
  };
}
