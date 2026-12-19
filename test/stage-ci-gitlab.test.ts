import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CiCheck, CiPrRead } from '../src/types.js';
import { check, effectOf, live, polled, pr, read } from './fixtures/stage-ci.js';

// A wait checking ci over a GitLab merge request (#790), through reduce: what it re-runs, what it holds for and when it passes.

const MR = 'https://gitlab.com/acme/app/-/merge_requests/3';
// A failed check of an MR (#790), in the pipeline `pipeline` of `project`, as its run to retry
const onGitlab = (name: string, pipeline: number, project = 'acme/app', url = MR): CiCheck => ({ name, pr: url, state: 'failure', runId: pipeline, gitlab: { project, pipeline, job: 1 } });
const mr = (checks: CiCheck[], extra: Partial<CiPrRead> = {}, url = MR): CiPrRead => ({ url, head: 'h1', byJob: true, checks, ...extra });

test('two failed jobs of one GitLab pipeline ask one re-run, a failed bridge another in its child\'s project, and equal ids on two hosts two (#790)', () => {
  const runsOf = (...prs: CiPrRead[]) => effectOf(read(polled({ rerunOnce: true }).state, prs).effects, 'ciRerun')?.runs;
  const own = { host: 'gitlab.com', repo: 'acme/app', runId: 900 };
  assert.deepEqual(runsOf(mr([onGitlab('build', 900), onGitlab('test', 900), onGitlab('deploy', 950, 'acme/infra')])), [own, { host: 'gitlab.com', repo: 'acme/infra', runId: 950 }]);
  const other = 'https://git.example.com/acme/app/-/merge_requests/3';
  assert.deepEqual(runsOf(mr([onGitlab('build', 900)]), mr([onGitlab('build', 900, 'acme/app', other)], {}, other)), [own, { ...own, host: 'git.example.com' }]);
});

test('a named job skipped behind a failed one re-runs that one\'s pipeline, and the old failure read again holds the wait (#790)', () => {
  const s = polled({ ciChecks: 'list', checks: ['e2e'], rerunOnce: true }).state;
  const failed = mr([{ ...check('e2e', 'success'), pr: MR, skipped: true }, onGitlab('build', 900)]);
  const asked = read(s, [failed]);
  assert.deepEqual(effectOf(asked.effects, 'ciRerun')?.runs.map((r) => r.runId), [900]);
  const again = read(asked.state, [failed]);
  assert.deepEqual([again.effects, live(again.state)?.ci?.collecting], [[], undefined]);
});

test('a failed external status beside a failed job cannot be re-run: the logs are fetched; without the right to retry the wait holds (#790)', () => {
  const s = polled({ rerunOnce: true }).state;
  const { effects } = read(s, [mr([onGitlab('build', 900), { name: 'jenkins', pr: MR, state: 'failure' }])]);
  assert.deepEqual([effectOf(effects, 'ciRerun'), effectOf(effects, 'ciCollect')?.failed.length], [undefined, 2]);
  assert.equal(live(read(s, [mr([onGitlab('build', 900)], { canPush: false })]).state)?.ci?.noRerun, true);
});

test('a fork\'s pipeline is never re-run on its own: the author\'s jobs would run as the user; the logs are fetched (#790)', () => {
  const { effects } = read(polled({ rerunOnce: true }).state, [mr([onGitlab('build', 900, 'someone/app')], { fork: true })]);
  assert.deepEqual([effectOf(effects, 'ciRerun'), effectOf(effects, 'ciCollect')?.failed.length], [undefined, 1]);
});

test('a GitHub PR and a GitLab MR pass the wait only when both pass (#790)', () => {
  const ok = { name: 'build', pr: MR, state: 'success' as const };
  const s = polled().state;
  assert.equal(read(s, [pr([check('build', 'success')]), mr([{ ...ok, state: 'pending' }])]).state.tasks[0].stage, 'ci');
  assert.equal(read(s, [pr([check('build', 'pending')]), mr([ok])]).state.tasks[0].stage, 'ci');
  assert.equal(read(s, [pr([check('build', 'success')]), mr([ok])]).state.tasks[0].stage, 'review');
});
