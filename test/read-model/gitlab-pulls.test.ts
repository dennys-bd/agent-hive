import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ReadModel } from '../../src/read-model/db.js';
import { type GitlabSync, syncGitlabRepository } from '../../src/read-model/gitlab-round.js';
import { RECONCILE_EVERY_MS } from '../../src/read-model/reconcile.js';
import { PartialSyncError } from '../../src/read-model/sync.js';
import { SourceRateLimitError } from '../../src/source-errors.js';
import { job, mrCi, pipeline } from '../fixtures/gitlab-ci.js';
import {
  fakeGitlab, type GitlabCiAnswers, GL_HEAD, GL_HOST, GL_REPO, GL_SOURCE, mrId, mrIdsPage, mrNode, mrPage, mrPollAnswer, NOW, T1, T2, tempModel,
} from './fixtures.js';

// The round's poll of the open MRs (#790): the list's mark moves with the pipeline though the MR's updatedAt does not, and an opened page's jobs
// are read again only when they can have changed.

const quiet = { debug: (): void => undefined, error: (): void => undefined };
const OTHER_HEAD = 'c'.repeat(40);
const polled = (iid: number, status: string | null, head = GL_HEAD): unknown =>
  ({ id: mrId(iid), iid: String(iid), diffHeadSha: head, detailedMergeStatus: 'MERGEABLE', headPipeline: status === null ? null : { status } });
const jobsOf = (status: string): unknown => mrCi(pipeline([job(1, 'build', status)]));

function round(db: ReadModel, ci: GitlabCiAnswers, listing: unknown[] = [mrPage([])], isStopped = (): boolean => false) {
  const fake = fakeGitlab(listing, {}, ci);
  const sync: GitlabSync = { db, api: fake.api, source: GL_SOURCE, host: GL_HOST, now: NOW, isStopped, log: quiet };
  return { ...fake, run: () => syncGitlabRepository(sync, GL_REPO) };
}
// A model after its first round: these MRs open, their pipelines as given
async function modelOf(db: ReadModel, ...statuses: string[]): Promise<void> {
  await round(db, {}, [mrPage(statuses.map((status, i) => mrNode(i + 1, T1, { headPipeline: { status } })))]).run();
}
// The MR's page was read once: its branch and one job are stored
function opened(db: ReadModel, iid: number, state: 'success' | 'pending'): void {
  const key = { source: GL_SOURCE, nodeId: mrId(iid), repository: GL_REPO, number: iid };
  db.setPullPage(key, { headRef: 'feature', baseRef: 'main', headOwner: 'bob', baseOwner: 'acme', commits: 1, additions: 1, deletions: 0, requested: [] });
  db.setPullChecks(key, [{ name: 'build', state, url: null, startedAt: null, at: null }]);
}
const marks = (db: ReadModel): unknown[] => db.openPulls(GL_SOURCE, GL_REPO).map((pull) => pull.checks);
const jobsStored = (db: ReadModel, iid: number): string[] | undefined => db.prPage(GL_SOURCE, GL_REPO, iid)?.checks.map((check) => check.state);

test('a pipeline that ends moves the list\'s mark though its MR did not change; no page was read, so no job is (#790)', async (t) => {
  const db = await tempModel(t);
  await modelOf(db, 'RUNNING', 'SUCCESS');
  assert.deepEqual(marks(db), ['pending', 'success']);
  const ended = round(db, { polls: [mrPollAnswer([polled(1, 'FAILED'), polled(2, 'SUCCESS')])] });
  assert.deepEqual(await ended.run(), { kinds: ['pulls'], requests: { 200: 2, 304: 0 } });
  assert.deepEqual([ended.polls.map((c) => c.variables), ended.jobReads], [[{ fullPath: GL_REPO, iids: ['1', '2'] }], []]);
  assert.deepEqual(marks(db), ['failure', 'success']);
  assert.deepEqual((await round(db, { polls: [mrPollAnswer([polled(1, 'FAILED'), polled(2, 'SUCCESS')])] }).run()).kinds, [], 'a quiet round names nothing');
});

test('an opened page\'s jobs are read again while its pipeline runs, when it ended and when the head moved, never once it rests (#790)', async (t) => {
  const db = await tempModel(t);
  await modelOf(db, 'RUNNING');
  opened(db, 1, 'pending');
  const reads = async (status: string, jobs: string, head?: string): Promise<[number, string[] | undefined]> => {
    const { run, jobReads } = round(db, { polls: [mrPollAnswer([polled(1, status, head)])], jobs: [jobsOf(jobs)] });
    await run();
    return [jobReads.length, jobsStored(db, 1)];
  };
  assert.deepEqual(await reads('RUNNING', 'RUNNING'), [1, ['pending']]);
  assert.deepEqual(await reads('SUCCESS', 'SUCCESS'), [1, ['success']]);
  assert.deepEqual(await reads('SUCCESS', 'FAILED'), [0, ['success']]);
  assert.deepEqual(await reads('SUCCESS', 'FAILED', OTHER_HEAD), [1, ['failure']]);
});

test('an MR the listing brings with its pipeline already ended still gets its jobs read (#790)', async (t) => {
  const db = await tempModel(t);
  await modelOf(db, 'RUNNING');
  opened(db, 1, 'pending');
  const { run, jobReads } = round(db, { polls: [mrPollAnswer([polled(1, 'SUCCESS')])], jobs: [jobsOf('SUCCESS')] }, [mrPage([mrNode(1, T2, { headPipeline: { status: 'SUCCESS' } })])]);
  await run();
  assert.deepEqual([jobReads.length, jobsStored(db, 1), marks(db)], [1, ['success'], ['success']]);
});

test('a failed job read stores neither the jobs nor the mark, costs that MR alone, is reported after the id listing ran, and is tried again (#790)', async (t) => {
  const db = await tempModel(t);
  await modelOf(db, 'RUNNING', 'RUNNING');
  opened(db, 1, 'pending');
  db.setScope(GL_SOURCE, GL_REPO, 'reconcile', { cursor: null, etag: null, syncedAt: new Date(NOW().getTime() - RECONCILE_EVERY_MS - 1000).toISOString() });
  const answer = mrPollAnswer([polled(1, 'SUCCESS'), polled(2, 'SUCCESS')]);
  const failing = round(db, { polls: [answer], jobs: [new Error('gitlab api: HTTP 502')] }, [mrPage([]), mrIdsPage([mrId(1), mrId(2)])]);
  const err = await failing.run().then(() => undefined, (e: unknown) => e);
  assert.ok(err instanceof PartialSyncError, String(err));
  assert.deepEqual([err.message, err.report.kinds, marks(db), jobsStored(db, 1)], ['gitlab api: HTTP 502', ['pulls'], ['pending', 'success'], ['pending']]);
  assert.equal(failing.calls.length, 2, 'the id listing still ran');
  await round(db, { polls: [answer], jobs: [jobsOf('SUCCESS')] }).run();
  assert.deepEqual([marks(db), jobsStored(db, 1)], [['success', 'success'], ['success']]);
});

test('the poll asks 100 MRs a query; a rate limit ends it and leaves the rest as they were, and a stop asks nothing (#790)', async (t) => {
  const db = await tempModel(t);
  await modelOf(db, ...Array.from({ length: 101 }, () => 'RUNNING'));
  const both = round(db, { polls: [mrPollAnswer([polled(1, 'SUCCESS')]), mrPollAnswer([polled(101, 'SUCCESS')])] });
  await both.run();
  assert.deepEqual(both.polls.map((c) => (c.variables.iids as string[]).length), [100, 1]);
  assert.deepEqual([marks(db)[0], marks(db)[1], marks(db)[100]], ['success', 'pending', 'success'], 'an MR the answer lacks keeps its row');
  const limited = round(db, { polls: [new SourceRateLimitError('2026-10-12T13:00:00.000Z')] });
  await assert.rejects(limited.run(), SourceRateLimitError);
  assert.equal(limited.polls.length, 1);
  let checks = 0;
  const stopped = round(db, {}, [mrPage([])], () => { checks += 1; return checks > 1; }); // not before the listing, then before the poll
  await assert.rejects(stopped.run(), /stopped/);
  assert.deepEqual([stopped.calls.length, stopped.polls.length], [1, 0]);
});
