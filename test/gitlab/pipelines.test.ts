import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type GitlabApi, GitlabHttpError } from '../../src/gitlab/api.js';
import { readMrsCi, retryPipeline } from '../../src/gitlab/pipelines.js';
import type { CiCheck, CiPrRead } from '../../src/types.js';
import { bridge, commitStatus, GL_MR as MR, job, mrCi, pipeline } from '../fixtures/gitlab-ci.js';

// An MR's CI (#790): what each job, pipeline and merge flag GitLab answers means, and what a failed read costs.

const T = (minute: string): string => `2026-12-19T10:${minute}:00Z`;

// A GitLab answering its queries in order and every REST read with `rest` (an Error is thrown)
function fake(answers: unknown[], rest: unknown = new Error('no REST read expected')): { api: Pick<GitlabApi, 'graphql' | 'get'>; asked: unknown[]; gets: string[] } {
  const queue = [...answers];
  const asked: unknown[] = [];
  const gets: string[] = [];
  return {
    asked, gets,
    api: {
      graphql: async (_query, variables) => { asked.push(variables); return { body: queue.shift() }; },
      get: async (path) => { gets.push(path); if (rest instanceof Error) throw rest; return { body: rest }; },
    },
  };
}
const readAll = (answers: unknown[], rest?: unknown) => readMrsCi([MR], async () => fake(answers, rest).api);
async function readOne(answer: unknown, rest?: unknown): Promise<CiPrRead> {
  const { reads, failures } = await readAll([answer], rest);
  assert.deepEqual(failures, []);
  return reads[0];
}
const checksOf = async (...jobs: unknown[]): Promise<CiCheck[]> => (await readOne(mrCi(pipeline(jobs)))).checks;
const failureOf = async (answers: unknown[], rest?: unknown): Promise<string> => {
  const { reads, failures } = await readAll(answers, rest);
  assert.deepEqual([reads, failures.length], [[], 1]);
  return failures[0];
};

test('each job status reads as its check: an optional manual job is dropped, one behind an earlier stage is blocked, an unknown one is pending (#790)', async () => {
  const cases: [string, Partial<CiCheck>][] = [
    ['SUCCESS', { state: 'success' }], ['SKIPPED', { state: 'success' }], ['FAILED', { state: 'failure' }], ['CANCELED', { state: 'failure' }], ['MANUAL', { state: 'pending' }],
    ['CREATED', { state: 'pending', blocked: true }], ['SCHEDULED', { state: 'pending', blocked: true }], ['PENDING', { state: 'pending' }], ['RUNNING', { state: 'pending' }],
    ['A_STATUS_TO_COME', { state: 'pending' }],
  ];
  for (const [status, expected] of cases) {
    const [check] = await checksOf(job(1, 'build', status));
    assert.deepEqual({ state: check.state, ...(check.blocked ? { blocked: true } : {}) }, expected, status);
  }
  assert.deepEqual(await checksOf(job(1, 'deploy', 'MANUAL', { allowFailure: true })), []);
  assert.deepEqual((await checksOf(job(1, 'lint', 'FAILED', { allowFailure: true }))).map((c) => [c.state, c.optional]), [['failure', true]]);
});

test('a build carries its link, its log\'s place and the pipeline a re-run retries; its times are the queue\'s only while queued (#790)', async () => {
  const at = { queuedAt: T('00'), startedAt: T('01'), finishedAt: T('02') };
  const [failed, queued, running, blocked] = await checksOf(
    job(1, 'build', 'FAILED', at), job(2, 'test', 'PENDING', { queuedAt: T('00') }), job(3, 'lint', 'RUNNING', { ...at, finishedAt: null }), job(4, 'e2e', 'CREATED', { queuedAt: T('00') }),
  );
  assert.deepEqual(failed, {
    name: 'build', pr: MR, state: 'failure', at: T('02'), startedAt: T('01'), url: 'https://gitlab.com/acme/app/-/jobs/1', gitlab: { project: 'acme/app', pipeline: 900, job: 1 }, runId: 900,
  });
  assert.deepEqual([queued.queuedAt, queued.startedAt, running.queuedAt, running.startedAt, blocked.queuedAt], [T('00'), undefined, undefined, T('01'), undefined]);
  assert.equal((await checksOf(job(1, 'build', 'FAILED', { retryable: false })))[0].runId, undefined);
});

test('an external commit status links its https target, its GitLab page for any other, and has no log and no re-run (#790)', async () => {
  const [https, http] = await checksOf(commitStatus(5, 'jenkins', 'FAILED', 'https://ci.example.com/job/1'), commitStatus(6, 'old', 'SUCCESS', 'http://ci.example.com/job/2'));
  assert.deepEqual(https, { name: 'jenkins', pr: MR, state: 'failure', url: 'https://ci.example.com/job/1' });
  assert.equal(http.url, 'https://gitlab.com/acme/app/-/jobs/6');
});

test('a bridge stands for its child pipeline: its link, its project and its id; with no child it has neither a log nor a re-run (#790)', async () => {
  const [child, none] = await checksOf(bridge(7, 'deploy', 'FAILED', 950), bridge(8, 'later', 'CREATED', null));
  assert.deepEqual(child, {
    name: 'deploy', pr: MR, state: 'failure', url: 'https://gitlab.com/acme/infra/-/pipelines/950', gitlab: { project: 'acme/infra', pipeline: 950 }, runId: 950,
  });
  assert.deepEqual(none, { name: 'later', pr: MR, state: 'pending', blocked: true });
});

test('a job GitLab skipped is a success that says it did not run (#790)', async () => {
  const [skipped, ran] = await checksOf(job(1, 'e2e', 'SKIPPED'), job(2, 'build', 'SUCCESS'));
  assert.deepEqual([skipped.state, skipped.skipped, ran.skipped], ['success', true, undefined]);
});

test('a bridge whose child runs has no clock: its own start would time the whole child as one job (#790)', async () => {
  const [running, done, starting] = await checksOf(
    bridge(7, 'deploy', 'RUNNING', 950, { startedAt: T('01') }), bridge(8, 'docs', 'SUCCESS', 951), bridge(9, 'later', 'RUNNING', null, { startedAt: T('01') }),
  );
  assert.deepEqual([running.state, running.startedAt, running.blocked, done.blocked, starting.blocked], ['pending', T('01'), true, undefined, undefined]);
});

test('a path that is not one on the MR\'s host gives no link (#790)', async () => {
  for (const webPath of ['//other.example/x', 'https://other.example/x', 'jobs/1', null]) assert.equal((await checksOf(job(1, 'build', 'SUCCESS', { webPath })))[0].url, undefined, String(webPath));
});

test('the MR is asked for by its path and iid, every page of jobs; a page of another pipeline or head, and a listing without end, fail the read (#790)', async () => {
  const pages = [mrCi(pipeline([job(1, 'build', 'SUCCESS')], {}, 'c1')), mrCi(pipeline([job(2, 'test', 'FAILED')]))];
  const { api, asked } = fake(pages);
  const { reads } = await readMrsCi([MR], async () => api);
  assert.deepEqual(reads[0].checks.map((c) => [c.name, c.state]), [['build', 'success'], ['test', 'failure']]);
  assert.deepEqual(asked, [{ fullPath: 'acme/app', iid: '4', after: null }, { fullPath: 'acme/app', iid: '4', after: 'c1' }]);
  const moved = /the pipeline changed while its jobs were read/;
  assert.match(await failureOf([pages[0], mrCi(pipeline([], { id: 'gid://gitlab/Ci::Pipeline/901' }))]), moved);
  assert.match(await failureOf([pages[0], mrCi(pipeline([]), { diffHeadSha: 'h2' })]), moved);
  assert.match(await failureOf(Array(60).fill(pages[0])), /more than 50 pages of jobs/);
});

test('the read carries the head, the base and the merge blocks, from GitLab\'s own flags (#790)', async () => {
  const plain = await readOne(mrCi(pipeline([])));
  assert.deepEqual(plain, { url: MR, head: 'h1', base: 'main', byJob: true, checks: [], canPush: true });
  const blocked = await readOne(mrCi(pipeline([]), { conflicts: true, shouldBeRebased: true }));
  assert.deepEqual([blocked.conflicting, blocked.behind], [true, true]);
});

test('canPush is the right to retry the pipeline and the child of every failed bridge that counts; an allowed one it may not retry has no re-run instead (#790)', async () => {
  const no = { userPermissions: { updatePipeline: false } };
  const refused = (status: string, extra: Record<string, unknown> = {}) => bridge(7, 'deploy', status, 950, { ...extra, downstreamPipeline: { id: 'gid://gitlab/Ci::Pipeline/950', path: '/acme/infra/-/pipelines/950', project: { fullPath: 'acme/infra' }, ...no } });
  assert.equal((await readOne(mrCi(pipeline([], no)))).canPush, false);
  assert.equal((await readOne(mrCi(pipeline([refused('FAILED')])))).canPush, false);
  assert.equal((await readOne(mrCi(pipeline([refused('SUCCESS')])))).canPush, true);
  const allowed = await readOne(mrCi(pipeline([refused('FAILED', { allowFailure: true }), job(1, 'build', 'FAILED')])));
  assert.deepEqual([allowed.canPush, allowed.checks.map((c) => c.runId)], [true, [undefined, 900]]);
});

test('an MR from another project, or whose pipeline runs in one, is a fork\'s (#790)', async () => {
  assert.equal((await readOne(mrCi(pipeline([], { project: { fullPath: 'someone/app' } })))).fork, true);
  assert.equal((await readOne(mrCi(pipeline([], { project: { fullPath: 'Acme/App' } })))).fork, undefined, 'a path\'s case says nothing');
  for (const sourceProjectId of [2, null]) {
    assert.equal((await readOne(mrCi(pipeline([]), { sourceProjectId }))).fork, true, 'a fork\'s MR may run its pipeline in the MR\'s own project');
  }
});

test('a failed pipeline with no job is one failed check; a skipped or a pending one with none has no check (#790)', async () => {
  const { checks } = await readOne(mrCi(pipeline([], { status: 'FAILED' })));
  assert.deepEqual(checks, [{ name: 'pipeline', pr: MR, state: 'failure', url: 'https://gitlab.com/acme/app/-/pipelines/900', gitlab: { project: 'acme/app', pipeline: 900 } }]);
  for (const status of ['SKIPPED', 'PENDING']) assert.deepEqual((await readOne(mrCi(pipeline([], { status })))).checks, [], status);
});

test('with no pipeline the project runs no CI when its CI is off to an account that pushes, or it never had a pipeline; a refusal is a failure, never that (#790, #11)', async () => {
  const off = { jobsEnabled: false };
  assert.deepEqual(await readOne(mrCi(null, {}, off)), { url: MR, head: 'h1', base: 'main', byJob: true, checks: [], noCi: true });
  assert.equal((await readOne(mrCi(null), [])).noCi, true);
  assert.equal((await readOne(mrCi(null), [{ id: 1 }])).noCi, undefined);
  assert.equal((await readOne(mrCi(null, {}, { ...off, userPermissions: { pushCode: false } }), [{ id: 1 }])).noCi, undefined, 'the flag also hides the jobs from a guest');
  assert.equal(await failureOf([mrCi(null)], new GitlabHttpError(403)), 'gitlab.com #4: gitlab api: HTTP 403');
  assert.match(await failureOf([mrCi(null)], { id: 1 }), /unexpected pipelines/);
});

test('a project or an MR that is not there, an MR with no head and an answer of the wrong shape each fail with no read (#790)', async () => {
  const bad = [
    { data: { project: null } }, { data: { project: { mergeRequest: null } } }, mrCi(pipeline([]), { diffHeadSha: null }), mrCi(pipeline([]), { conflicts: 'no' }),
    mrCi(pipeline([job(1, 'build', 'SUCCESS', { allowFailure: null })])), mrCi(pipeline([job(1, 'build', 'SUCCESS', { id: 'x' })])), mrCi(pipeline([null])), mrCi({ id: 'x' }),
  ];
  for (const answer of bad) assert.match(await failureOf([answer]), /^gitlab\.com #4: /, JSON.stringify(answer));
});

test('a host with no account fails once for its MRs (#790)', async () => {
  assert.deepEqual(await readMrsCi([MR, MR.replace('/4', '/5')], async () => undefined), { reads: [], failures: ['gitlab.com: no account'] });
});

test('a retry posts to the pipeline of the project it is given (#790)', async () => {
  const posts: unknown[] = [];
  await retryPipeline({ post: async (path, body) => { posts.push([path, body]); return { body: {} }; } }, 'acme/infra', 950);
  assert.deepEqual(posts, [['projects/acme%2Finfra/pipelines/950/retry', {}]]);
});
