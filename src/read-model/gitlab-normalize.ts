import { mrState } from '../gitlab/mr-state.js';
import type { PrMergeState, PrReviewDecision } from '../types.js';
import { countOf, flagOf, type Json, listOf, nullableText, objectOf, textOf, WireError } from './normalize.js';
import { type IssueRow, type PullChecks, type PullFlags, type PullKey, type PullPoll, type PullRead, type RepoRow, sortedNames } from './rows.js';

// One call per 100 MRs carries every list column, the reviewers' states and the approvals (#1055): REST would cost two calls per MR. The
// reviewers' usernames are the PR page's review requests (#1056)
export const MR_FIELDS = `id iid title description state draft createdAt updatedAt closedAt mergedAt author { username }
      labels { nodes { title } } assignees { nodes { username } } userNotesCount diffHeadSha detailedMergeStatus headPipeline { status }
      approved approvalsLeft approvedBy { nodes { username } } reviewers { nodes { username mergeRequestInteraction { reviewState } } }`;

/** A page of a project's MRs updated after a time, oldest update first, with the project's own fields (#1055). */
export const GITLAB_MR_QUERY = `query($fullPath: ID!, $updatedAfter: Time, $after: String) {
  project(fullPath: $fullPath) {
    lastActivityAt userPermissions { pushCode }
    mergeRequests(updatedAfter: $updatedAfter, sort: UPDATED_ASC, first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { ${MR_FIELDS} }
    }
  }
}`;

/** A page of every MR id the project still has (#1055): the spaced listing the deletions are read from. */
export const GITLAB_MR_IDS_QUERY = `query($fullPath: ID!, $after: String) {
  project(fullPath: $fullPath) {
    mergeRequests(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id } }
  }
}`;

const BLOCKING = ['CI_MUST_PASS', 'CI_STILL_RUNNING', 'NOT_APPROVED', 'REQUESTED_CHANGES', 'DISCUSSIONS_NOT_RESOLVED', 'BLOCKED_STATUS', 'NOT_OPEN',
  'EXTERNAL_STATUS_CHECKS', 'JIRA_ASSOCIATION_MISSING', 'SECURITY_POLICY_VIOLATIONS'];
// A pipeline that must pass blocks the merge, as GitHub's required checks do; one that need not is told by its own mark, so
// nothing reads unstable
const MERGE_STATES = new Map<string, PrMergeState>([
  ['MERGEABLE', 'clean'], ['CONFLICT', 'conflicts'], ['BROKEN_STATUS', 'conflicts'], ['NEED_REBASE', 'behind'], ['DRAFT_STATUS', 'draft'],
  ...BLOCKING.map((status): [string, PrMergeState] => [status, 'blocked']),
]);

/** A detailedMergeStatus as the Hive's merge state (#1055); CHECKING, UNCHECKED, PREPARING, APPROVALS_SYNCING and any status to come read unknown. */
export const mergeStateOfMr = (status: string | null): PrMergeState => MERGE_STATES.get(status ?? '') ?? 'unknown';

// The pipeline's own verdict (#790), which counts no allowed failure. A skipped one ran nothing; a status the Hive does not know is pending
const PIPELINES = new Map<string, PullChecks | null>([['SUCCESS', 'success'], ['FAILED', 'failure'], ['CANCELED', 'failure'], ['SKIPPED', null]]);
function pipelineChecksOf(mr: Json): PullChecks | null {
  if (mr.headPipeline === null) return null;
  const known = PIPELINES.get(textOf(objectOf(mr.headPipeline, 'headPipeline'), 'status'));
  return known === undefined ? 'pending' : known;
}

/** An MR's poll columns (#1055, #790). No head yet (an MR with no diff) reads '', as the page reads a pulls row no poll reached. */
export const mrPollOf = (mr: Json): PullPoll =>
  ({ headSha: nullableText(mr, 'diffHeadSha') ?? '', mergeState: mergeStateOfMr(nullableText(mr, 'detailedMergeStatus')), checks: pipelineChecksOf(mr) });

/** One MR as its rows (#1055): the issues row, the flags, the read and the poll, all under one key. */
export interface MrRows { key: PullKey; issue: IssueRow; flags: PullFlags; read: PullRead; poll: PullPoll }

/** One page of GITLAB_MR_QUERY (#1055): the repos row, the MRs as rows, the iids of the MRs of a state the Hive does not know (skipped, their
 * rows left as they were), the updatedAt of the page's last MR (the cursor), and the next page's GraphQL cursor. */
export interface MrPage { repo: RepoRow; mrs: MrRows[]; skipped: string[]; last?: string; next?: string }

// A deleted account answers a null author
export const usernameOf = (value: unknown): string | null => (value === null || value === undefined ? null : textOf(objectOf(value, 'author'), 'username'));

export function nodesOf(value: unknown, what: string): unknown[] {
  const { nodes } = objectOf(value, what);
  if (!Array.isArray(nodes)) throw new WireError(what);
  return nodes;
}

// A reviewer GitLab has no interaction for yet reads as no state
const reviewStatesOf = (mr: Json): (string | null)[] => nodesOf(mr.reviewers, 'reviewers').map((reviewer) => {
  const interaction = objectOf(reviewer, 'reviewers').mergeRequestInteraction;
  return interaction === null || interaction === undefined ? null : nullableText(objectOf(interaction, 'mergeRequestInteraction'), 'reviewState');
});

/** Changes from any reviewer first, then the approvals. GitLab's approved is true on a project with no approval rule, so only an MR someone
 * approved reads approved. */
export function decisionOf(mr: Json): PrReviewDecision | null {
  const states = reviewStatesOf(mr);
  if (states.includes('REQUESTED_CHANGES')) return 'changes';
  if (flagOf(mr, 'approved') && nodesOf(mr.approvedBy, 'approvedBy').length > 0) return 'approved';
  const left = mr.approvalsLeft === null || mr.approvalsLeft === undefined ? 0 : countOf(mr, 'approvalsLeft'); // none: no approval rule
  return left > 0 || states.length > 0 ? 'pending' : null;
}

function iidOf(mr: Json): number {
  const iid = Number(textOf(mr, 'iid'));
  if (!Number.isSafeInteger(iid) || iid <= 0) throw new WireError('iid');
  return iid;
}

// The MR as rows; undefined for a state mrState does not know, which the caller skips: no guess
export function mrRowsOf(source: string, repository: string, json: unknown): MrRows | undefined {
  const mr = objectOf(json, 'merge request');
  const state = mrState(textOf(mr, 'state'));
  if (state === undefined) return undefined;
  const key: PullKey = { source, nodeId: textOf(mr, 'id'), repository, number: iidOf(mr) };
  const updatedAt = textOf(mr, 'updatedAt');
  const mergedAt = nullableText(mr, 'mergedAt');
  const closedAt = state === 'open' ? null : (nullableText(mr, 'closedAt') ?? mergedAt); // a reopened MR keeps GitLab's old closedAt
  const issue: IssueRow = {
    ...key, kind: 'pr', state: state === 'open' ? 'open' : 'closed', title: textOf(mr, 'title'), body: nullableText(mr, 'description') ?? '',
    author: usernameOf(mr.author), labels: sortedNames(listOf(objectOf(mr.labels, 'labels').nodes, 'labels', 'title')),
    assignees: sortedNames(listOf(objectOf(mr.assignees, 'assignees').nodes, 'assignees', 'username')),
    createdAt: textOf(mr, 'createdAt'), updatedAt, closedAt, comments: mr.userNotesCount === null ? 0 : countOf(mr, 'userNotesCount'),
  };
  // merged_at sets merged apart from closed (LIST_STATE): an old merge GitLab kept no time for still reads merged, at its close or last update
  const flags: PullFlags = { ...key, draft: flagOf(mr, 'draft'), mergedAt: state === 'merged' ? (mergedAt ?? closedAt ?? updatedAt) : null };
  return { key, issue, flags, read: { decision: decisionOf(mr), readAt: updatedAt }, poll: mrPollOf(mr) };
}

// The answer's project; null is a path that does not exist or the account cannot see, named so the log line says which
export function projectOf(body: unknown, repository: string): Json {
  const data = objectOf(objectOf(body, 'answer').data, 'data');
  if (data.project === null) throw new Error(`read model: no GitLab project ${repository}: not found, or not visible to the account`);
  return objectOf(data.project, 'project');
}

export function nextOf(connection: Json): string | undefined {
  const info = objectOf(connection.pageInfo, 'pageInfo');
  return flagOf(info, 'hasNextPage') ? textOf(info, 'endCursor') : undefined;
}

// Push code is the Developer right; issues are not read until #792, and a fork's parent is GitHub's notion only. methods: none here, since
// the PR page reads them from REST (#1056) and each caller that stores the row sets them. The link is built on the listed host, never read
// from the answer, since a host could point it elsewhere (the header opens it)
export const repoRowOf = (host: string, source: string, repository: string, project: Json): RepoRow => ({
  source, repository, url: `https://${host}/${repository}`, canPush: flagOf(objectOf(project.userPermissions, 'userPermissions'), 'pushCode'),
  issuesEnabled: false, forkParent: null, pushedAt: nullableText(project, 'lastActivityAt'), methods: [],
});

/** One page of GITLAB_MR_QUERY's answer as rows (#1055). An answer of the wrong shape throws: no field is guessed. */
export function mrPageOf(host: string, source: string, repository: string, body: unknown): MrPage {
  const project = projectOf(body, repository);
  const connection = objectOf(project.mergeRequests, 'mergeRequests');
  const read = nodesOf(connection, 'mergeRequests').map((node) => ({ node: objectOf(node, 'merge request'), rows: mrRowsOf(source, repository, node) }));
  const last = read.at(-1);
  const next = nextOf(connection);
  return {
    repo: repoRowOf(host, source, repository, project), mrs: read.flatMap(({ rows }) => (rows === undefined ? [] : [rows])),
    skipped: read.flatMap(({ node, rows }) => (rows === undefined ? [textOf(node, 'iid')] : [])),
    ...(last === undefined ? {} : { last: textOf(last.node, 'updatedAt') }), ...(next === undefined ? {} : { next }),
  };
}

/** One page of GITLAB_MR_IDS_QUERY's answer (#1055): the ids, and the next page's cursor. */
export function mrIdsPageOf(repository: string, body: unknown): { ids: string[]; next?: string } {
  const connection = objectOf(projectOf(body, repository).mergeRequests, 'mergeRequests');
  const next = nextOf(connection);
  return { ids: listOf(connection.nodes, 'nodes', 'id'), ...(next === undefined ? {} : { next }) };
}
