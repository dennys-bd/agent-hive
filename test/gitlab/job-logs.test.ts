import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LINE_MAX, LOG_LINES } from '../../src/ci-output.js';
import { GitlabHttpError } from '../../src/gitlab/api.js';
import { gitlabLogBlocks } from '../../src/gitlab/job-logs.js';
import type { CiCheck } from '../../src/types.js';
import { fakeGitlabApi } from '../fake-gitlab.js';
import { bridge, GL_MR as MR, job } from '../fixtures/gitlab-ci.js';

// The output's blocks of an MR's failed checks (#790): a trace's tail, a child pipeline's failed jobs, GitLab's words on an invalid file.

const ESC = String.fromCharCode(27);
const trace = (n: number, project = 'acme%2Fapp'): string => `TEXT projects/${project}/jobs/${n}/trace`;
const BUILD: CiCheck = { name: 'build', pr: MR, state: 'failure', url: 'https://gitlab.com/acme/app/-/jobs/1', gitlab: { project: 'acme/app', pipeline: 900, job: 1 }, runId: 900 };
const DEPLOY: CiCheck = { name: 'deploy', pr: MR, state: 'failure', url: 'https://gitlab.com/acme/infra/-/pipelines/950', gitlab: { project: 'acme/infra', pipeline: 950 }, runId: 950 };
const failures = (jobs: unknown[], yamlErrorMessages: string | null = null, hasNextPage = false): unknown =>
  ({ data: { project: { pipeline: { yamlErrorMessages, jobs: { pageInfo: { hasNextPage, endCursor: hasNextPage ? 'c1' : null }, nodes: jobs } } } } });
const failedJobs = (count: number): unknown[] => Array.from({ length: count }, (_, i) => job(i + 1, `job ${i + 1}`, 'FAILED'));
const traces = (count: number): Record<string, string> => Object.fromEntries(Array.from({ length: count }, (_, i) => [trace(i + 1, 'acme%2Finfra'), `log ${i + 1}`]));

test('a job is its header and its trace\'s last lines, with no section marker, colour or control character (#790)', async () => {
  const marker = (edge: string, name: string): string => `${ESC}[0Ksection_${edge}:1560896352:${name}\r${ESC}[0K`;
  const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n');
  const text = `${lines}\n${marker('start', 'script[collapsed=true]')}${ESC}[32;1m$ pnpm test${ESC}[0;m\nboom\u0007\r\n2026-12-19T10:00:00Z 00O ${marker('end', 'script')}\n\n`;
  const { api, calls } = fakeGitlabApi({ [trace(1)]: text });
  const [block, ...others] = await gitlabLogBlocks(api, BUILD);
  assert.deepEqual([others, calls.length, block.header], [[], 1, 'build · #4 · https://gitlab.com/acme/app/-/jobs/1']);
  const shown = block.body.split('\n');
  assert.deepEqual([shown.length, shown.slice(-4)], [LOG_LINES, ['line 99', '$ pnpm test', 'boom', '2026-12-19T10:00:00Z 00O ']]);
});

test('a log made to hang the cleaning costs no time: a line is cut before anything reads it (#790)', async () => {
  const half = 128 * 1024;
  const { api } = fakeGitlabApi({ [trace(1)]: `${ESC}${';?'.repeat(half)}\n${'section_end:1:a['.repeat(half / 8)}\nboom` });
  const started = performance.now();
  const [block] = await gitlabLogBlocks(api, BUILD);
  assert.ok(performance.now() - started < 2_000, 'uncut it takes minutes');
  assert.deepEqual([block.body.split('\n').at(-1), block.body.split('\n').every((line) => line.length <= LINE_MAX)], ['boom', true]);
});

test('an external status is its header alone, with no call (#790)', async () => {
  const { api, calls } = fakeGitlabApi({});
  assert.deepEqual(await gitlabLogBlocks(api, { name: 'jenkins', pr: MR, state: 'failure', url: 'https://ci.example.com/job/1' }), [{ header: 'jenkins · #4 · https://ci.example.com/job/1', body: '' }]);
  assert.deepEqual(calls, []);
});

test('a failed child pipeline is the bridge, then its failed jobs in its own project, never an allowed one; a bridge in it is its header (#790)', async () => {
  const jobs = [job(1, 'apply', 'FAILED'), job(2, 'lint', 'FAILED', { allowFailure: true }), bridge(3, 'nested', 'FAILED', 960), job(4, 'plan', 'CANCELED')];
  const { api, calls } = fakeGitlabApi({ 'POST graphql': failures(jobs), [trace(1, 'acme%2Finfra')]: 'boom', [trace(4, 'acme%2Finfra')]: new GitlabHttpError(404) });
  assert.deepEqual(await gitlabLogBlocks(api, DEPLOY), [
    { header: 'deploy · #4 · https://gitlab.com/acme/infra/-/pipelines/950', body: '' },
    { header: 'deploy › apply · #4 · https://gitlab.com/acme/app/-/jobs/1', body: 'boom' },
    { header: 'deploy › nested · #4 · https://gitlab.com/acme/infra/-/pipelines/960', body: '' },
    { header: 'deploy › plan · #4 · https://gitlab.com/acme/app/-/jobs/4', body: 'log unavailable: gitlab api: HTTP 404' },
  ]);
  assert.deepEqual(calls[0].body, { fullPath: 'acme/infra', id: 'gid://gitlab/Ci::Pipeline/950' });
});

test('a child the account may not retry still lists its failed jobs (#790)', async () => {
  const { runId: _runId, ...noRetry } = DEPLOY;
  const { api } = fakeGitlabApi({ 'POST graphql': failures([job(1, 'apply', 'FAILED')]), 'TEXT projects/acme%2Finfra/jobs/1/trace': 'boom' });
  assert.deepEqual((await gitlabLogBlocks(api, noRetry)).map((b) => b.body), ['', 'boom']);
});

test('a child lists ten failed jobs at most and counts the rest, with a + when GitLab has more pages (#790)', async () => {
  for (const [hasNextPage, last] of [[false, '2 more failed jobs in deploy'], [true, '2+ more failed jobs in deploy']] as const) {
    const { api } = fakeGitlabApi({ 'POST graphql': failures(failedJobs(12), null, hasNextPage), ...traces(10) });
    const blocks = await gitlabLogBlocks(api, DEPLOY);
    assert.deepEqual([blocks.length, blocks.at(-1)], [12, { header: last, body: '' }]);
  }
  const { api } = fakeGitlabApi({ 'POST graphql': failures(failedJobs(10)), ...traces(10) });
  assert.equal((await gitlabLogBlocks(api, DEPLOY)).length, 11, 'nothing left to count');
});

test('a pipeline GitLab could not create is its header and GitLab\'s words; a child\'s are under its bridge (#790)', async () => {
  const { api } = fakeGitlabApi({ 'POST graphql': failures([], 'jobs:build config\u0007 is invalid') });
  const { runId: _runId, ...pipelineCheck } = { ...DEPLOY, name: 'pipeline' };
  assert.deepEqual((await gitlabLogBlocks(api, pipelineCheck)).map((b) => b.body), ['jobs:build config is invalid']);
  assert.deepEqual((await gitlabLogBlocks(api, DEPLOY)).map((b) => b.body), ['jobs:build config is invalid']);
});

test('a read that fails throws for the caller to say (#790)', async () => {
  await assert.rejects(gitlabLogBlocks(fakeGitlabApi({ [trace(1)]: new GitlabHttpError(403) }).api, BUILD), /HTTP 403/);
  await assert.rejects(gitlabLogBlocks(fakeGitlabApi({ 'POST graphql': { data: { project: { pipeline: null } } } }).api, DEPLOY), /unexpected pipeline/);
});
