import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStage } from '../src/config.js';
import { parseTransitions, type FlowScope } from '../src/config-transitions.js';
import type { Stage } from '../src/types.js';

// The wait action in hive.config.json (#1181): approval is the only condition admitted until its siblings land.

const SOURCES = [{ name: 'board', type: 'github' as const }];
const FIELD = 'comb.flows[0].stages[1]';
const stage = (extra: Record<string, unknown>) => parseStage({ name: 'PR', from: { board: ['PR'] }, ...extra }, FIELD, SOURCES);
const refused = (extra: Record<string, unknown>, message: string) =>
  assert.throws(() => stage(extra), { message: `hive.config.json: ${message}` }, JSON.stringify(extra));

test('a wait stage checking approval parses, keeping after and onStart (#1181)', () => {
  assert.deepEqual(stage({ action: 'wait', conditions: ['approval'], after: '1h' }), { name: 'PR', from: { board: ['PR'] }, action: 'wait', conditions: ['approval'], after: '1h' });
});

test('conditions are required with the wait, refused without it, non-empty, known, in order, once, and admitted (#1181)', () => {
  refused({ action: 'wait' }, `"${FIELD}.conditions" is required with "action": "wait"`);
  refused({ prompt: '/p', conditions: ['approval'] }, `"${FIELD}.conditions" needs "action": "wait"`);
  refused({ action: 'wait', conditions: [] }, `"${FIELD}.conditions" must be a non-empty list`);
  refused({ action: 'wait', conditions: ['soon'] }, `"${FIELD}.conditions[0]" must be one of approval, ci, reviews, merge`);
  refused({ action: 'wait', conditions: ['approval', 'approval'] }, `"${FIELD}.conditions" must list conditions in the order approval, ci, reviews, merge, each once`);
  refused({ action: 'wait', conditions: ['merge', 'approval'] }, `"${FIELD}.conditions" must list conditions in the order approval, ci, reviews, merge, each once`);
  for (const [i, name] of [[1, 'ci'], [1, 'reviews'], [1, 'merge']] as const) {
    refused({ action: 'wait', conditions: ['approval', name] }, `"${FIELD}.conditions[${i}]" "${name}" is not supported yet`);
  }
  refused({ action: 'wait', conditions: ['approval'], reviewsExcept: ['o/r'] }, `"${FIELD}.reviewsExcept" needs "reviews" in "conditions"`);
});

test('a wait takes no prompt, approval, verdicts, agent, model or session, naming the key (#1181)', () => {
  const wait = { action: 'wait', conditions: ['approval'] };
  refused({ ...wait, prompt: '/p' }, `"${FIELD}.action" cannot be combined with "prompt"`);
  refused({ ...wait, approval: true }, `"${FIELD}.approval" cannot be combined with "action"`);
  refused({ ...wait, agent: 'claude' }, `"${FIELD}.agent" cannot be combined with "action"`);
  refused({ ...wait, model: 'opus' }, `"${FIELD}.model" cannot be combined with "action": "wait"`);
  refused({ ...wait, session: 'continue' }, `"${FIELD}.session" cannot be combined with "action": "wait"`);
  refused({ ...wait, verdicts: ['ok'] }, `"${FIELD}.verdicts" cannot be combined with "action": its verdicts are fixed`);
  refused({ ...wait, ciChecks: 'all' }, `"${FIELD}.ciChecks" needs "action": "waitForCi"`);
});

const WAIT: Stage = { name: 'PR', from: {}, action: 'wait', conditions: ['approval'] };
const BUILD: Stage = { name: 'Build', from: {}, prompt: '/build' };
const scope: FlowScope = { field: 'comb.flows[0].transitions', flow: 'main', stages: [BUILD, WAIT], others: [] };
const parse = (transitions: unknown[]) => parseTransitions(transitions, scope, () => ({}));
const refusedT = (t: Record<string, unknown>, message: string) =>
  assert.throws(() => parse([t]), { message: `hive.config.json: "comb.flows[0].transitions[0].when" ${message}` }, JSON.stringify(t));

test('passed and feedback leave a wait checking approval; passed takes maxTries (#1181)', () => {
  assert.deepEqual(parse([{ from: 'PR', to: 'end', when: 'passed', maxTries: 2 }, { from: 'PR', to: 'Build', when: 'feedback' }]).map((t) => t.when), ['passed', 'feedback']);
});

test('done, approved and verdict never leave a wait; the new triggers wait for their nodes; passed leaves a wait only (#1181)', () => {
  for (const when of ['done', 'approved', 'verdict']) refusedT({ from: 'PR', to: 'end', when, ...(when === 'verdict' ? { verdict: 'passed' } : {}) }, `"${when}" cannot leave "PR", which waits: use "passed" or "feedback"`);
  for (const when of ['ciFailed', 'changesRequested', 'merged']) refusedT({ from: 'PR', to: 'Build', when }, `"${when}" is not supported yet`);
  refusedT({ from: 'Build', to: 'PR', when: 'passed' }, '"passed" only leaves a wait stage');
});

test('feedback needs approval among the wait\'s conditions (#1181)', () => {
  const noApproval: Stage = { ...WAIT, conditions: ['merge'] };
  assert.throws(() => parseTransitions([{ from: 'PR', to: 'Build', when: 'feedback' }], { ...scope, stages: [BUILD, noApproval] }, () => ({})),
    { message: 'hive.config.json: "comb.flows[0].transitions[0].when" "feedback" needs "PR" to check "approval"' });
});
