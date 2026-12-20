import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFlow, entryIssues, flowIssues, overrideIssues, runIssues, withAgents } from '../../src/benchmark/flow-copy.js';
import type { BenchFlow, BenchStage, Stage, Transition } from '../../src/types.js';
import { mainFlows } from '../fixtures/main-flow.js';
import { BENCH_STAGES, benchComb, NOW } from './fixtures.js';

const flowOf = (result: ReturnType<typeof copyFlow>): BenchFlow => {
  assert.ok('flow' in result, JSON.stringify(result));
  return result.flow;
};

test("the user's flow copies without its source fields, its gate kept, delete activity kept, agents frozen (#536, #672, #1090)", () => {
  const flow = flowOf(copyFlow(benchComb(), 'bench', NOW));
  assert.equal(flow.copiedAt, NOW.toISOString());
  assert.deepEqual(flow.stages.map((s) => s.name), ['Spec', 'Plan', 'Build', 'Checks', 'Review', 'Done']);
  assert.ok(flow.stages.every((s) => !('from' in s) && !('onStart' in s) && !('after' in s)));
  assert.deepEqual(flow.stages[0], { name: 'Spec', prompt: '/hive:spec {id}', agent: 'codex', model: 'gpt-5' });
  assert.deepEqual([flow.stages[1].agent, flow.stages[2].agent, flow.stages[2].approval], ['claude', 'claude', true]);
  assert.equal(flow.stages[5].action, 'deleteActivity');
  assert.ok(flow.transitions.every((t) => !('sources' in t)));
  assert.deepEqual(flow.transitions.filter((t) => t.from === 'Build'), [{ from: 'Build', to: 'Checks', when: 'approved' }, { from: 'Build', to: 'Build', when: 'feedback' }]);
  assert.deepEqual(flow.transitions.find((t) => t.from === 'Checks' && t.verdict === 'failed'), { from: 'Checks', to: 'Build', when: 'verdict', verdict: 'failed', maxTries: 3 });
  assert.deepEqual(flow.dropped, ['Spec.from', 'Spec.onStart', 'Done.after', 'Review → Done.sources']);
});

test("a commands stage's names resolve to the seed workspace's lines, the workspace's own first (#536)", () => {
  assert.deepEqual(flowOf(copyFlow(benchComb(), 'bench', NOW)).commands, [{ name: 'test', line: 'pnpm test' }, { name: 'lint', line: 'pnpm lint' }]);
  assert.deepEqual(flowOf(copyFlow(benchComb(), 'other', NOW)).commands.map((c) => c.line), ['pnpm test', 'npm run lint']);
});

test('a stage named Delivered, an empty flow and a command with no line refuse (#536)', () => {
  const withStage = (extra: Stage) => copyFlow(benchComb([...BENCH_STAGES, extra]), 'bench', NOW);
  assert.match((withStage({ name: 'Delivered', from: {} }) as { refused: string }).refused, /Delivered/);
  assert.match((copyFlow(benchComb([]), 'bench', NOW) as { refused: string }).refused, /no stage/);
  const deploy: Stage = { name: 'Ship', from: {}, action: 'commands', commands: ['deploy'], stopOnFailure: true, onMissing: 'fail' };
  assert.match((withStage(deploy) as { refused: string }).refused, /Ship runs deploy, which has no line in workspace bench/);
});

test('flowIssues: an edit of the editable fields passes; a foreign command or a bad field value does not (#536, #1077)', () => {
  const flow = flowOf(copyFlow(benchComb(), 'bench', NOW));
  const edit = (i: number, patch: Partial<BenchStage>): BenchFlow => ({ ...flow, stages: flow.stages.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  assert.deepEqual(flowIssues(flow, flow, 'claude'), [], 'the copy as it was made passes');
  assert.deepEqual(flowIssues(flow, edit(0, { agent: 'claude', model: 'opus', prompt: '/x {id}' }), 'claude'), []);
  assert.deepEqual(flowIssues(flow, edit(4, { judge: { agent: 'codex' }, threshold: 8 }), 'claude'), []);
  assert.deepEqual(flowIssues(flow, edit(3, { commands: ['deploy'] }), 'claude'), ['base.flow.Checks: no line for command deploy']);
  assert.match(flowIssues(flow, edit(4, { threshold: 11 }), 'claude')[0], /^base\.flow\.stages\[4\]\.threshold: /);
  assert.match(flowIssues(flow, edit(0, { model: null as unknown as string }), 'claude')[0], /^base\.flow\.stages\[0\]\.model: /);
});

const renamed = (flow: BenchFlow, from: string, to: string): BenchFlow => ({
  ...flow,
  stages: flow.stages.map((s) => (s.name === from ? { ...s, name: to } : s)),
  transitions: flow.transitions.map((t) => ({ ...t, from: t.from === from ? to : t.from, to: t.to === from ? to : t.to })),
});

test('flowIssues: the experiment owns its structure: a renamed, added, reordered or agent-less stage and a removed transition pass (#1077)', () => {
  const flow = flowOf(copyFlow(benchComb(), 'bench', NOW));
  assert.deepEqual(flowIssues(flow, renamed(flow, 'Plan', 'Design'), 'claude'), []);
  const router: BenchStage = { name: 'Router', prompt: '/route {id}', agent: 'claude', verdicts: ['spec', 'plan'] };
  const routed: BenchFlow = {
    ...flow, entry: 'Router', stages: [router, ...flow.stages],
    transitions: [{ from: 'Router', to: 'Spec', when: 'verdict', verdict: 'spec' }, { from: 'Router', to: 'Plan', when: 'verdict', verdict: 'plan' }, ...flow.transitions],
  };
  assert.deepEqual(flowIssues(flow, routed, 'claude'), []);
  assert.deepEqual(flowIssues(flow, { ...flow, transitions: flow.transitions.filter((t) => !(t.from === 'Review' && t.verdict === 'failed')) }, 'claude'), []);
  assert.deepEqual(flowIssues(flow, { ...flow, stages: [...flow.stages].reverse() }, 'claude'), []);
  assert.deepEqual(flowIssues(flow, { ...flow, stages: [...flow.stages, { name: 'Extra', prompt: '/x {id}' }] }, 'claude'), []);
});

test("flowIssues: a structural problem answers alone, as the config's parser words it, under base.flow (#1077)", () => {
  const flow = flowOf(copyFlow(benchComb(), 'bench', NOW));
  const plus = (extra: BenchFlow['transitions'][number]): BenchFlow => ({ ...flow, transitions: [...flow.transitions, extra], copiedAt: 'changed too' });
  assert.equal(flow.transitions.length, 9);
  assert.deepEqual(flowIssues(flow, plus({ from: 'Ghost', to: 'end', when: 'done' }), 'claude'), ['base.flow.transitions[9].from: names no stage']);
  assert.deepEqual(flowIssues(flow, plus({ from: 'Spec', to: 'end', when: 'verdict', verdict: 'maybe' }), 'claude'), ['base.flow.transitions[9].verdict: names a verdict "Spec" cannot give: it has none']);
  assert.deepEqual(flowIssues(flow, plus(flow.transitions[0]), 'claude'), ['base.flow.transitions[9]: repeats the "from", "when" and "verdict" of an earlier transition']);
  assert.deepEqual(flowIssues(flow, plus({ from: 'Spec', to: 'Spec', when: 'feedback' }), 'claude'), ['base.flow.transitions[9].when: "feedback" needs "Spec" to have "approval"']);
});

test("flowIssues: a stage the wait replaced is the parser's to refuse, alone (#1191)", () => {
  const flow = flowOf(copyFlow(benchComb(), 'bench', NOW));
  const gate: BenchStage = { name: 'Gate', approval: true };
  assert.match(flowIssues(flow, { ...flow, stages: [...flow.stages, gate] }, 'claude').join('|'), /^base\.flow\.stages\[6\]\.approval: needs a "prompt" or a skill: [^|]*$/);
});

test("flowIssues: the run's rules, a command with no line and a changed copy record answer together (#1077)", () => {
  const flow = flowOf(copyFlow(benchComb(), 'bench', NOW));
  const stages: BenchStage[] = [
    ...flow.stages.map((s) => {
      if (s.name === 'Spec') return { ...s, maxWorkers: 1 };
      if (s.name === 'Checks') return { ...s, commands: ['test', 'lint', 'deploy'] };
      return s.name === 'Done' ? { ...s, after: '5d' } : s;
    }),
    { name: 'Gate', prompt: '/gate {id}', agent: 'claude', approval: true },
    { name: 'Delivered', prompt: '/d {id}', agent: 'claude' },
  ];
  assert.deepEqual(flowIssues(flow, { ...flow, stages, copiedAt: '2020-01-01T00:00:00.000Z' }, 'claude'), [
    'base.flow.copiedAt: is when the flow was copied and cannot change',
    'base.flow.stages[0].maxWorkers: a run caps no stage',
    'base.flow.stages[5].after: would hold the run until its timeout',
    'base.flow.stages[7].name: Delivered is the stage a run holds its finished tasks in',
    'base.flow.Checks: no line for command deploy',
  ]);
  assert.deepEqual(flowIssues(flow, { ...flow, dropped: [] }, 'claude'), ['base.flow.dropped: is what the copy took out and cannot change']);
  assert.deepEqual(flowIssues(flow, { ...flow, stages: [...flow.stages, { name: '__proto__', prompt: '/p {id}' }] }, 'claude'), ['base.flow.stages[6].name: __proto__ is a name an arm cannot override']);
  const decompose: BenchStage = { name: 'decompose', action: 'skill', skill: 'decomposition', approval: true };
  assert.deepEqual(flowIssues(flow, { ...flow, stages: [...flow.stages, decompose] }, 'claude'), [], "a decomposition's gate stays, as the copy keeps it");
});

test("flowIssues: the flow's commands are the experiment's own: a new line runs a new commands stage; a blank or doubled entry does not pass (#1077)", () => {
  const flow = flowOf(copyFlow(benchComb(), 'bench', NOW));
  const ship: BenchStage = { name: 'Ship', action: 'commands', commands: ['deploy'], stopOnFailure: true, onMissing: 'fail' };
  assert.deepEqual(flowIssues(flow, { ...flow, stages: [...flow.stages, ship], commands: [...flow.commands, { name: 'deploy', line: 'make deploy' }] }, 'claude'), []);
  const commands = [...flow.commands, { name: 'test', line: 'x' }, { name: ' ', line: 'y' }, { name: 'z', line: '  ' }];
  assert.deepEqual(flowIssues(flow, { ...flow, commands }, 'claude'), [
    'base.flow.commands[2].name: must be unique',
    'base.flow.commands[3].name: must be a non-empty name',
    'base.flow.commands[4].line: must be a non-empty line',
  ]);
  // as the config's parseCommands: names compared trimmed, no control character in a name or a line
  const loose = [...flow.commands, { name: 'test ', line: 'x' }, { name: 'a\u0007', line: 'y' }, { name: 'b', line: 'make\u001b]0;x' }];
  assert.deepEqual(flowIssues(flow, { ...flow, commands: loose }, 'claude'), [
    'base.flow.commands[2].name: must be unique',
    'base.flow.commands[3].name: must not contain control characters',
    'base.flow.commands[4].line: must not contain control characters',
  ]);
});

test('withAgents freezes the default agent on a stage that runs one and has none, and leaves every other stage as it is (#1077)', () => {
  const flow = flowOf(copyFlow(benchComb(), 'bench', NOW));
  const added = withAgents({ ...flow, stages: [...flow.stages, { name: 'Extra', prompt: '/x {id}' }, { name: 'Wait' }] }, 'codex');
  assert.deepEqual(added.stages.slice(-2), [{ name: 'Extra', prompt: '/x {id}', agent: 'codex' }, { name: 'Wait' }]);
  assert.deepEqual(added.stages.slice(0, -2), flow.stages, 'a stage with its own agent keeps it');
});

test('overrideIssues: an override must name a stage of the flow, a command of the flow and fields that fit the stage action (#536)', () => {
  const flow = flowOf(copyFlow(benchComb(), 'bench', NOW));
  assert.deepEqual(overrideIssues(flow, { Spec: { agent: 'claude', model: null, prompt: 'x' }, Plan: { skill: 'build' }, Checks: { commands: ['lint'] }, Review: { judge: { agent: 'codex' }, threshold: 5 } }), []);
  assert.deepEqual(overrideIssues(flow, {}), []);
  assert.match(overrideIssues(flow, { Nope: { agent: 'claude' } })[0], /Nope: no such stage/);
  assert.match(overrideIssues(flow, { Checks: { commands: ['deploy'] } })[0], /Checks: no line for command deploy/);
  assert.match(overrideIssues(flow, { Checks: { agent: 'claude' } })[0], /Checks: agent does not fit/);
  assert.match(overrideIssues(flow, { Spec: { skill: 'x' } })[0], /Spec: skill does not fit/);
  assert.match(overrideIssues(flow, { Plan: { commands: ['test'] } })[0], /Plan: commands does not fit/);
  assert.match(overrideIssues(flow, { Spec: { threshold: 3 } })[0], /Spec: threshold does not fit/);
  assert.match(overrideIssues(flow, { Done: { model: 'opus' } })[0], /Done: model does not fit/);
});

test('flowIssues: a field the stage action does not take is refused by the parser (#536, #1077)', () => {
  const flow = flowOf(copyFlow(benchComb(), 'bench', NOW));
  const edit = (i: number, patch: Partial<BenchStage>): BenchFlow => ({ ...flow, stages: flow.stages.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  assert.deepEqual(flowIssues(flow, edit(3, { agent: 'claude' }), 'claude'), ['base.flow.stages[3].agent: cannot be combined with "action"']);
  assert.deepEqual(flowIssues(flow, edit(0, { threshold: 3 }), 'claude'), ['base.flow.stages[0].threshold: needs "action": "evaluate"']);
});

test('a copied flow never holds a stage named __proto__, which arms could not override (#536)', () => {
  const refused = copyFlow(benchComb([...BENCH_STAGES, { name: '__proto__', from: {} }]), 'bench', NOW);
  assert.match((refused as { refused: string }).refused, /__proto__/);
});

test('a stage copies without maxWorkers, recorded as dropped (#536)', () => {
  const flow = flowOf(copyFlow(benchComb([{ ...BENCH_STAGES[0], maxWorkers: 0 }, ...BENCH_STAGES.slice(1)]), 'bench', NOW));
  assert.ok(!('maxWorkers' in flow.stages[0]));
  assert.ok(flow.dropped.includes('Spec.maxWorkers'));
});

const combOf = (stages: Stage[], transitions: Transition[]): ReturnType<typeof benchComb> =>
  ({ ...benchComb(), comb: { ...benchComb().comb, flows: mainFlows(stages, transitions) } });
const refusedOf = (result: ReturnType<typeof copyFlow>): string => {
  assert.ok('refused' in result, JSON.stringify(result));
  return result.refused;
};
const CI: Stage = { name: 'CI', from: {}, action: 'wait', conditions: ['ci'], ciChecks: 'all', rerunOnce: false };
const CI_STAGES: Stage[] = [{ name: 'Dev', from: {}, prompt: '/hive:build {id}' }, CI, { name: 'In Review', from: {}, prompt: '/hive:pr {id}' }];
const CI_TRANSITIONS: Transition[] = [
  { from: 'Dev', to: 'CI', when: 'done', maxTries: 2 },
  { from: 'CI', to: 'In Review', when: 'passed', prompt: 'CI is green: {id}' },
  { from: 'CI', to: 'Dev', when: 'ciFailed' },
  { from: 'In Review', to: 'end', when: 'done' },
];

test('a wait checking ci alone is skipped: what entered it goes to its passed exit, with the exit prompt unless it has its own, listed as skipped (#672)', () => {
  const flow = flowOf(copyFlow(combOf(CI_STAGES, CI_TRANSITIONS), 'bench', NOW));
  assert.deepEqual(flow.stages.map((s) => s.name), ['Dev', 'In Review']);
  assert.deepEqual(flow.transitions, [
    { from: 'Dev', to: 'In Review', when: 'done', maxTries: 2, prompt: 'CI is green: {id}' },
    { from: 'In Review', to: 'end', when: 'done' },
  ]);
  assert.deepEqual(flow.dropped, ['CI (waits for ci): skipped']);
  const own = CI_TRANSITIONS.map((t) => (t.from === 'Dev' ? { ...t, prompt: 'mine {id}', session: 'new' as const } : t));
  assert.deepEqual(flowOf(copyFlow(combOf(CI_STAGES, own), 'bench', NOW)).transitions[0], { from: 'Dev', to: 'In Review', when: 'done', maxTries: 2, prompt: 'mine {id}', session: 'new' });
});

test('a wait checking ci alone refuses the copy with no passed exit, a passed exit into another wait, a session that continues it, or a doubled exit (#672)', () => {
  const noPassed = CI_TRANSITIONS.filter((t) => t.when !== 'passed');
  assert.match(refusedOf(copyFlow(combOf(CI_STAGES, noPassed), 'bench', NOW)), /stage CI waits for ci and has no passed or merged exit/);
  const second: Stage = { ...CI, name: 'CI2' };
  const chained = [...CI_TRANSITIONS.map((t) => (t.from === 'CI' && t.when === 'passed' ? { ...t, to: 'CI2' } : t)), { from: 'CI2', to: 'In Review', when: 'passed' as const }];
  assert.match(refusedOf(copyFlow(combOf([...CI_STAGES, second], chained), 'bench', NOW)), /stage CI passes into CI2, which a run skips too/);
  const resumes: Transition = { from: 'In Review', to: 'Dev', when: 'verdict', verdict: 'changes', session: { continueOf: 'CI' } };
  assert.match(refusedOf(copyFlow(combOf(CI_STAGES, [...CI_TRANSITIONS, resumes]), 'bench', NOW)), /In Review → Dev continues the session of CI/);
  const doubled: Transition = { from: 'Dev', to: 'In Review', when: 'done' };
  assert.match(refusedOf(copyFlow(combOf(CI_STAGES, [...CI_TRANSITIONS, doubled]), 'bench', NOW)), /stage Dev has two exits on done/);
});

// #1190: built from the types, since the parser admits ci, reviews and merge only as their nodes land
const DEV: Stage = { name: 'Dev', from: {}, prompt: '/hive:build {id}' };
const SHIP: Stage = { name: 'Ship', from: {}, prompt: '/ship {id}' };
const PR: Stage = {
  name: 'PR', from: {}, action: 'wait', conditions: ['approval', 'ci', 'reviews', 'merge'], reviewsExcept: ['o/site'],
  ciChecks: 'list', checks: ['test'], rerunOnce: true, timeout: '30m', queueTimeout: '10m',
};
const PR_STAGES: Stage[] = [DEV, PR, SHIP];
const PR_TRANSITIONS: Transition[] = [
  { from: 'Dev', to: 'PR', when: 'done' },
  { from: 'PR', to: 'Ship', when: 'passed' },
  { from: 'PR', to: 'Dev', when: 'feedback', prompt: 'Fix: {feedback}' },
  { from: 'PR', to: 'Dev', when: 'ciFailed', maxTries: 3 },
  { from: 'PR', to: 'Dev', when: 'changesRequested' },
  { from: 'PR', to: 'end', when: 'merged' },
  { from: 'Ship', to: 'end', when: 'done' },
];
const SOLO: Stage = { name: 'PR', from: {}, action: 'wait', conditions: ['ci', 'merge'], ciChecks: 'all', rerunOnce: false };

test('a wait that checks approval copies with that condition alone; the other conditions, their keys and their transitions go (#1190)', () => {
  const flow = flowOf(copyFlow(combOf(PR_STAGES, PR_TRANSITIONS), 'bench', NOW));
  assert.deepEqual(flow.stages[1], { name: 'PR', action: 'wait', conditions: ['approval'] });
  assert.deepEqual(flow.transitions, [PR_TRANSITIONS[0], PR_TRANSITIONS[1], PR_TRANSITIONS[2], PR_TRANSITIONS[6]]);
  assert.deepEqual(flow.dropped, ['PR.conditions: ci, reviews, merge', 'PR → Dev (ciFailed)', 'PR → Dev (changesRequested)', 'PR → end (merged)']);
});

test('a kept wait whose only positive exit is merged leaves through passed, to the same target (#1190)', () => {
  const wait: Stage = { name: 'PR', from: {}, action: 'wait', conditions: ['approval', 'merge'] };
  const flow = flowOf(copyFlow(combOf([DEV, wait], [PR_TRANSITIONS[0], { from: 'PR', to: 'end', when: 'merged', label: 'shipped' }]), 'bench', NOW));
  assert.deepEqual(flow.transitions, [PR_TRANSITIONS[0], { from: 'PR', to: 'end', when: 'passed', label: 'shipped' }]);
  assert.deepEqual(flow.dropped, ['PR.conditions: merge', 'PR → end (merged): taken as passed']);
});

test('a wait that checks approval alone copies as it is, with or without a passed exit (#1190)', () => {
  const wait: Stage = { name: 'PR', from: {}, action: 'wait', conditions: ['approval'] };
  for (const transitions of [PR_TRANSITIONS.slice(0, 3), [PR_TRANSITIONS[0]]]) {
    const flow = flowOf(copyFlow(combOf([DEV, wait, SHIP], transitions), 'bench', NOW));
    assert.deepEqual(flow.stages[1], { name: 'PR', action: 'wait', conditions: ['approval'] });
    assert.deepEqual([flow.transitions, flow.dropped], [transitions, []]);
  }
});

test('a wait with no approval is skipped through its passed exit, or through merged when it has no other (#1190)', () => {
  const both: Transition[] = [
    { from: 'Dev', to: 'PR', when: 'done', maxTries: 2 }, { from: 'PR', to: 'Ship', when: 'passed', prompt: 'Merged: {id}' },
    { from: 'PR', to: 'Dev', when: 'ciFailed' }, { from: 'PR', to: 'end', when: 'merged' }, { from: 'Ship', to: 'end', when: 'done' },
  ];
  const flow = flowOf(copyFlow(combOf([DEV, SOLO, SHIP], both), 'bench', NOW));
  assert.deepEqual(flow.stages.map((s) => s.name), ['Dev', 'Ship']);
  assert.deepEqual(flow.transitions, [{ from: 'Dev', to: 'Ship', when: 'done', maxTries: 2, prompt: 'Merged: {id}' }, { from: 'Ship', to: 'end', when: 'done' }]);
  assert.deepEqual(flow.dropped, ['PR (waits for ci, merge): skipped']);
  const merged = flowOf(copyFlow(combOf([DEV, SOLO], [{ from: 'Dev', to: 'PR', when: 'done' }, { from: 'PR', to: 'end', when: 'merged' }]), 'bench', NOW));
  assert.deepEqual([merged.stages.map((s) => s.name), merged.transitions], [['Dev'], [{ from: 'Dev', to: 'end', when: 'done' }]]);
  assert.deepEqual(merged.dropped, ['PR (waits for ci, merge): skipped']);
});

test('a skipped wait refuses the copy with no positive exit, an exit into another skipped stage, a session that continues it, or a doubled exit (#1190)', () => {
  const into: Transition = { from: 'Dev', to: 'PR', when: 'done' };
  const passed: Transition = { from: 'PR', to: 'Ship', when: 'passed' };
  const failed: Transition = { from: 'PR', to: 'Dev', when: 'ciFailed' };
  const refused = (stages: Stage[], transitions: Transition[]): string => refusedOf(copyFlow(combOf(stages, transitions), 'bench', NOW));
  assert.match(refused([DEV, SOLO, SHIP], [into, failed]), /stage PR waits for ci, merge and has no passed or merged exit to skip it by/);
  const second: Stage = { ...SOLO, name: 'Merge', conditions: ['merge'] };
  assert.match(refused([DEV, SOLO, second, SHIP], [into, { ...passed, to: 'Merge' }, { ...passed, from: 'Merge' }]), /stage PR passes into Merge, which a run skips too/);
  assert.match(refused([DEV, SOLO, CI, SHIP], [into, { ...passed, to: 'CI' }, { from: 'CI', to: 'Ship', when: 'passed' }]), /stage PR passes into CI, which a run skips too/);
  assert.match(refused([DEV, SOLO, SHIP], [into, passed, { from: 'Ship', to: 'Dev', when: 'done', session: { continueOf: 'PR' } }]), /Ship → Dev continues the session of PR/);
  assert.match(refused([DEV, SOLO, SHIP], [into, passed, { from: 'Dev', to: 'Ship', when: 'done' }]), /stage Dev has two exits on done/);
});

test('a copy keeps every gate, its approved and feedback exits as they are, and lists none of them as dropped (#1090)', () => {
  const stages: Stage[] = [
    { name: 'Router', from: {}, prompt: '/route {id}', verdicts: ['decompose', 'spec'] },
    { name: 'decompose', from: {}, action: 'skill', skill: 'decomposition', approval: true },
    { name: 'Spec', from: {}, prompt: '/hive:spec {id}', approval: true },
  ];
  const transitions: Transition[] = [
    { from: 'Router', to: 'decompose', when: 'verdict', verdict: 'decompose' }, { from: 'Router', to: 'Spec', when: 'verdict', verdict: 'spec' },
    { from: 'decompose', to: 'Spec', when: 'approved' }, { from: 'Spec', to: 'end', when: 'approved' }, { from: 'Spec', to: 'Spec', when: 'feedback' },
  ];
  const flow = flowOf(copyFlow(combOf(stages, transitions), 'bench', NOW));
  assert.deepEqual([flow.stages[1].approval, flow.stages[2].approval], [true, true]);
  assert.deepEqual(flow.transitions.slice(2), transitions.slice(2));
  assert.deepEqual(flow.dropped, []);
});

test('flowIssues: approval stands on a prompt stage; manualApproval only next to approval (#1090)', () => {
  const flow = flowOf(copyFlow(benchComb(), 'bench', NOW));
  const plus = (stage: BenchStage): BenchFlow => ({ ...flow, stages: [...flow.stages, stage] });
  assert.deepEqual(flowIssues(flow, plus({ name: 'Gate', prompt: '/gate {id}', agent: 'claude', approval: true }), 'claude'), []);
  assert.deepEqual(flowIssues(flow, plus({ name: 'Gate', prompt: '/gate {id}', agent: 'claude', approval: true, manualApproval: true }), 'claude'), []);
  assert.deepEqual(flowIssues(flow, plus({ name: 'Gate', prompt: '/gate {id}', agent: 'claude', manualApproval: true }), 'claude'), [
    'base.flow.stages[6].manualApproval: only a stage with approval waits for a person',
  ]);
});

test('entry: a draft may set it to a stage of the copy; a stage the copy lacks or Delivered gives its message (#672)', () => {
  const flow = flowOf(copyFlow(benchComb(), 'bench', NOW));
  assert.deepEqual(entryIssues(flow), [], 'absent is the first stage');
  assert.deepEqual(flowIssues(flow, { ...flow, entry: 'Plan' }, 'claude'), []);
  assert.deepEqual(flowIssues(flow, { ...flow, entry: 'Nope' }, 'claude'), ['base.flow.entry: no such stage in the flow']);
  assert.deepEqual(flowIssues(flow, { ...flow, entry: 'Delivered' }, 'claude'), ['base.flow.entry: Delivered is where a run holds its finished tasks']);
});

test('flowIssues takes a wait that checks approval, manual or not, and the copy of one that checked more (#1190)', () => {
  const flow = flowOf(copyFlow(benchComb(), 'bench', NOW));
  const wait: BenchStage = { name: 'Wait', action: 'wait', conditions: ['approval'] };
  for (const stage of [wait, { ...wait, manualApproval: true as const }]) assert.deepEqual(flowIssues(flow, { ...flow, stages: [...flow.stages, stage] }, 'claude'), []);
  const narrowed = flowOf(copyFlow(combOf(PR_STAGES, PR_TRANSITIONS), 'bench', NOW));
  assert.deepEqual(flowIssues(narrowed, narrowed, 'claude'), []);
});

test('runIssues refuses a wait that checks anything but approval, and a manual approval on one that checks none (#1190)', () => {
  const only = 'base.flow.stages[2].conditions: a run has no PR, so a wait checks approval only';
  assert.deepEqual(runIssues({ name: 'Wait', action: 'wait', conditions: ['approval', 'merge'], manualApproval: true }, 2), [only]);
  assert.deepEqual(runIssues({ name: 'Wait', action: 'wait', conditions: ['ci'], manualApproval: true }, 2), [
    only, 'base.flow.stages[2].manualApproval: only a stage with approval waits for a person',
  ]);
});

test('runIssues refuses a manualApproval that is not true, which the run would read as its own to press (#1190)', () => {
  for (const manualApproval of ['true', 1, null, false]) {
    const stage = { name: 'Wait', action: 'wait', conditions: ['approval'], manualApproval } as unknown as BenchStage; // a draft's JSON holds anything
    assert.deepEqual(runIssues(stage, 2), ['base.flow.stages[2].manualApproval: must be true or absent'], String(manualApproval));
  }
});

test('a stage copies without the merge its approval does, recorded as dropped; the tasks it creates stay (#1240)', () => {
  const stages = BENCH_STAGES.map((s): Stage => (s.name === 'Build' ? { ...s, onApprove: ['createTasks', 'merge'] } : s));
  const flow = flowOf(copyFlow(benchComb(stages), 'bench', NOW));
  assert.deepEqual([flow.stages[2].onApprove, flow.dropped.includes('Build.onApprove: merge')], [['createTasks'], true]);
  assert.ok(!('onApprove' in flow.stages[0]));
});
