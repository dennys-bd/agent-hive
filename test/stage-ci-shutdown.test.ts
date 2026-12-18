import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityOf, resultOf } from '../src/activities.js';
import { initialState, reduce, type Reduced } from '../src/orchestrator.js';
import type { LegacyStage } from '../src/config-migrate.js';
import type { CiCheck, CiPrRead, Item, State } from '../src/types.js';
import { chained } from './fakes.js';

// #515: a wait checking ci holds no worker, yet shutdown when done must wait for it; and a boot hours later must read the checks before the timeout.

const ID = 'board:item1';
const URL = 'https://github.com/o/r/pull/7';
const item: Item = { itemId: ID, id: '1', title: 'Task 1', body: '', url: 'https://github.com/o/r/issues/1', source: 'board' };
const CI: LegacyStage = { name: 'ci', from: { board: ['CI'] }, action: 'wait', conditions: ['ci'], ciChecks: 'all', rerunOnce: false, timeout: '60m' };
const REVIEW: LegacyStage = { name: 'review', from: { board: ['Review'] } };
const polled = (extra: Partial<LegacyStage> = {}): State =>
  reduce({ ...initialState(1), signal: 'red', workspaces: ['hive'], syncs: { board: {} }, ...chained([{ ...CI, ...extra }, REVIEW]) }, { type: 'poll', source: 'board', items: [{ item, column: 'CI' }] }).state;
const check = (name: string, state: CiCheck['state']): CiCheck => ({ name, pr: URL, state });
const pr = (checks: CiCheck[]): CiPrRead => ({ url: URL, head: 'h1', checks });
const read = (s: State, prs: CiPrRead[], at = new Date().toISOString()): Reduced =>
  reduce(s, { type: 'ciRead', activityId: activityOf(s, ID)?.id ?? 'none', at, prs });
const lateOf = (s: State): string => new Date(Date.parse(activityOf(s, ID)?.ci?.since ?? '') + 141 * 60_000).toISOString(); // the 2 h 21 min of #515

test('shutdown when done stays armed while a task waits for CI with no worker, and fires once the wait ends (#515)', () => {
  const armed = reduce(polled(), { type: 'setShutdown', armed: true });
  assert.ok(armed.state.shutdown, 'the wait holds the shutdown');
  assert.equal(armed.effects.some((e) => e.type === 'shutdown'), false);
  const passed = read(armed.state, [pr([check('build', 'success')])]);
  assert.deepEqual([passed.state.tasks[0].stage, passed.state.shutdown], ['review', undefined]);
  assert.ok(passed.effects.some((e) => e.type === 'shutdown'));
});

test('a read past the timeout decides on its checks first: all green passes, a failure fetches the logs, a check still running past it times out (#515, #598)', () => {
  const s = polled();
  const green = read(s, [pr([check('build', 'success')])], lateOf(s)).state;
  assert.deepEqual([green.tasks[0].stage, resultOf(green, ID)?.ci], ['review', { verdict: 'passed' }]);
  const failed = read(s, [pr([check('build', 'failure')])], lateOf(s));
  assert.deepEqual([failed.effects.some((e) => e.type === 'ciCollect'), activityOf(failed.state, ID)?.ci?.collecting], [true, true]);
  const since = activityOf(s, ID)?.ci?.since ?? '';
  const running = read(s, [pr([{ ...check('build', 'pending'), startedAt: since }])], lateOf(s)).state;
  assert.equal(activityOf(running, ID)?.error, 'CI failed: build (ran over 60m)');
});

test('long after the wait\'s start a failure under rerunOnce still re-runs; without push rights it holds, until queueTimeout from the wait\'s start fetches the logs (#515, #598)', () => {
  const failure = (canPush: boolean): CiPrRead => ({ ...pr([{ ...check('build', 'failure'), runId: 11 }]), canPush });
  const s = polled({ rerunOnce: true });
  assert.deepEqual(read(s, [failure(true)], lateOf(s)).effects.map((e) => e.type).filter((t) => t.startsWith('ci')), ['ciRerun']);
  const held = read(s, [failure(false)], lateOf(s));
  assert.deepEqual([held.effects, activityOf(held.state, ID)?.ci?.noRerun], [[], true], 'no queueTimeout: the hold waits for a push');
  const bounded = polled({ rerunOnce: true, queueTimeout: '2h' });
  const ended = read(bounded, [failure(false)], lateOf(bounded));
  assert.deepEqual([ended.effects.map((e) => e.type), activityOf(ended.state, ID)?.ci?.collecting], [['ciCollect'], true]);
});

test('shutdown when done fires at once on a wait that waits on a person, leaves the wait on the activity and keeps it through a boot (#1230)', () => {
  const approval = reduce({ ...initialState(1), signal: 'red', workspaces: ['hive'], syncs: { board: {} }, ...chained([{ ...CI, conditions: ['approval'] }, REVIEW]) }, { type: 'poll', source: 'board', items: [{ item, column: 'CI' }] }).state;
  const waitOf = (s: State) => activityOf(s, ID)?.wait;
  assert.ok(waitOf(approval), 'the wait is on the activity');
  const armed = reduce(approval, { type: 'setShutdown', armed: true });
  assert.deepEqual([armed.effects.filter((e) => e.type === 'shutdown').length, armed.state.shutdown, waitOf(armed.state)], [1, undefined, waitOf(approval)]);
  assert.deepEqual(waitOf(reduce(armed.state, { type: 'boot' }).state), waitOf(approval));
  const ci = reduce(polled(), { type: 'setShutdown', armed: true });
  assert.deepEqual([ci.effects.some((e) => e.type === 'shutdown'), ci.state.shutdown !== undefined], [false, true]);
});
