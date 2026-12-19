import { readMrCi } from '../gitlab/pipelines.js';
import { buildPrLink } from '../repo-host.js';
import { isRateLimited } from '../source-errors.js';
import type { CiCheck } from '../types.js';
import type { SyncKind } from './db.js';
import { mrPollOf, nodesOf, projectOf } from './gitlab-normalize.js';
import type { GitlabSync } from './gitlab-round.js';
import { objectOf, textOf } from './normalize.js';
import type { CheckRow, OpenPull, PullPoll } from './rows.js';
import { EMPTY_REPORT, mergeReports, SyncStopped, type SyncReport } from './sync.js';

// The round's poll of a GitLab repository's open MRs (#790). A pipeline that ends does not move its MR's updatedAt, so the listing alone would
// never say it; the jobs are read again only for an MR whose page someone opened, and only when its pipeline can have changed.

const POLL_PAGE = 100;

/** What the poll reads of 100 open MRs, asked by their iids. */
export const GITLAB_MR_POLL_QUERY = `query($fullPath: ID!, $iids: [String!]) {
  project(fullPath: $fullPath) {
    mergeRequests(iids: $iids, first: ${POLL_PAGE}) { nodes { id iid diffHeadSha detailedMergeStatus headPipeline { status } } }
  }
}`;

/** An MR's checks as the PR page's rows. */
export const checkRowsOf = (checks: readonly CiCheck[]): CheckRow[] =>
  checks.map(({ name, state, url, startedAt, at }) => ({ name, state, url: url ?? null, startedAt: startedAt ?? null, at: at ?? null }));

/** An MR's jobs as the PR page's rows, read now. */
export async function readCheckRows(sync: Pick<GitlabSync, 'api' | 'host'>, repository: string, number: number): Promise<CheckRow[]> {
  const link = { host: sync.host, repository, number };
  return checkRowsOf((await readMrCi(sync.api, { url: buildPrLink(link), link })).checks);
}

// Whether the stored jobs may be old: the page was read once, and its pipeline still runs, or ended or restarted since the last poll
const isDue = (pull: OpenPull, poll: PullPoll): boolean =>
  pull.hasPage && (poll.checks === 'pending' || poll.checks !== pull.checks || poll.headSha !== pull.headSha);

// One MR's poll, with its jobs when due, in one transaction: a failed job read stores neither, so the next round finds it due again
async function storeOne(sync: GitlabSync, repository: string, pull: OpenPull, poll: PullPoll): Promise<SyncReport> {
  const key = { source: sync.source, nodeId: pull.nodeId, repository, number: pull.number };
  const rows = isDue(pull, poll) ? await readCheckRows(sync, repository, pull.number) : undefined;
  const wrote = sync.db.transaction(() => [sync.db.setPullPoll(key, poll), rows !== undefined && sync.db.setPullChecks(key, rows)].some(Boolean));
  return { kinds: wrote ? ['pulls' satisfies SyncKind] : [], requests: { 200: rows === undefined ? 0 : 1, 304: 0 } };
}

async function pollPage(sync: GitlabSync, repository: string, pulls: readonly OpenPull[]): Promise<Map<string, PullPoll>> {
  const { body } = await sync.api.graphql(GITLAB_MR_POLL_QUERY, { fullPath: repository, iids: pulls.map((pull) => String(pull.number)) });
  const nodes = nodesOf(projectOf(body, repository).mergeRequests, 'mergeRequests').map((node) => objectOf(node, 'merge request'));
  return new Map(nodes.map((mr) => [textOf(mr, 'id'), mrPollOf(mr)]));
}

/** A stop and a rate limit end the host's round; any other failure is one MR's or one query's. */
export const endsRound = (err: unknown): boolean => err instanceof SyncStopped || isRateLimited(err);

/** The poll of a repository's open MRs, 100 a query. A failure is collected and the rest still runs, unless it ends the round; an MR the
 * answer lacks keeps its row for the id listing to judge. */
export async function pollOpenMrs(sync: GitlabSync, repository: string): Promise<{ report: SyncReport; errors: unknown[] }> {
  const open = sync.db.openPulls(sync.source, repository);
  let report = EMPTY_REPORT;
  const errors: unknown[] = [];
  const attempt = async (read: () => Promise<SyncReport>): Promise<void> => {
    if (errors.some(endsRound)) return;
    try {
      if (sync.isStopped()) throw new SyncStopped();
      report = mergeReports(report, await read());
    } catch (err) {
      errors.push(err);
    }
  };
  for (let start = 0; start < open.length; start += POLL_PAGE) {
    const pulls = open.slice(start, start + POLL_PAGE);
    let polls = new Map<string, PullPoll>();
    await attempt(async () => {
      polls = await pollPage(sync, repository, pulls);
      return { kinds: [], requests: { 200: 1, 304: 0 } };
    });
    for (const pull of pulls) {
      const poll = polls.get(pull.nodeId);
      if (poll !== undefined) await attempt(() => storeOne(sync, repository, pull, poll));
    }
  }
  return { report, errors };
}
