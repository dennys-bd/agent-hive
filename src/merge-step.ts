import { ciVerdict } from './ci-checks.js';
import { isMergeable, isMergeMethod } from './pr-github.js';
import { isOid } from './pr-bodies.js';
import type { Refusal } from './server-tasks.js';
import type { CiPrRead, MergeMethod, MergeRefusal, PrMergeState, PrState } from './types.js';

// What an approval does next with one PR (#1240), from one read of it on its host: the same decision on GitHub and on GitLab. Pure.

/** A PR as its host answers it now. checks: set only while required checks are what holds the merge. base: the branch it
 * merges into. branch: its own, absent on one from a fork, where no other PR can be based. */
export interface MergeRead {
  state: PrState; head: string; canPush: boolean; methods: readonly MergeMethod[]; mergeState: PrMergeState;
  base?: string; branch?: string; checks?: 'pending' | 'failed';
}

/** What a merge asks of a host: the method, and the head it was shown at. */
export interface MergeAsk { method: MergeMethod; head: string }

/** What a host made of a merge (#1240), which a route turns into its answer and an approval into its next step. publish: the host's new PR into
 * the read model and to the open pages, once the merge is counted. */
export type MergeOutcome =
  | { kind: 'merged'; publish(): Promise<void> }
  | { kind: 'already' }
  | { kind: 'refused'; refusal: Refusal }
  | { kind: 'failed'; err: unknown; what: 'read' | 'write' };

/** What the required checks say of a PR its host holds: still to end (one not reported yet and a workflow awaiting a maintainer included), failed, or
 * nothing, when they all passed. */
// ponytail: a host that still answers blocked just after the last check passed reads as nothing, so the approval is refused and pressed again; wait one more read if it shows up
// ponytail: a rule GitHub does not show this account (required absent) is taken to require checks, so a PR only its review holds, in a repository that ran
// none on it, waits until somebody answers; read the ruleset itself if that shows up
export function heldChecks(ci: CiPrRead): MergeRead['checks'] {
  if (ci.required?.length === 0) return ci.checks.some((c) => c.state === 'pending') ? 'pending' : undefined; // none is required: a failed one holds nothing
  const { kind } = ciVerdict([ci], { ciChecks: 'required' });
  if (kind === 'passed') return undefined;
  return kind === 'failed' ? 'failed' : 'pending';
}

/** The next step with an open PR approved at `head`: merge it, wait for its host, or why it is refused. */
export function mergeStep(read: MergeRead, head: string): 'merge' | 'wait' | MergeRefusal {
  if (!read.canPush) return 'permission';
  if (read.head !== head) return 'headMoved';
  if (read.mergeState === 'conflicts') return 'conflict';
  if (isMergeable(read.mergeState)) return 'merge';
  if (read.mergeState === 'unknown' || read.checks === 'pending') return 'wait';
  return read.checks === 'failed' ? 'checks' : 'other';
}

/** The method picked per repository, as the page sends it (#1240): by its path, since the decomposition's PR has no link before it opens. A
 * repository left out, or a method it refuses, takes the first it allows. */
export type MergeMethods = Readonly<Record<string, MergeMethod>>;

/** What the press of an approval that merges says (#1240): the methods, and the commit of each PR, by its link, as the page showed it. Only those
 * commits are merged: a PR with another head, or none here, refuses the press. */
export interface MergePress { methods: MergeMethods; heads: Readonly<Record<string, string>> }

export const PRESS_MESSAGE = 'methods precisa ter um método (merge, squash ou rebase) por repositório, e heads um commit por PR';

// A record whose every value passes `is`, empty when left out; undefined for anything else
function recordOf<T>(value: unknown, is: (entry: unknown) => entry is T): Record<string, T> | undefined {
  const record = value ?? {};
  if (typeof record !== 'object' || Array.isArray(record)) return undefined;
  const entries = Object.entries(record);
  return entries.every((entry): entry is [string, T] => is(entry[1])) ? Object.fromEntries(entries) : undefined;
}

/** The press a body holds (#1240): undefined when its methods or its heads are not what they must be. */
export function pressOfBody(body: unknown): MergePress | undefined {
  const { methods: asked, heads: shown } = (body ?? {}) as { methods?: unknown; heads?: unknown };
  const [methods, heads] = [recordOf(asked, isMergeMethod), recordOf(shown, isOid)];
  return methods === undefined || heads === undefined ? undefined : { methods, heads };
}
