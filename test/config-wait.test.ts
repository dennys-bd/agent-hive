import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStage } from '../src/config.js';
import { parseTransitions, type FlowScope } from '../src/config-transitions.js';
import type { Stage } from '../src/types.js';

// The wait action in hive.config.json (#1181): approval, ci (#1183) and merge (#1182) are admitted; reviews opens with its node.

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
  refused({ action: 'wait', conditions: ['approval', 'reviews'] }, `"${FIELD}.conditions[1]" "reviews" is not supported yet`);
  refused({ action: 'wait', conditions: ['approval'], reviewsExcept: ['o/r'] }, `"${FIELD}.reviewsExcept" needs "reviews" in "conditions"`);
});

test('merge is admitted, alone or after approval (#1182)', () => {
  for (const conditions of [['merge'], ['approval', 'merge']]) assert.deepEqual(stage({ action: 'wait', conditions }).conditions, conditions);
});

test('a wait takes no prompt, approval, verdicts, agent, model or session, naming the key (#1181)', () => {
  const wait = { action: 'wait', conditions: ['approval'] };
  refused({ ...wait, prompt: '/p' }, `"${FIELD}.action" cannot be combined with "prompt"`);
  refused({ ...wait, approval: true }, `"${FIELD}.approval" cannot be combined with "action"`);
  refused({ ...wait, agent: 'claude' }, `"${FIELD}.agent" cannot be combined with "action"`);
  refused({ ...wait, model: 'opus' }, `"${FIELD}.model" cannot be combined with "action": "wait"`);
  refused({ ...wait, session: 'continue' }, `"${FIELD}.session" cannot be combined with "action": "wait"`);
  refused({ ...wait, verdicts: ['ok'] }, `"${FIELD}.verdicts" cannot be combined with "action": its verdicts are fixed`);
});

const CI = { action: 'wait', conditions: ['ci'], ciChecks: 'all', rerunOnce: false };

test('ci is admitted alone, after approval and before merge, with the CI keys of a wait for CI (#1183)', () => {
  for (const conditions of [['ci'], ['approval', 'ci'], ['approval', 'ci', 'merge']]) {
    const keys = { action: 'wait', conditions, ciChecks: 'list', checks: ['build', 'e2e-*'], rerunOnce: true, timeout: '30m', queueTimeout: '2h' };
    assert.deepEqual(stage(keys), { name: 'PR', from: { board: ['PR'] }, ...keys });
  }
  assert.deepEqual(stage(CI), { name: 'PR', from: { board: ['PR'] }, ...CI });
});

test('a wait checking ci refuses a missing, invalid or misplaced CI key with a wait for CI\'s message (#1183)', () => {
  refused({ ...CI, ciChecks: undefined }, `"${FIELD}.ciChecks" must be "required", "all" or "list"`);
  refused({ ...CI, ciChecks: 'some' }, `"${FIELD}.ciChecks" must be "required", "all" or "list"`);
  refused({ ...CI, rerunOnce: undefined }, `"${FIELD}.rerunOnce" must be true or false`);
  refused({ ...CI, ciChecks: 'list' }, `"${FIELD}.checks" must be a non-empty array of distinct check names or patterns`);
  refused({ ...CI, checks: ['build'] }, `"${FIELD}.checks" needs "ciChecks": "list"`);
  for (const key of ['timeout', 'queueTimeout']) assert.throws(() => stage({ ...CI, [key]: '1d' }), { message: new RegExp(`${key}`) });
  refused({ ...CI, model: 'opus' }, `"${FIELD}.model" cannot be combined with "action": "wait"`);
  refused({ ...CI, session: 'continue' }, `"${FIELD}.session" cannot be combined with "action": "wait"`);
});

test('a CI key outside a wait checking ci names what it needs; conditions that are no list fail on their own (#1183)', () => {
  const keys = { ciChecks: 'all', checks: ['build'], rerunOnce: true, timeout: '30m', queueTimeout: '2h' };
  for (const [key, value] of Object.entries(keys)) {
    refused({ action: 'wait', conditions: ['approval'], [key]: value }, `"${FIELD}.${key}" needs "ci" in "conditions"`);
    refused({ prompt: '/p', [key]: value }, `"${FIELD}.${key}" needs "action": "waitForCi"`);
  }
  refused({ action: 'wait', conditions: 'ci' }, `"${FIELD}.conditions" must be a non-empty list`);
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
  for (const when of ['done', 'approved', 'verdict']) refusedT({ from: 'PR', to: 'end', when, ...(when === 'verdict' ? { verdict: 'passed' } : {}) }, `"${when}" cannot leave "PR", which waits: use "passed" or the trigger of a condition it checks`);
  refusedT({ from: 'PR', to: 'Build', when: 'changesRequested' }, '"changesRequested" is not supported yet');
  refusedT({ from: 'Build', to: 'PR', when: 'passed' }, '"passed" only leaves a wait stage');
});

test('feedback needs approval among the wait\'s conditions (#1181)', () => {
  const noApproval: Stage = { ...WAIT, conditions: ['merge'] };
  assert.throws(() => parseTransitions([{ from: 'PR', to: 'Build', when: 'feedback' }], { ...scope, stages: [BUILD, noApproval] }, () => ({})),
    { message: 'hive.config.json: "comb.flows[0].transitions[0].when" "feedback" needs "PR" to check "approval"' });
});

test('merged leaves a wait checking merge, with maxTries, and no other stage (#1182)', () => {
  const waits: Stage = { ...WAIT, conditions: ['approval', 'merge'] };
  const [merged] = parseTransitions([{ from: 'PR', to: 'Build', when: 'merged', maxTries: 2 }], { ...scope, stages: [BUILD, waits] }, () => ({}));
  assert.deepEqual([merged.when, merged.maxTries], ['merged', 2]);
  refusedT({ from: 'PR', to: 'Build', when: 'merged' }, '"merged" needs "PR" to check "merge"');
  refusedT({ from: 'Build', to: 'PR', when: 'merged' }, '"merged" only leaves a wait stage');
});

test('ciFailed leaves a wait checking ci, with maxTries, and no other stage (#1183)', () => {
  const waits: Stage = { ...WAIT, conditions: ['approval', 'ci'], ciChecks: 'all', rerunOnce: false };
  const [failed] = parseTransitions([{ from: 'PR', to: 'Build', when: 'ciFailed', maxTries: 3 }], { ...scope, stages: [BUILD, waits] }, () => ({}));
  assert.deepEqual([failed.when, failed.maxTries], ['ciFailed', 3]);
  refusedT({ from: 'PR', to: 'Build', when: 'ciFailed' }, '"ciFailed" needs "PR" to check "ci"');
  refusedT({ from: 'Build', to: 'PR', when: 'ciFailed' }, '"ciFailed" only leaves a wait stage');
});
