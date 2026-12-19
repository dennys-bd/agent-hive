// The failed jobs' logs of a GitLab merge request (#790), as the wait's output shows them: a job's trace, a failed child pipeline's own failed
// jobs one level down, and GitLab's words on a pipeline it could not create.
import { headerOf, linesOf, LOG_LINES, type LogBlock, logBlock } from '../ci-output.js';
import { cleanName } from '../ci-checks.js';
import { nextOf, nodesOf, projectOf } from '../read-model/gitlab-normalize.js';
import { nullableText, objectOf } from '../read-model/normalize.js';
import { parsePrLink } from '../repo-host.js';
import type { CiCheck } from '../types.js';
import { type GitlabApi, projectPath } from './api.js';
import { JOB_FIELDS, jobCheck } from './pipelines.js';

type Api = Pick<GitlabApi, 'graphql' | 'text'>;

const CHILD_JOBS_MAX = 10; // of one child pipeline: the output is shared between every block
// GitLab's markers of a collapsible section, at the start of a line or after its timestamp: `section_start:1560896352:name[collapsed=true]\r`
const SECTION = /section_(?:start|end):\d+:[\w.-]+(?:\[[^\]\r\n]*\])?\r?/g;

export const GITLAB_PIPELINE_FAILURES_QUERY = `query($fullPath: ID!, $id: CiPipelineID!) {
  project(fullPath: $fullPath) {
    pipeline(id: $id) {
      yamlErrorMessages
      jobs(retried: false, statuses: [FAILED, CANCELED], first: 100) {
        pageInfo { hasNextPage endCursor }
        nodes {
            ${JOB_FIELDS}
        }
      }
    }
  }
}`;

async function traceOf(api: Api, project: string, job: number): Promise<string> {
  const trace = await api.text(`projects/${projectPath(project)}/jobs/${job}/trace`);
  return linesOf(trace.replace(SECTION, '')).slice(-LOG_LINES).join('\n');
}

// What one pipeline says of its failure: GitLab's words on an invalid file, and its failed jobs that count
interface Failures { yaml: string; jobs: CiCheck[]; hasMore: boolean }

async function failuresOf(api: Api, check: CiCheck, { project, pipeline }: { project: string; pipeline: number }): Promise<Failures> {
  const { body } = await api.graphql(GITLAB_PIPELINE_FAILURES_QUERY, { fullPath: project, id: `gid://gitlab/Ci::Pipeline/${pipeline}` });
  const answer = objectOf(projectOf(body, project).pipeline, 'pipeline');
  const connection = objectOf(answer.jobs, 'jobs');
  const owner = { url: check.pr, host: parsePrLink(check.pr)?.host ?? '', project, pipeline };
  const jobs = nodesOf(connection, 'jobs').flatMap((job) => jobCheck(job, owner) ?? []).filter((job) => job.optional !== true);
  return { yaml: linesOf(nullableText(answer, 'yamlErrorMessages') ?? '').join('\n'), jobs, hasMore: nextOf(connection) !== undefined };
}

// The bridge, then its child's failed jobs: one level, so a bridge in the child is its header and its link alone
async function childBlocks(api: Api, check: CiCheck, place: { project: string; pipeline: number }): Promise<LogBlock[]> {
  const { yaml, jobs, hasMore } = await failuresOf(api, check, place);
  const shown = await Promise.all(jobs.slice(0, CHILD_JOBS_MAX).map((child) => {
    const job = child.gitlab?.job;
    return logBlock(headerOf({ ...child, name: `${check.name} › ${child.name}` }), async () => (job === undefined ? '' : traceOf(api, place.project, job)));
  }));
  const rest = Math.max(0, jobs.length - CHILD_JOBS_MAX);
  const more = rest > 0 || hasMore ? [{ header: cleanName(`${rest}${hasMore ? '+' : ''} more failed jobs in ${check.name}`), body: '' }] : [];
  return [{ header: headerOf(check), body: yaml }, ...shown, ...more];
}

/** A failed check's blocks: an external status is its header alone, a job its trace's tail, a bridge its child's failed jobs, and the pipeline
 * check (the one with a place and nothing to re-run) GitLab's words. A read that fails throws; one of a child's jobs says so in its own block. */
export async function gitlabLogBlocks(api: Api, check: CiCheck): Promise<LogBlock[]> {
  const { gitlab } = check;
  const header = headerOf(check);
  if (gitlab === undefined) return [{ header, body: '' }];
  if (gitlab.job !== undefined) return [{ header, body: await traceOf(api, gitlab.project, gitlab.job) }];
  if (check.runId === undefined) return [{ header, body: (await failuresOf(api, check, gitlab)).yaml }];
  return childBlocks(api, check, gitlab);
}
