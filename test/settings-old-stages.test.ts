import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asWaits } from '../src/ui/lib/settings-old-stages.js';
import type { Flow } from '../src/types.js';

// A gate and a waitForCi stage read as waits while the draft loads (#1187)
const FLOW: Flow = {
  name: 'main',
  stages: [
    { name: 'Dev', from: { board: ['Ready'] }, prompt: '/dev {id}', approval: true },
    { name: 'CI', from: {}, action: 'waitForCi', ciChecks: 'list', checks: ['build'], rerunOnce: true, timeout: '15m', queueTimeout: '30m', after: '1h' },
    { name: 'Review', from: { board: ['Review'] }, onStart: { board: [{ type: 'move', column: 'Review' }] }, approval: true, agent: 'codex', after: '2h' },
    { name: 'Checks', from: {}, action: 'commands', commands: ['test'], stopOnFailure: true, onMissing: 'fail' },
  ],
  transitions: [
    { from: 'Dev', to: 'CI', when: 'approved' },
    { from: 'Dev', to: 'Dev', when: 'feedback' },
    { from: 'CI', to: 'Review', when: 'verdict', verdict: 'passed', label: 'ok' },
    { from: 'CI', to: 'Dev', when: 'verdict', verdict: 'failed', prompt: 'CI {verdict}, fix it: {verdict}', session: 'previous', maxTries: 3, sources: { board: [{ type: 'move', column: 'Ready' }] } },
    { from: 'Review', to: 'Checks', when: 'approved', prompt: 'was {verdict}' },
    { from: 'Review', to: 'Dev', when: 'feedback', prompt: '{feedback}' },
    { from: 'Checks', to: 'Dev', when: 'verdict', verdict: 'failed', prompt: 'the checks {verdict}' },
    { from: 'Checks', to: 'end', when: 'verdict', verdict: 'passed' },
  ],
};

test('a gate becomes a wait on approval and a waitForCi stage a wait on CI, every other stage as it was (#1187)', () => {
  const [{ stages }] = asWaits([FLOW]);
  assert.deepEqual(stages, [
    FLOW.stages[0],
    { name: 'CI', from: {}, action: 'wait', conditions: ['ci'], ciChecks: 'list', checks: ['build'], rerunOnce: true, timeout: '15m', queueTimeout: '30m', after: '1h' },
    { name: 'Review', from: { board: ['Review'] }, onStart: { board: [{ type: 'move', column: 'Review' }] }, action: 'wait', conditions: ['approval'], after: '2h' },
    FLOW.stages[3],
  ]);
});

test('their transitions leave by the wait\'s triggers, {verdict} of a CI prompt reads as the CI output, and nothing else moves (#1187)', () => {
  const [{ transitions }] = asWaits([FLOW]);
  assert.deepEqual(transitions, [
    FLOW.transitions[0], FLOW.transitions[1],
    { from: 'CI', to: 'Review', when: 'passed', label: 'ok' },
    { from: 'CI', to: 'Dev', when: 'ciFailed', prompt: 'CI {result.ci.output}, fix it: {result.ci.output}', session: 'previous', maxTries: 3, sources: { board: [{ type: 'move', column: 'Ready' }] } },
    { from: 'Review', to: 'Checks', when: 'passed', prompt: 'was {verdict}' },
    FLOW.transitions[5], FLOW.transitions[6], FLOW.transitions[7],
  ]);
});

test('flows with no old stage come back equal (#1187)', () => {
  const flow: Flow = { name: 'other', stages: [{ name: 'PR', from: {}, action: 'wait', conditions: ['approval', 'merge'] }], transitions: [{ from: 'PR', to: 'end', when: 'merged' }] };
  assert.deepEqual(asWaits([flow]), [flow]);
});
