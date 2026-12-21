import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import type { GitlabReadAccess } from '../../src/read-model/access.js';
import type { ReadModel } from '../../src/read-model/db.js';
import { createReadModelLoop, type ReadModelLoop } from '../../src/read-model/loop.js';
import { sourceOf } from '../../src/read-model/rows.js';
import { closesPath, deferred, fakeGitlab, GL_HOST, GL_PROJECT_PATH, GL_REPO, GL_SETTINGS, GL_SOURCE, mrDetailNode, mrPageAnswer, NOW, T2, tempModel } from './fixtures.js';

const quiet = { error: (): void => undefined, warn: (): void => undefined, debug: (): void => undefined };
const REST: Record<string, unknown> = { [GL_PROJECT_PATH]: GL_SETTINGS, [closesPath(7)]: [] };
const OTHER_HOST = 'git.example.com';

// A loop with no GitHub login, no repository and no Jira source: only the GitLab refetch reads, through `access`
function loopOn(db: ReadModel, access: (host: string) => Promise<GitlabReadAccess | undefined>): ReadModelLoop {
  return createReadModelLoop({
    db, access: async () => undefined, repositories: async () => [], gitlabRepositories: async () => [], jiraSources: async () => [], clickupSources: async () => [],
    notify: () => undefined, log: quiet, now: NOW, reportRetry: async () => undefined, gitlab: { access },
  });
}

test('a GitLab page refetch shares one read in flight, reads nothing again within REFETCH_COOLDOWN_MS unless asked again, and is keyed by its host (#1056)', async (t) => {
  const db = await tempModel(t);
  const page = mrPageAnswer(mrDetailNode(7, T2));
  const main = fakeGitlab([page, page], REST);
  const other = fakeGitlab([mrPageAnswer(null)], REST);
  const loop = loopOn(db, async (host) => (host === GL_HOST ? { source: GL_SOURCE, api: main.api } : { source: sourceOf(OTHER_HOST, 'ana'), api: other.api }));
  const first = loop.refetchGitlab(GL_HOST, GL_REPO, 7);
  assert.equal(loop.refetchGitlab(GL_HOST, GL_REPO, 7), first, 'one promise in flight');
  assert.equal(await first, 'changed');
  assert.equal(await loop.refetchGitlab(GL_HOST, GL_REPO, 7), 'skipped', 'within the cooldown');
  assert.equal(main.calls.length, 1);
  assert.equal(await loop.refetchGitlab(GL_HOST, GL_REPO, 7, { again: true }), 'unchanged');
  assert.equal(main.calls.length, 2);
  assert.equal(await loop.refetchGitlab(OTHER_HOST, GL_REPO, 7), 'gone', 'the same path on another host is its own key');
});

test('stop() waits for a GitLab refetch in flight, and after it a refetch reads nothing (#1056)', async (t) => {
  const db = await tempModel(t);
  const gate = deferred();
  let asked = 0;
  const loop = loopOn(db, async () => {
    asked += 1;
    await gate.promise;
    return undefined;
  });
  const order: string[] = [];
  const refetch = loop.refetchGitlab(GL_HOST, GL_REPO, 7).then((outcome) => { order.push(outcome); });
  const stopped = loop.stop().then(() => { order.push('stop'); });
  await setImmediate();
  assert.deepEqual(order, [], 'stop waits for the refetch');
  gate.resolve();
  await Promise.all([refetch, stopped]);
  assert.deepEqual(order, ['skipped', 'stop']);
  assert.equal(await loop.refetchGitlab(GL_HOST, GL_REPO, 8), 'skipped');
  assert.equal(asked, 1);
});
