import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../src/ui/i18n.js';
import { emptyStage, type StageDraft } from '../src/ui/lib/settings-stages.js';
import { draftLabel, draftTitle, draftVerdicts, emptyTransition, exitLabel, isCrossFlow, retargetPatch, routeName, stageNameIn, transitionDraft, transitionFrom, transitionsProblem, triggersOf, withMainExit, withoutStage, type TransitionDraft } from '../src/ui/lib/settings-transitions.js';
import { END, type Transition, type Trigger } from '../src/types.js';
const FLOW = 'f';

// Settings › fluxo's transitions (#134): keyed by the stage drafts' ids, round-tripped to the config.
const ROWS = [{ id: 'r1', name: 'board' }];
const stage = (name: string, extra: Partial<StageDraft> = {}): StageDraft => ({ ...emptyStage(FLOW), name, ...extra });
const STAGES = [stage('Build', { prompt: '/b' }), stage('Checks', { action: 'commands', commands: ['lint'] }), stage('PR', { action: 'wait', conditions: ['approval'] })];
const back: Transition = {
  from: 'Checks', to: 'Build', when: 'verdict', verdict: 'failed', maxTries: 3, prompt: 'Fix:\n\n{verdict}', session: { continueOf: 'Build' }, label: 'falhou', sources: { board: [{ type: 'move', column: 'In progress' }] },
};

test('an evaluate draft gives the fixed verdicts, fires verdict only, and its pills read aprovou / reprovou (#877)', () => {
  setLanguage('pt');
  const evaluate: StageDraft = { ...emptyStage(FLOW), id: 'e', name: 'eval', action: 'evaluate' };
  assert.deepEqual([draftVerdicts(evaluate), triggersOf(evaluate)], [['passed', 'failed'], ['verdict']]);
  const failed = { ...emptyTransition(evaluate, [evaluate]), verdict: 'failed', maxTries: '3' };
  assert.equal(draftLabel(failed, [evaluate]), 'reprovou · 3x');
});

test('a transition round-trips through its draft, keyed by stage ids, so a stage renamed while edited keeps its arrows (#134)', () => {
  const draft = transitionDraft(back, STAGES, ROWS);
  assert.deepEqual([draft.from, draft.to, draft.session, draft.maxTries, draft.sources], [STAGES[1].id, STAGES[0].id, { continueOf: STAGES[0].id }, '3', { r1: back.sources?.board }]);
  assert.deepEqual(transitionFrom(draft, STAGES, ROWS), back);
  const renamed = STAGES.map((s) => (s.name === 'Build' ? { ...s, name: 'Code' } : s));
  assert.deepEqual([transitionFrom(draft, renamed, ROWS).to, transitionFrom(draft, renamed, ROWS).session], ['Code', { continueOf: 'Code' }]);
  const plain = transitionDraft({ from: 'PR', to: 'end', when: 'feedback' }, STAGES, ROWS);
  assert.deepEqual(transitionFrom({ ...plain, maxTries: '2', verdict: 'x', label: ' ' }, STAGES, ROWS), { from: 'PR', to: 'end', when: 'feedback' }, 'tries and a verdict go only where they belong; a blank label is no key');
});

test('a new transition leaves its stage for the next one, or end after the last: passed out of a wait, the passed verdict after commands, done otherwise; a removed stage takes its arrows along (#134)', () => {
  assert.deepEqual([emptyTransition(STAGES[0], STAGES).to, emptyTransition(STAGES[0], STAGES).when], [STAGES[1].id, 'done']);
  assert.deepEqual([emptyTransition(STAGES[1], STAGES).when, emptyTransition(STAGES[1], STAGES).verdict], ['verdict', 'passed']);
  assert.deepEqual([emptyTransition(STAGES[2], STAGES).to, emptyTransition(STAGES[2], STAGES).when], ['end', 'passed']);
  const drafts = [transitionDraft(back, STAGES, ROWS), transitionDraft({ from: 'PR', to: 'end', when: 'passed' }, STAGES, ROWS)];
  assert.deepEqual(withoutStage(drafts, STAGES[0].id).map((d) => d.from), [STAGES[2].id]);
});

test('the verdicts and triggers a stage offers, a pill\'s words, and the form\'s own refusal (#134)', () => {
  setLanguage('pt');
  assert.deepEqual([[...draftVerdicts(stage('a', { prompt: '/x', verdicts: ['ok'] }))], [...draftVerdicts(STAGES[1])], [...draftVerdicts(STAGES[2])]], [['ok'], ['passed', 'failed'], []]);
  assert.deepEqual([triggersOf(stage('a', { prompt: '/x', verdicts: ['ok'] })), triggersOf(STAGES[1]), triggersOf(STAGES[2])], [['done', 'verdict'], ['verdict'], ['passed', 'feedback']]);
  assert.deepEqual(triggersOf(stage('w', { action: 'wait', approval: true })), ['passed', 'feedback', 'ciFailed', 'changesRequested'], 'a wait fires passed, then each checked condition\'s trigger in order (#1187)');
  assert.deepEqual([triggersOf(stage('w', { action: 'wait', conditions: ['merge'] })), triggersOf(stage('c', { action: 'commands', approval: true }))], [['passed', 'merged'], ['verdict']], 'approval counts only on an agent stage');
  const draft = transitionDraft(back, STAGES, ROWS);
  assert.equal(draftLabel({ ...draft, label: '' }, STAGES), 'falhou · 3x');
  assert.equal(transitionsProblem([draft], STAGES), undefined);
});

test('withMainExit swaps a stage\'s done exits to approved and back as approval moves, keeps its verdict and feedback exits and every other stage\'s, and returns a new list (#918)', () => {
  const plan = stage('Plan', { prompt: '/p', verdicts: ['redo'] });
  const approving = { ...plan, approval: true };
  const stages = [plan, ...STAGES];
  const exit = (from: StageDraft, when: Trigger, extra: Partial<TransitionDraft> = {}): TransitionDraft => ({ ...emptyTransition(from, stages), when, ...extra });
  const list = [exit(plan, 'done', { maxTries: '2' }), exit(plan, 'verdict', { verdict: 'redo', to: plan.id }), exit(STAGES[0], 'done')];
  const on = withMainExit(list, plan, approving);
  assert.deepEqual(on.map((d) => d.when), ['approved', 'verdict', 'done']);
  assert.equal(on[0].maxTries, '2', 'kept in the draft; transitionFrom drops it on a non-automatic trigger');
  assert.notEqual(on, list);
  assert.equal(on[1], list[1], 'an exit it does not swap is the same object');
  assert.deepEqual(list.map((d) => d.when), ['done', 'verdict', 'done'], 'the input is not mutated');
  const off = withMainExit([...on, exit(plan, 'feedback', { to: plan.id })], approving, plan);
  assert.deepEqual(off.map((d) => d.when), ['done', 'verdict', 'done', 'feedback'], 'feedback stays for the save check to point at');
});

test('withMainExit follows a stage into a wait and out of it, whatever it was, and leaves its other exits; any other change moves nothing (#1187)', () => {
  const dev = stage('Dev', { prompt: '/d', verdicts: ['big'] });
  const as = (extra: Partial<StageDraft>): StageDraft => ({ ...dev, ...extra });
  const wait = as({ action: 'wait' });
  const exits = (...list: [Trigger, string?][]): TransitionDraft[] => list.map(([when, verdict = '']) => ({ ...emptyTransition(dev, [dev]), when, verdict }));
  const swapped = (list: TransitionDraft[], before: StageDraft, after: StageDraft) => withMainExit(list, before, after).map((d) => [d.when, d.verdict]);
  assert.deepEqual(swapped(exits(['done'], ['verdict', 'big']), dev, wait), [['passed', ''], ['verdict', 'big']]);
  assert.deepEqual(swapped(exits(['approved'], ['feedback']), as({ approval: true }), wait), [['passed', ''], ['feedback', '']]);
  assert.deepEqual(swapped(exits(['verdict', 'passed'], ['verdict', 'failed']), as({ action: 'commands' }), wait), [['passed', ''], ['verdict', 'failed']]);
  assert.deepEqual(swapped(exits(['passed'], ['ciFailed']), wait, dev), [['done', ''], ['ciFailed', '']]);
  assert.deepEqual(swapped(exits(['passed']), wait, as({ action: 'evaluate' })), [['verdict', 'passed']]);
  assert.deepEqual(swapped(exits(['done']), dev, as({ action: 'commands' })), [['done', '']], 'no wait on either side: as before');
});

test('a new transition out of a wait takes the target its trigger gives: back to the nearest earlier agent stage, or on (#1187)', () => {
  const other = stage('Other', { flow: 'g', prompt: '/o' });
  const wait = stage('PR', { action: 'wait' });
  const stages = [stage('Plan', { prompt: '/p' }), stage('Dev', { action: 'skill', skill: 'new-build' }), other, stage('Checks', { action: 'commands' }), wait, stage('Done', { action: 'deleteActivity' })];
  const targetOf = (trigger?: Trigger, list = stages): string | undefined => list.find((s) => s.id === emptyTransition(wait, list, trigger).to)?.name;
  assert.deepEqual((['ciFailed', 'changesRequested', 'feedback'] as const).map((w) => targetOf(w)), ['Dev', 'Dev', 'Dev']);
  assert.deepEqual([targetOf('passed'), targetOf('merged'), targetOf()], ['Done', 'Done', 'Done']);
  assert.equal(emptyTransition(wait, stages).when, 'passed');
  assert.deepEqual([targetOf('ciFailed', stages.slice(3)), emptyTransition(wait, [wait], 'ciFailed').to], ['Done', END], 'no earlier agent stage: the next one, else the end');
});

test('transitionsProblem names the first transition the parser would refuse by its id and reason, in list order (#134, #918)', () => {
  const plan = stage('Plan', { prompt: '/p', approval: true });
  const stages = [...STAGES, plan];
  const [build, checks, pr] = STAGES;
  const draft = (from: StageDraft, extra: Partial<TransitionDraft> = {}): TransitionDraft => ({ ...emptyTransition(from, stages), ...extra });
  const problem = (...list: TransitionDraft[]) => transitionsProblem(list, stages);
  const ok = draft(build);
  assert.equal(problem(ok, draft(checks), draft(pr), draft(plan)), undefined, 'done, the passed verdict, passed and approved: each its origin\'s first trigger');
  const cases: [TransitionDraft, string][] = [
    [draft(build, { to: 'gone' }), 'ends'],
    [draft(checks, { verdict: '' }), 'verdict'],
    [draft(build, { maxTries: '0' }), 'tries'],
    [draft(build, { when: 'approved' }), 'needsApproval'],
    [draft(build, { when: 'feedback' }), 'needsApproval'],
    [draft(plan, { when: 'done' }), 'useApproved'],
    [draft(pr, { when: 'done' }), 'usePassed'],
    [draft(pr, { when: 'approved' }), 'usePassed'],
    [draft(pr, { when: 'verdict', verdict: 'passed' }), 'usePassed'],
    [draft(build, { when: 'passed' }), 'onlyWait'],
    [draft(plan, { when: 'ciFailed' }), 'onlyWait'],
    [draft(checks, { when: 'merged', verdict: '' }), 'onlyWait'],
    [draft(checks, { when: 'done', verdict: '' }), 'useVerdict'],
  ];
  for (const [d, reason] of cases) assert.deepEqual(problem(d), { id: d.id, reason }, reason);
  assert.equal(problem(draft(pr, { when: 'feedback', to: pr.id })), undefined, 'a wait takes its own feedback (#757)');
  assert.equal(problem(draft(pr, { when: 'ciFailed' })), undefined, 'a condition switched off is waitsProblem\'s to name (#1187)');
  assert.equal(problem(draft(plan, { maxTries: 'x' })), undefined, 'tries on approved never reach the file');
  const twin = { ...ok, id: 'twin' };
  assert.deepEqual(problem(ok, twin), { id: 'twin', reason: 'twin' });
  const [first, second] = [draft(plan, { when: 'done' }), draft(build, { to: 'gone' })];
  assert.deepEqual(problem(ok, first, second), { id: first.id, reason: 'useApproved' }, 'the first in list order wins');
});

test('another flow\'s stage reads <flow> · <stage> from the origin\'s side, in the title and the route; its own flow\'s and fim stay bare (#691)', () => {
  setLanguage('pt');
  const triage: StageDraft = { ...emptyStage('g'), name: 'triage' };
  const stages = [...STAGES, triage];
  const flows = [{ id: FLOW, name: 'main' }, { id: 'g', name: 'bug' }];
  const own = emptyTransition(STAGES[0], stages);
  const cross: TransitionDraft = { ...own, to: triage.id };
  assert.deepEqual([stageNameIn(stages, flows, triage.id, FLOW), stageNameIn(stages, flows, triage.id, 'g'), stageNameIn(stages, flows, END, FLOW)], ['bug · triage', 'triage', 'fim']);
  assert.equal(draftTitle(cross, stages, flows), 'Build → bug · triage · terminou');
  assert.equal(draftTitle(own, stages, flows), 'Build → Checks · terminou');
  assert.equal(routeName(cross, stages, flows, 'g'), 'main · Build → triage', 'from the destination\'s side the origin carries its flow');
  assert.deepEqual([isCrossFlow(cross, stages), isCrossFlow(own, stages), isCrossFlow({ ...cross, to: END }, stages)], [true, false, false]);
  assert.deepEqual([exitLabel({ ...own, label: ' design ' }, stages), exitLabel({ ...own, maxTries: '3' }, stages)], ['design', 'terminou'], 'the label, else the trigger, never the tries');
});

test('retargeting a transition keeps a continueOf of the origin\'s or the new target\'s flow and resets any other (#691)', () => {
  const [bug, ops] = [stage('Triage', { flow: 'g' }), stage('Deploy', { flow: 'h' })];
  const stages = [...STAGES, bug, ops];
  const from: TransitionDraft = { ...emptyTransition(STAGES[0], stages), to: STAGES[1].id };
  const of = (id: string): TransitionDraft => ({ ...from, session: { continueOf: id } });
  assert.deepEqual(retargetPatch(of(STAGES[0].id), bug.id, stages), { to: bug.id }, 'the origin\'s flow stays');
  assert.deepEqual(retargetPatch(of(bug.id), bug.id, stages), { to: bug.id }, 'the new target\'s flow stays');
  assert.deepEqual(retargetPatch(of(bug.id), ops.id, stages), { to: ops.id, session: '' }, 'a third flow resets');
  assert.deepEqual(retargetPatch(of(bug.id), END, stages), { to: END, session: '' }, 'fim has no flow, so only the origin\'s stays');
  assert.deepEqual(retargetPatch({ ...from, session: 'previous' }, ops.id, stages), { to: ops.id }, 'a keyword session is untouched');
});
