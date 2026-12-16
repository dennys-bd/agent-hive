import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduce } from '../src/orchestrator.js';
import type { LegacyStage } from '../src/config-migrate.js';
import type { HiveEvent } from '../src/types.js';
import { chained } from './fakes.js';
import { base, effectOf, ID, listed, live, REVIEW } from './fixtures/stage-ci.js';
import { withWork } from './fixtures/work.js';

// A session ending on a task it held out of an action stage (#381). A delete activity stage is the one a session holds: a wait starts beside it (#1191).

const DONE: LegacyStage = { name: 'done', from: { board: ['Done'] }, action: 'deleteActivity' };

test('a session ending on a task held in a delete activity stage deletes its activity in that reduction: exit, SessionEnd and spawnFailed; a /clear and a Quit do not (#381)', () => {
  const polledIn = reduce(base({}, chained([REVIEW, DONE])), { type: 'poll', source: 'board', items: [listed('Review')] }).state;
  const reviewed = withWork(polledIn, ID, { slug: 'hive-1-task-1', worktree: '/tmp/worktrees/hive-1-task-1' });
  const opened = reduce(reviewed, { type: 'openSession', activityId: live(reviewed)?.id ?? 'none' }).state;
  const runId = opened.workers.find((w) => w.freeSession)?.runId ?? 'none';
  const held = reduce(opened, { type: 'poll', source: 'board', items: [listed('Done')] });
  assert.deepEqual([held.state.tasks[0].stage, effectOf(held.effects, 'deleteActivity')], ['done', undefined], 'the session holds the delete');
  const sessionEnd = (reason: string): HiveEvent => ({ type: 'hook', ptyId: runId, gitlabHosts: [], payload: { hook_event_name: 'SessionEnd', reason } });
  const ends: HiveEvent[] = [{ type: 'exit', ptyId: runId }, sessionEnd('other'), { type: 'spawnFailed', ptyId: runId, message: 'no pty' }];
  for (const event of ends) assert.ok(effectOf(reduce(held.state, event).effects, 'deleteActivity'), `${event.type} acts`);
  assert.equal(effectOf(reduce(held.state, sessionEnd('clear')).effects, 'deleteActivity'), undefined, 'a /clear ends the conversation, not the session');
  const quitting = reduce({ ...held.state, cleanStop: true }, { type: 'exit', ptyId: runId });
  assert.equal(effectOf(quitting.effects, 'deleteActivity'), undefined, 'a Quit\'s kills act on nothing');
});
