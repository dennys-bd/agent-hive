// A GitLab MR's CI as GITLAB_MR_CI_QUERY answers it (#790), shared by the reader's tests and those of everything that reads through it.
export const GL_MR = 'https://gitlab.com/acme/app/-/merge_requests/4';
export const PIPELINE = 900;

type Fields = Record<string, unknown>;
const pageInfo = (endCursor: string | null): Fields => ({ hasNextPage: endCursor !== null, endCursor });

/** A build of the MR's pipeline, done and retryable; `extra` overrides any field. */
export const job = (n: number, name: string, status: string, extra: Fields = {}): Fields => ({
  id: `gid://gitlab/Ci::Build/${n}`, name, kind: 'BUILD', status, allowFailure: false, retryable: status === 'FAILED' || status === 'CANCELED',
  webPath: `/acme/app/-/jobs/${n}`, queuedAt: null, startedAt: null, finishedAt: null, detailedStatus: { detailsPath: `/acme/app/-/jobs/${n}` }, downstreamPipeline: null, ...extra,
});
/** A bridge and its child pipeline `child` of acme/infra; null: no child yet. */
export const bridge = (n: number, name: string, status: string, child: number | null, extra: Fields = {}): Fields => job(n, name, status, {
  id: `gid://gitlab/Ci::Bridge/${n}`, kind: 'BRIDGE', retryable: false, webPath: null,
  downstreamPipeline: child === null ? null : {
    id: `gid://gitlab/Ci::Pipeline/${child}`, path: `/acme/infra/-/pipelines/${child}`, project: { fullPath: 'acme/infra' }, userPermissions: { updatePipeline: true },
  }, ...extra,
});
/** An external commit status, as Jenkins reports one, pointing at `target`. */
export const commitStatus = (n: number, name: string, status: string, target: string): Fields =>
  job(n, name, status, { id: `gid://gitlab/GenericCommitStatus/${n}`, retryable: false, detailedStatus: { detailsPath: target } });

/** The MR's pipeline with these jobs; a cursor says another page follows. */
export const pipeline = (jobs: unknown[], extra: Fields = {}, endCursor: string | null = null): Fields => ({
  id: `gid://gitlab/Ci::Pipeline/${PIPELINE}`, status: 'RUNNING', path: `/acme/app/-/pipelines/${PIPELINE}`, project: { fullPath: 'acme/app' },
  userPermissions: { updatePipeline: true }, jobs: { pageInfo: pageInfo(endCursor), nodes: jobs }, ...extra,
});
/** The answer for one MR at head h1; a null pipeline has none. */
export const mrCi = (headPipeline: unknown, mr: Fields = {}, project: Fields = {}): Fields => ({ data: { project: {
  jobsEnabled: true, userPermissions: { pushCode: true }, ...project,
  mergeRequest: { diffHeadSha: 'h1', sourceProjectId: 1, targetProjectId: 1, targetBranch: 'main', conflicts: false, shouldBeRebased: false, headPipeline, ...mr },
} } });
