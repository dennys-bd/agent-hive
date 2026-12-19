// A GitLab merge request's CI (#790): the jobs of the pipeline GitLab ties to the MR's current head, read in one GraphQL query per 100 jobs
// and shared by the wait, the PR page, the list's round and the re-run route, so they cannot disagree. GitLab answers headPipeline only when it
// belongs to the MR's head, so an old green pipeline never passes a new push. An external commit status (Jenkins) is a job of the pipeline too.
import { nextOf, nodesOf, projectOf } from '../read-model/gitlab-normalize.js';
import { flagOf, type Json, nullableText, objectOf, textOf, WireError } from '../read-model/normalize.js';
import type { CiCheck, CiPrRead } from '../types.js';
import { type GitlabApi, projectPath } from './api.js';
import { eachMr, type MrEntry, type MrReads } from './pr-states.js';

/** A host's client as the CI read takes it, or none when the host has no account. */
export type GitlabCiAccess = (host: string) => Promise<Pick<GitlabApi, 'graphql' | 'get'> | undefined>;

const PAGES_MAX = 50; // 5000 jobs: past it the endCursor is looping, not listing

/** What jobCheck reads of a job, for this query and a child pipeline's (job-logs.ts). */
export const JOB_FIELDS = `id name kind status allowFailure retryable webPath queuedAt startedAt finishedAt
            detailedStatus { detailsPath }
            downstreamPipeline { id path project { fullPath } userPermissions { updatePipeline } }`;

export const GITLAB_MR_CI_QUERY = `query($fullPath: ID!, $iid: String!, $after: String) {
  project(fullPath: $fullPath) {
    jobsEnabled userPermissions { pushCode }
    mergeRequest(iid: $iid) {
      diffHeadSha sourceProjectId targetProjectId targetBranch conflicts shouldBeRebased
      headPipeline {
        id status path project { fullPath } userPermissions { updatePipeline }
        jobs(retried: false, first: 100, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes {
            ${JOB_FIELDS}
          }
        }
      }
    }
  }
}`;

/** The pipeline a job belongs to, as its check names it: the MR's link, its host, the pipeline's project and its number. */
export interface JobOwner { url: string; host: string; project: string; pipeline: number }

// A status the Hive does not know is pending, never a pass
const STATES = new Map<string, CiCheck['state']>([['SUCCESS', 'success'], ['SKIPPED', 'success'], ['FAILED', 'failure'], ['CANCELED', 'failure']]);
const BLOCKED = new Set(['CREATED', 'SCHEDULED']); // an earlier job, or its own delay, holds it
const QUEUED = new Set(['PENDING', 'PREPARING', 'WAITING_FOR_RESOURCE']); // a runner, or a resource, holds it
const NOT_STARTED = new Set([...BLOCKED, ...QUEUED, 'MANUAL']);

// The number a global id ends in: REST's id of the same pipeline or job
function numberOf(json: Json): number {
  const number = Number(/\/(\d+)$/.exec(textOf(json, 'id'))?.[1]);
  if (!Number.isSafeInteger(number)) throw new WireError('id');
  return number;
}

// A link on the MR's own host: only a path, and never one the browser would read as another host
const linkOf = (host: string, path: string | null): string | undefined => (path !== null && /^\/(?!\/)/.test(path) ? `https://${host}${path}` : undefined);

const fullPathOf = (pipeline: Json): string => textOf(objectOf(pipeline.project, 'project'), 'fullPath');
const canRetry = (pipeline: Json): boolean => flagOf(objectOf(pipeline.userPermissions, 'userPermissions'), 'updatePipeline');

// A bridge's child pipeline; none while it is not created, or when the account may not see it or its project
function childOf(job: Json): Json | undefined {
  const { downstreamPipeline: child } = job;
  if (child === null || child === undefined) return undefined;
  const pipeline = objectOf(child, 'downstreamPipeline');
  return pipeline.project === null ? undefined : pipeline;
}

// Where the job's page and its log are, and what a re-run retries. A bridge stands for its child pipeline, and GitLab's retry never re-runs the
// bridge itself; an allowed one whose child the account may not retry has no re-run, so it holds back no other's.
// An external status has no log and nothing to retry, and its target is any integration's text: only https becomes a link
function placeOf(job: Json, { host, project, pipeline }: JobOwner, isOptional: boolean): Pick<CiCheck, 'url' | 'gitlab' | 'runId'> {
  const webPath = nullableText(job, 'webPath');
  const link = (url: string | undefined): { url?: string } => (url === undefined ? {} : { url });
  if (job.kind === 'BRIDGE') {
    const child = childOf(job);
    if (child === undefined) return link(linkOf(host, webPath));
    const id = numberOf(child);
    return { ...link(linkOf(host, nullableText(child, 'path'))), gitlab: { project: fullPathOf(child), pipeline: id }, ...(isOptional && !canRetry(child) ? {} : { runId: id }) };
  }
  if (textOf(job, 'id').includes('/GenericCommitStatus/')) {
    const status = job.detailedStatus === null || job.detailedStatus === undefined ? {} : objectOf(job.detailedStatus, 'detailedStatus');
    const target = nullableText(status, 'detailsPath');
    return link(target?.startsWith('https://') === true ? target : linkOf(host, webPath));
  }
  return { ...link(linkOf(host, webPath)), gitlab: { project, pipeline, job: numberOf(job) }, ...(flagOf(job, 'retryable') ? { runId: pipeline } : {}) };
}

// Each time only while it means something: a queue's clock while the job is queued, a start once it ran (#598)
function timesOf(job: Json, status: string): Pick<CiCheck, 'at' | 'startedAt' | 'queuedAt'> {
  const [queuedAt, startedAt, at] = ['queuedAt', 'startedAt', 'finishedAt'].map((key) => nullableText(job, key));
  return {
    ...(at === null ? {} : { at }), ...(startedAt === null || NOT_STARTED.has(status) ? {} : { startedAt }),
    ...(queuedAt === null || !QUEUED.has(status) ? {} : { queuedAt }),
  };
}

// No clock on it: an earlier job or its own delay holds it, or it is a bridge whose child runs, which would time the whole child as one job
const isHeld = (job: Json, status: string): boolean => BLOCKED.has(status) || (status === 'RUNNING' && job.kind === 'BRIDGE' && childOf(job) !== undefined);

/** One job as a check; none for an optional manual job, which GitLab does not wait for. */
export function jobCheck(json: unknown, owner: JobOwner): CiCheck | undefined {
  const job = objectOf(json, 'job');
  const status = textOf(job, 'status');
  const isOptional = flagOf(job, 'allowFailure');
  if (status === 'MANUAL' && isOptional) return undefined;
  return {
    name: textOf(job, 'name'), pr: owner.url, state: STATES.get(status) ?? 'pending', ...(isHeld(job, status) ? { blocked: true as const } : {}),
    ...(status === 'SKIPPED' ? { skipped: true as const } : {}), ...(isOptional ? { optional: true as const } : {}), ...timesOf(job, status), ...placeOf(job, owner, isOptional),
  };
}

// One page of the answer: the project, the MR, its head and its pipeline with this page's jobs
interface CiPage { project: Json; mr: Json; head: string; pipeline?: Json; jobs: unknown[]; next?: string }

function pageOf(body: unknown, repository: string): CiPage {
  const project = projectOf(body, repository);
  const mr = objectOf(project.mergeRequest, 'mergeRequest');
  const head = textOf(mr, 'diffHeadSha'); // an MR with no diff has none, and no read
  if (mr.headPipeline === null) return { project, mr, head, jobs: [] };
  const pipeline = objectOf(mr.headPipeline, 'headPipeline');
  const jobs = objectOf(pipeline.jobs, 'jobs');
  const next = nextOf(jobs);
  return { project, mr, head, pipeline, jobs: nodesOf(jobs, 'jobs'), ...(next === undefined ? {} : { next }) };
}

// Every page of the jobs: the one left out could be the failed one, and a push between two pages would mix two pipelines
async function allJobs(read: (after: string | null) => Promise<CiPage>): Promise<CiPage> {
  const first = await read(null);
  let { jobs, next } = first;
  for (let count = 1; next !== undefined; count += 1) {
    if (count === PAGES_MAX) throw new Error(`more than ${PAGES_MAX} pages of jobs`);
    const page = await read(next);
    if (page.head !== first.head || page.pipeline?.id !== first.pipeline?.id) throw new Error('the pipeline changed while its jobs were read');
    jobs = [...jobs, ...page.jobs];
    next = page.next;
  }
  return { ...first, jobs };
}

// #11: whether the project runs no CI at all, so the MR has none to wait for. jobsEnabled also reads false to an account that may not see the
// jobs, so it counts only beside the right to push; else one pipeline in the project's past is enough to wait for the MR's
async function hasNoCi(api: Pick<GitlabApi, 'get'>, project: Json, repository: string): Promise<boolean> {
  if (project.jobsEnabled === false && flagOf(objectOf(project.userPermissions, 'userPermissions'), 'pushCode')) return true;
  const { body } = await api.get(`projects/${projectPath(repository)}/pipelines?per_page=1`);
  if (!Array.isArray(body)) throw new WireError('pipelines');
  return body.length === 0;
}

// The pipeline's checks, and whether the account may retry what failed. A failed pipeline with no job is one GitLab could not create (invalid
// YAML): one failed check, or the wait would hold as if no CI had answered
function checksOf(pipeline: Json, jobs: readonly unknown[], { url, link }: MrEntry): Pick<CiPrRead, 'checks' | 'canPush'> {
  const owner: JobOwner = { url, host: link.host, project: fullPathOf(pipeline), pipeline: numberOf(pipeline) };
  if (jobs.length === 0 && pipeline.status === 'FAILED') {
    const page = linkOf(link.host, nullableText(pipeline, 'path'));
    const gitlab = { project: owner.project, pipeline: owner.pipeline };
    return { checks: [{ name: 'pipeline', pr: url, state: 'failure', ...(page === undefined ? {} : { url: page }), gitlab }], canPush: canRetry(pipeline) };
  }
  const failed = jobs.map((value) => objectOf(value, 'job')).filter((job) => STATES.get(textOf(job, 'status')) === 'failure' && !flagOf(job, 'allowFailure'));
  const children = failed.map(childOf).filter((child): child is Json => child !== undefined);
  return { checks: jobs.flatMap((job) => jobCheck(job, owner) ?? []), canPush: [pipeline, ...children].every(canRetry) };
}

/** One MR's CI as the wait judges it: its head, its merge blocks and its pipeline's jobs. Any field of the wrong shape throws: never a guess. */
export async function readMrCi(api: Pick<GitlabApi, 'graphql' | 'get'>, entry: MrEntry): Promise<CiPrRead> {
  const { url, link: { repository, number } } = entry;
  const read = async (after: string | null): Promise<CiPage> =>
    pageOf((await api.graphql(GITLAB_MR_CI_QUERY, { fullPath: repository, iid: String(number), after })).body, repository);
  const { project, mr, head, pipeline, jobs } = await allJobs(read);
  // the two flags, not detailedMergeStatus, which names one reason only: a conflicting MR may answer NOT_APPROVED
  const merge: Pick<CiPrRead, 'base' | 'conflicting' | 'behind'> = {
    base: textOf(mr, 'targetBranch'), ...(flagOf(mr, 'conflicts') ? { conflicting: true as const } : {}), ...(flagOf(mr, 'shouldBeRebased') ? { behind: true as const } : {}),
  };
  if (pipeline !== undefined) {
    // Both: a fork's MR may run its pipeline in the MR's own project; a source project gone, or hidden, has no id
    const isFork = mr.sourceProjectId !== mr.targetProjectId || fullPathOf(pipeline).toLowerCase() !== repository.toLowerCase();
    return { url, head, ...merge, byJob: true, ...(isFork ? { fork: true as const } : {}), ...checksOf(pipeline, jobs, entry) };
  }
  return { url, head, ...merge, byJob: true, checks: [], ...((await hasNoCi(api, project, repository)) ? { noCi: true as const } : {}) };
}

/** Each MR's CI, as a wait's tick reads it. A failed MR is a line in `failures`, never an entry in `reads`. */
export const readMrsCi = (urls: readonly string[], access: GitlabCiAccess): Promise<MrReads<CiPrRead>> => eachMr(urls, access, readMrCi);

/** Retries the failed and canceled jobs of one pipeline. */
export async function retryPipeline(api: Pick<GitlabApi, 'post'>, project: string, pipeline: number): Promise<void> {
  await api.post(`projects/${projectPath(project)}/pipelines/${pipeline}/retry`, {});
}
