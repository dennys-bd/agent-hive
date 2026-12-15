import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  answerable, approvable, approvalEnd, approvalExit, exitName, exitOf, FEEDBACK_TEMPLATE, implicitFeedback, isAutomatic, needsHandover, outgoing, resolveSession, retryTransition, takeTry, transitionByKey, transitionKey, transitionPrompt, verdictsOf, verdictText,
} from '../src/transitions.js';
import type { ActivityRecord, AgentId, Stage, Task, Transition } from '../src/types.js';

// The flow as a graph (#134): which transition a stage end fires, the session and the prompt it hands on, the tries it counts. Pure.

const STAGES: Stage[] = [
  { name: 'Spec', from: {}, prompt: '/spec {url}', approval: true, verdicts: ['needs design', 'ready'] },
  { name: 'Build', from: {}, prompt: '/build' },
  { name: 'Checks', from: {}, action: 'commands', commands: ['lint'], stopOnFailure: true, onMissing: 'fail' },
  { name: 'Review', from: {}, prompt: '/review', verdicts: ['ok', 'redo'] },
  { name: 'PR', from: {}, approval: true },
];
const T = (from: string, to: string, when: Transition['when'], extra: Partial<Transition> = {}): Transition => ({ from, to, when, ...extra });
const FLOW: Transition[] = [
  T('Spec', 'Build', 'approved'), T('Spec', 'Spec', 'feedback', { session: 'previous' }), T('Spec', 'Build', 'verdict', { verdict: 'ready' }),
  T('Build', 'Checks', 'done'),
  T('Checks', 'Review', 'verdict', { verdict: 'passed' }), T('Checks', 'Build', 'verdict', { verdict: 'failed', maxTries: 3 }),
  T('Review', 'PR', 'done'), T('Review', 'Build', 'verdict', { verdict: 'redo' }),
  T('PR', 'end', 'approved'),
];
const graph = { stages: STAGES, transitions: FLOW };
const task: Task = { item: { itemId: 'board:1', id: '1', title: 't', body: '', url: '' }, stage: 'Build', boardColumn: '', auto: true };
const AT = '2026-10-09T00:00:00.000Z';
const records = (sessions: { id: string; stages: string[] }[]): { activityRecords: ActivityRecord[] } =>
  ({ activityRecords: [{ id: 'a', taskIds: ['board:1'], sessions: sessions.map((s) => ({ ...s, startedAt: AT, agent: 'claude' as const, lastUsedAt: AT })) }] });

test('transitionKey is the (from, when, verdict) triple as JSON, so free-text names never collide; transitionByKey finds it back (#134)', () => {
  assert.equal(transitionKey(T('a', 'b', 'done')), '["a","done",null]');
  assert.notEqual(transitionKey(T('a","done', 'x', 'done')), transitionKey(T('a', 'x', 'done')));
  assert.equal(transitionKey(FLOW[5]), '["Checks","verdict","failed"]');
  assert.equal(transitionByKey(FLOW, '["Checks","verdict","failed"]'), FLOW[5]);
  assert.equal(transitionByKey(FLOW, undefined), undefined);
  assert.deepEqual(outgoing(FLOW, 'Checks'), [FLOW[4], FLOW[5]]);
  assert.deepEqual([isAutomatic('done'), isAutomatic('verdict'), isAutomatic('approved'), isAutomatic('feedback')], [true, true, false, false]);
});

test('exitOf matches the trigger and the verdict; an agent verdict with no transition of its own falls back to done; a commands verdict never does; an approval stage never falls back (#134)', () => {
  assert.equal(exitOf(graph, 'Build', 'done'), FLOW[3]);
  assert.equal(exitOf(graph, 'Spec', 'approved'), FLOW[0]);
  assert.equal(exitOf(graph, 'Spec', 'feedback'), FLOW[1]);
  assert.equal(exitOf(graph, 'Checks', 'verdict', 'failed'), FLOW[5]);
  assert.equal(exitOf(graph, 'Review', 'verdict', 'redo'), FLOW[7]);
  assert.equal(exitOf(graph, 'Review', 'verdict', 'ok'), FLOW[6], 'no ok transition: done');
  assert.equal(exitOf(graph, 'Spec', 'verdict', 'needs design'), undefined, 'an approval stage waits for the user instead');
  assert.equal(exitOf({ stages: STAGES, transitions: FLOW.filter((t) => t !== FLOW[5]) }, 'Checks', 'verdict', 'failed'), undefined, 'a failed check never passes as finished');
  assert.equal(exitOf(graph, 'Build', 'approved'), undefined);
  assert.equal(exitOf(graph, 'Gone', 'done'), undefined);
  assert.deepEqual([exitName('approved'), exitName('verdict', 'failed')], ['approved', 'verdict:failed']);
});

test('exitOf answers feedback on a stage with none of its own with the implicit loop back into it, never stored; an explicit one wins; no other trigger and no stage gone gets it (#757)', () => {
  const bare = { stages: STAGES, transitions: FLOW.filter((t) => t.when !== 'feedback') };
  assert.deepEqual(implicitFeedback('Spec'), { from: 'Spec', to: 'Spec', when: 'feedback', session: 'previous' });
  assert.deepEqual([exitOf(bare, 'Spec', 'feedback'), exitOf(bare, 'PR', 'feedback')], [implicitFeedback('Spec'), implicitFeedback('PR')], 'a prompt stage and a gate alike');
  assert.equal(bare.transitions.some((t) => t.when === 'feedback'), false, 'nothing was added to the graph');
  assert.equal(exitOf(graph, 'Spec', 'feedback'), FLOW[1], 'an explicit one wins');
  const toBuild = T('PR', 'Build', 'feedback', { session: { continueOf: 'Build' } });
  assert.equal(exitOf({ stages: STAGES, transitions: [...FLOW, toBuild] }, 'PR', 'feedback'), toBuild, 'a gate\'s feedback to the stage it reviews keeps going there');
  const none = { stages: STAGES, transitions: [] };
  assert.deepEqual([exitOf(none, 'Build', 'done'), exitOf(none, 'Spec', 'approved'), exitOf(none, 'Review', 'verdict', 'ok')], [undefined, undefined, undefined]);
  assert.deepEqual([exitOf(bare, 'Gone', 'feedback'), answerable(bare, { stage: 'Gone' }, 'feedback'), answerable(bare, { stage: 'PR' }, 'feedback')], [undefined, true, true]);
  // an action stage runs no agent and is no gate: the feedback would have no session to reach, so it keeps no implicit exit
  const checks = { stages: [{ ...STAGES[0], name: 'Checks', action: 'commands' as const, commands: ['lint'], approval: true as const }], transitions: [] };
  assert.equal(exitOf(checks, 'Checks', 'feedback'), undefined, 'an action stage with approval takes no implicit feedback');
});

test('approvalEnd and approvalExit: a stored verdict with its own transition fires it, an unrouted verdict or none fires approved, a verdict to end is that transition; approvable is an exit or a stage gone (#693)', () => {
  const spec = { stage: 'Spec' };
  assert.deepEqual(approvalEnd(graph, spec, { verdict: 'ready' }), { trigger: 'verdict', verdict: 'ready' });
  assert.equal(approvalExit(graph, spec, { verdict: 'ready' }), FLOW[2]);
  assert.deepEqual(approvalEnd(graph, spec, { verdict: 'needs design' }), { trigger: 'approved' }, 'no transition of its own: approved, never done');
  assert.equal(approvalExit(graph, spec, { verdict: 'needs design' }), FLOW[0]);
  assert.deepEqual(approvalEnd(graph, spec, {}), { trigger: 'approved' });
  assert.equal(approvalExit(graph, spec, {}), FLOW[0]);
  const out = T('Spec', 'end', 'verdict', { verdict: 'needs design' });
  const ending = { stages: STAGES, transitions: [...FLOW, out] };
  assert.deepEqual(approvalEnd(ending, spec, { verdict: 'needs design' }), { trigger: 'verdict', verdict: 'needs design' });
  assert.equal(approvalExit(ending, spec, { verdict: 'needs design' }), out);
  const routedOnly = { stages: STAGES, transitions: [FLOW[2]] };
  assert.equal(approvalExit(routedOnly, spec, {}), undefined, 'no approved transition: nowhere to go');
  assert.deepEqual(
    [approvable(routedOnly, spec, { verdict: 'ready' }), approvable(routedOnly, spec, {}), approvable(routedOnly, { stage: 'Gone' }, {})],
    [true, false, true], 'a stage gone from the flow lets the task leave, as answerable has it',
  );
});

test('verdictsOf: a prompt stage its own, commands and wait for CI passed and failed, a gate and a delete-activity stage none (#134)', () => {
  assert.deepEqual(STAGES.map((s) => [...verdictsOf(s)]), [['needs design', 'ready'], [], ['passed', 'failed'], ['ok', 'redo'], []]);
  assert.deepEqual([...verdictsOf({ action: 'waitForCi' })], ['passed', 'failed']);
  assert.deepEqual([...verdictsOf({ action: 'deleteActivity' })], []);
});

test('resolveSession: previous is the run that just ended, continueOf the task\'s last session in that stage, new a new one; absent follows the destination; nothing to resume is new (#134)', () => {
  const state = records([{ id: 's-build-1', stages: ['Build'] }, { id: 's-spec', stages: ['Spec'] }, { id: 's-build-2', stages: ['Checks', 'Build'] }]);
  const live = { sessionId: 's-spec' };
  const build = STAGES[1];
  assert.deepEqual(resolveSession(state, task, live, { session: 'previous' }, build), { policy: 'continue', sessionId: 's-spec' });
  assert.deepEqual(resolveSession(state, task, live, { session: { continueOf: 'Build' } }, build), { policy: 'continue', sessionId: 's-build-2' });
  assert.deepEqual(resolveSession(state, task, live, { session: { continueOf: 'Review' } }, build), { policy: 'new' }, 'never ran there');
  assert.deepEqual(resolveSession(state, task, live, { session: 'new' }, { ...build, session: 'continue' }), { policy: 'new' });
  assert.deepEqual(resolveSession(state, task, live, {}, { ...build, session: 'continue' }), { policy: 'continue', sessionId: 's-spec' });
  assert.deepEqual(resolveSession(state, task, live, {}, build), { policy: 'new' });
  assert.deepEqual(resolveSession(state, task, undefined, { session: 'previous' }, build), { policy: 'new' });
});

test('transitionPrompt: a new session reads the transition, a blank line, the stage; a continued one the transition alone, or the stage when it is empty; an empty feedback prompt is the feedback behind its lead (#134)', () => {
  const build = { prompt: '/build {url}' };
  assert.equal(transitionPrompt({ when: 'verdict', prompt: 'Fix:\n\n{verdict}' }, build, 'new'), '/build {url}\n\nFix:\n\n{verdict}', '#710: a slash command stays first, or it never runs');
  assert.equal(transitionPrompt({ when: 'feedback' }, { action: 'skill', skill: 'new-build' }, 'new'), `/hive:new-build\n\n${FEEDBACK_TEMPLATE}`);
  assert.equal(transitionPrompt({ when: 'done', prompt: 'Also lint.' }, { prompt: 'Build it.' }, 'new'), 'Also lint.\n\nBuild it.');
  assert.equal(transitionPrompt({ when: 'verdict', prompt: 'Fix:\n\n{verdict}' }, build, 'continue'), 'Fix:\n\n{verdict}');
  assert.equal(transitionPrompt({ when: 'done' }, build, 'continue'), '/build {url}');
  assert.equal(transitionPrompt({ when: 'done', prompt: '  ' }, build, 'new'), '/build {url}');
  assert.equal(FEEDBACK_TEMPLATE, 'The user reviewed this stage and asks:\n\n{feedback}');
  assert.equal(transitionPrompt({ when: 'feedback' }, build, 'continue'), FEEDBACK_TEMPLATE);
  assert.equal(transitionPrompt({ when: 'feedback' }, build, 'new'), `/build {url}\n\n${FEEDBACK_TEMPLATE}`);
  assert.equal(transitionPrompt({ when: 'approved' }, {}, 'new'), '');
  assert.deepEqual(
    [needsHandover({ when: 'done' }), needsHandover({ when: 'done', prompt: 'x' }), needsHandover({ when: 'feedback' }), needsHandover({ when: 'approved', session: 'new' })],
    [false, true, true, true],
  );
});

test('takeTry counts an automatic transition with maxTries per task and per transition, and says exhausted once they ran out; no limit or a user\'s transition counts nothing (#134)', () => {
  const failed = FLOW[5];
  const key = transitionKey(failed);
  assert.deepEqual(takeTry(undefined, failed), { [key]: 1 });
  assert.deepEqual(takeTry({ tries: { [key]: 2, other: 5 } }, failed), { [key]: 3, other: 5 });
  assert.equal(takeTry({ tries: { [key]: 3 } }, failed), undefined);
  assert.deepEqual(takeTry({ tries: { other: 1 } }, FLOW[3]), { other: 1 }, 'no limit');
  assert.deepEqual(takeTry({ tries: { other: 1 } }, FLOW[0]), { other: 1 }, 'a user transition never counts');
});

test('verdictText: a commands or wait-for-CI verdict\'s output, an agent verdict\'s evidence, empty otherwise (#134)', () => {
  const result = { commands: { verdict: 'failed', output: 'lint (1)\nboom' }, ci: { verdict: 'failed', output: 'build failed' }, verdict: { name: 'redo', evidence: 'src/a.ts:3' } };
  assert.equal(verdictText(STAGES[2], result), 'lint (1)\nboom');
  assert.equal(verdictText({ action: 'waitForCi' }, result), 'build failed');
  assert.equal(verdictText(STAGES[3], result), 'src/a.ts:3');
  assert.equal(verdictText(STAGES[3], {}), '');
  assert.equal(verdictText(undefined, undefined), '');
});

test('retryTransition names the transition leaving the task\'s stage whose exit the TRIES_OUT error names, only the limit after it; undefined for any other error or once the transition is gone (#915, #916)', () => {
  const stuck: Task = { ...task, stage: 'Checks' };
  const failed = FLOW.find((t) => t.from === 'Checks' && t.verdict === 'failed');
  assert.ok(failed);
  assert.equal(retryTransition({ transitions: FLOW }, stuck, 'tries out: verdict:failed · 3'), failed);
  assert.equal(retryTransition({ transitions: FLOW }, stuck, 'tries out: verdict:failed · 3x'), undefined);
  assert.equal(retryTransition({ transitions: FLOW }, stuck, 'no transition: verdict:failed'), undefined);
  assert.equal(retryTransition({ transitions: FLOW }, stuck, undefined), undefined);
  assert.equal(retryTransition({ transitions: FLOW.filter((t) => t !== failed) }, stuck, 'tries out: verdict:failed · 3'), undefined);
});

test('resolveSession never resumes a session of another agent: previous, continueOf and a continue destination start a new one (#925)', () => {
  const OTHER = 'other' as AgentId; // #925: no second id until 3.1; resolveSession only compares ids
  const state = records([{ id: 's-spec', stages: ['Spec'] }]); // claude's
  const live = { sessionId: 's-spec' };
  const build = { ...STAGES[1], agent: OTHER };
  assert.deepEqual(resolveSession(state, task, live, { session: 'previous' }, build), { policy: 'new' });
  assert.deepEqual(resolveSession(state, task, live, { session: { continueOf: 'Spec' } }, build), { policy: 'new' });
  assert.deepEqual(resolveSession(state, task, live, {}, { ...build, session: 'continue' }), { policy: 'new' });
  assert.deepEqual(resolveSession({ ...state, defaultAgent: OTHER }, task, live, { session: 'previous' }, STAGES[1]), { policy: 'new' }, 'a stage with no agent runs the default');
  assert.deepEqual(resolveSession(state, task, live, { session: 'previous' }, { ...build, agent: 'claude' }), { policy: 'continue', sessionId: 's-spec' });
});

test('resolveSession lets a gate resume a session of any agent: a gate has none of its own, its feedback run is the session\'s agent\'s (#757)', () => {
  const OTHER = 'other' as AgentId;
  const state = { ...records([{ id: 's-build', stages: ['Build'] }]), defaultAgent: OTHER }; // the session is claude's, the default another
  const live = { sessionId: 's-build' };
  assert.deepEqual(resolveSession(state, task, live, { session: 'previous' }, STAGES[4]), { policy: 'continue', sessionId: 's-build' }, 'PR is a gate');
  assert.deepEqual(resolveSession(state, task, live, { session: 'previous' }, STAGES[1]), { policy: 'new' }, 'a prompt stage still refuses another agent\'s (#925)');
  assert.deepEqual(resolveSession(state, task, undefined, { session: 'previous' }, STAGES[4]), { policy: 'new' }, 'nothing to resume is new');
});

test('a skill stage reads as a prompt stage: its own verdicts, done for an unrouted one, the evidence for {verdict}, /hive:<skill> handed on (#710)', () => {
  const plan: Stage = { name: 'plan', from: {}, action: 'skill', skill: 'new-plan', verdicts: ['redo'] };
  const done: Transition = { from: 'plan', to: 'build', when: 'done' };
  assert.deepEqual(verdictsOf(plan), ['redo']);
  assert.equal(exitOf({ stages: [plan], transitions: [done] }, 'plan', 'verdict', 'redo'), done);
  assert.equal(verdictText(plan, { verdict: { evidence: 'why', output: 'no' } }), 'why');
  assert.equal(transitionPrompt({ when: 'feedback' }, plan, 'new'), `/hive:new-plan\n\n${FEEDBACK_TEMPLATE}`);
});

test('an evaluate stage gives the fixed verdicts and {verdict} renders its output (#877)', () => {
  const evaluate: Stage = { name: 'eval', from: {}, action: 'evaluate', reviewers: [], judge: { agent: 'claude' }, threshold: 7, rubric: 'a' };
  assert.deepEqual(verdictsOf(evaluate), ['passed', 'failed']);
  assert.equal(verdictText(evaluate, { evaluate: { verdict: 'failed', scores: [], output: 'a (3/7): missing' } }), 'a (3/7): missing');
  assert.equal(verdictText({ action: 'commands' }, { evaluate: { output: 'x' } }), '', 'a commands origin reads result.commands only');
});

test('the wait\'s four triggers are automatic and count tries; approved and feedback stay the user\'s (#1181)', () => {
  for (const when of ['passed', 'ciFailed', 'changesRequested', 'merged'] as const) assert.equal(isAutomatic(when), true, when);
  for (const when of ['approved', 'feedback'] as const) assert.equal(isAutomatic(when), false, when);
});

test('a wait stage checking approval is approvable and answerable with no approved or feedback transition, while the activity holds the wait (#1181)', () => {
  const graph = { stages: [{ name: 'PR', from: {}, action: 'wait', conditions: ['approval'] } as Stage], transitions: [] };
  assert.equal(approvable(graph, { stage: 'PR' }, {}, true), true);
  assert.equal(answerable(graph, { stage: 'PR' }, 'feedback', true), true);
  assert.equal(exitOf(graph, 'PR', 'feedback'), undefined, 'a wait keeps no implicit feedback exit');
  // a held run's approval left behind when a save turned its stage into a wait: no exit, so the routes refuse it instead of stopping the task
  assert.equal(approvable(graph, { stage: 'PR' }, {}), false, 'an approval without the wait is not the wait\'s');
  assert.equal(answerable(graph, { stage: 'PR' }, 'feedback'), false);
  const merge = { stages: [{ name: 'PR', from: {}, action: 'wait', conditions: ['merge'] } as Stage], transitions: [] };
  assert.equal(approvable(merge, { stage: 'PR' }, {}, true), false, 'a wait without approval is not approvable');
});
