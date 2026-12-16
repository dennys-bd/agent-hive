// A PR's head-commit checks, its review decision and its state as GitHub answers them (#758), shared by the CI read, the PR list's rows
// and the read model; and the reading helpers those parsers share. Pure, no node module: the UI may import it.
import type { PrCheck, PrChecks, PrMergeState, PrReviewDecision, PrRow, PrState } from './types.js';

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
export const nodesOf = (connection: unknown): unknown[] => (isObject(connection) && Array.isArray(connection.nodes) ? (connection.nodes as unknown[]) : []);

/** Each node read alone (#592, #758): one GitHub answers in a shape this code cannot read is skipped and named, never failing the whole. */
export function readable<T>(nodes: unknown[], read: (node: unknown) => T, skip: (reason: string) => void): T[] {
  return nodes.flatMap((node) => {
    try {
      return [read(node)];
    } catch (err) {
      skip(err instanceof Error ? err.message : String(err));
      return [];
    }
  });
}

/** The head commit's checks as the page and its poll ask them (#758), with what another reader adds (#834: a wait checking ci adds the head's
 * `oid ` before the rollup and ` checkSuite { workflowRun { databaseId } }` to each check run; #598: and `createdAt` inside that `checkSuite`). ponytail: the first 100 contexts, no
 * pagination past them. */
export const rollupFields = (commit = '', checkRun = ''): string =>
  `headCommit: commits(last: 1) { nodes { commit { ${commit}statusCheckRollup { state contexts(first: 100) { nodes { __typename `
  + `... on CheckRun { name status conclusion detailsUrl startedAt completedAt${checkRun} } ... on StatusContext { context state targetUrl createdAt } } } } } } }`;
export const ROLLUP_FIELDS = rollupFields();

const SUCCESS = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const FAILURE = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR']);

/** A conclusion, a status context's state or the rollup's (#758), in GitHub's own buckets; anything else, a new value included, pending. */
export function checkState(raw: unknown): PrCheck['state'] {
  if (typeof raw !== 'string') return 'pending';
  if (SUCCESS.has(raw)) return 'success';
  return FAILURE.has(raw) ? 'failure' : 'pending';
}

const filled = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

// #598: a start is a clock's origin, and an unparsable one would never run out: dropped, so the wait's own start counts instead
const dated = (value: unknown): string | undefined => {
  const text = filled(value);
  return text !== undefined && !Number.isNaN(Date.parse(text)) ? text : undefined;
};

// url, at and startedAt only when GitHub gave them
function withLinks(check: Pick<PrCheck, 'name' | 'state'>, url: unknown, at: unknown, startedAt?: unknown): PrCheck {
  const [link, time, start] = [filled(url), filled(at), dated(startedAt)];
  return { ...check, ...(link === undefined ? {} : { url: link }), ...(time === undefined ? {} : { at: time }), ...(start === undefined ? {} : { startedAt: start }) };
}

// #598: GitHub may fill an Actions job's startedAt when it creates the job, before a runner takes it, so only a run in progress or done has
// started; a queued one (QUEUED, WAITING, PENDING, REQUESTED) carries its suite's creation instead, the start of its queue, when the read asked it.
// ponytail: a job waiting on another job (needs:) or on an environment's approval counts its queue from the suite's creation too; per-job
// queue times would need the Actions jobs API
function runOf(node: Record<string, unknown>, name: string): PrCheck {
  const ran = node.status === 'IN_PROGRESS' || node.status === 'COMPLETED';
  const check = withLinks({ name, state: node.status === 'COMPLETED' ? checkState(node.conclusion) : 'pending' }, node.detailsUrl, node.completedAt, ran ? node.startedAt : undefined);
  const queuedAt = ran || !isObject(node.checkSuite) ? undefined : dated(node.checkSuite.createdAt);
  return queuedAt === undefined ? check : { ...check, queuedAt };
}

// A check run not completed yet is pending whatever its conclusion says; ci-checks.ts reads the wait's checks with it (#834). A status context has
// one time: its start while pending, its end once finished (#914)
export function checkOf(node: unknown): PrCheck {
  if (!isObject(node)) throw new Error('check is not an object');
  if (node.__typename === 'CheckRun' && typeof node.name === 'string') return runOf(node, node.name);
  if (node.__typename === 'StatusContext' && typeof node.context === 'string') {
    const state = checkState(node.state);
    return withLinks({ name: node.context, state }, node.targetUrl, node.createdAt, state === 'pending' ? node.createdAt : undefined);
  }
  throw new Error(`unreadable check (${String(node.__typename)})`);
}

/** The rollup of a PR's `headCommit: commits(last: 1)` (#758), undefined without one. */
export function headRollup(headCommit: unknown): Record<string, unknown> | undefined {
  const [node] = nodesOf(headCommit);
  const rollup = isObject(node) && isObject(node.commit) ? node.commit.statusCheckRollup : undefined;
  return isObject(rollup) ? rollup : undefined;
}

/** The head commit's checks (#758): each one it can read and the latest completion; undefined without a rollup or a check. */
export function checksOf(rollup: Record<string, unknown> | undefined, skip: (reason: string) => void = () => undefined): PrChecks | undefined {
  if (rollup === undefined) return undefined;
  const items = readable(nodesOf(rollup.contexts), checkOf, skip);
  if (items.length === 0) return undefined;
  const at = items.flatMap((c) => (c.at === undefined ? [] : [c.at])).sort().at(-1); // ISO strings in GitHub's one format sort as the instants
  return { state: checkState(rollup.state), items, ...(at === undefined ? {} : { at }) };
}

const DECISIONS: Record<string, PrReviewDecision> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', REVIEW_REQUIRED: 'pending' };
/** GitHub's reviewDecision (#758); null (no review required) or anything new reads as none. */
export const decisionOf = (raw: unknown): PrReviewDecision | undefined => (typeof raw === 'string' && Object.hasOwn(DECISIONS, raw) ? DECISIONS[raw] : undefined);

const STATES: Record<string, PrState> = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' };
/** GitHub's PullRequestState, lowercased (#592, #758); anything else none. */
export const prStateOf = (raw: unknown): PrState | undefined => (typeof raw === 'string' && Object.hasOwn(STATES, raw) ? STATES[raw] : undefined);

const MERGE_STATES: Record<string, PrMergeState> = {
  CLEAN: 'clean', UNSTABLE: 'unstable', HAS_HOOKS: 'hooks', DIRTY: 'conflicts', BLOCKED: 'blocked', BEHIND: 'behind', DRAFT: 'draft',
};

/** GitHub's mergeStateStatus, lowercased and shortened (#592); anything else, a new status included, reads unknown. */
export const mergeState = (raw: unknown): PrMergeState => (typeof raw === 'string' && Object.hasOwn(MERGE_STATES, raw) ? MERGE_STATES[raw] : 'unknown');

/** Push rights on a repository (#854): GitHub's viewerPermission ADMIN, MAINTAIN or WRITE; anything else, none included, is read only. */
export const canPushOf = (permission: unknown): boolean => permission === 'ADMIN' || permission === 'MAINTAIN' || permission === 'WRITE';

/** The head commit's check suites (#854): an Actions workflow a maintainer must approve has a suite but no check run. */
export const SUITE_FIELDS = 'checkSuites(first: 50) { nodes { conclusion app { slug } workflowRun { workflow { name } } } }';
export const ACTIONS_APP = 'github-actions'; // the read model's suites reading matches it too (#186)

/** The workflows awaiting a maintainer's approval on the head commit (#854): its github-actions suites concluded ACTION_REQUIRED, once each. */
export function awaitingOf(headCommit: unknown): string[] {
  const [node] = nodesOf(headCommit);
  const commit = isObject(node) && isObject(node.commit) ? node.commit : undefined;
  const names = nodesOf(commit?.checkSuites).flatMap((suite) => {
    if (!isObject(suite) || suite.conclusion !== 'ACTION_REQUIRED' || !isObject(suite.app) || suite.app.slug !== ACTIONS_APP) return [];
    const workflow = isObject(suite.workflowRun) && isObject(suite.workflowRun.workflow) ? suite.workflowRun.workflow.name : undefined;
    return [typeof workflow === 'string' ? workflow : ACTIONS_APP];
  });
  return [...new Set(names)];
}

/** A list row's checks (#758, #854): the rollup's state; with no rollup, awaiting when a workflow waits for approval. */
export function rowChecks(headCommit: unknown): PrRow['checks'] {
  const rollup = headRollup(headCommit);
  if (rollup !== undefined) return checkState(rollup.state);
  return awaitingOf(headCommit).length > 0 ? 'awaiting' : undefined;
}
