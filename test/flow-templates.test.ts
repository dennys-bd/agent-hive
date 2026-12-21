import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseConfig } from '../src/config.js';
import { buildFlow, defaultOptions, FLOW_TEMPLATES, freeName, stageNames, templateStages, type DoneChoice, type TemplateId, type TemplateOptions, type TemplateSource } from '../src/flow-templates.js';
import { END, type Flow, type Stage, type Transition } from '../src/types.js';
import { combConfig, GITHUB_ENTRY } from './fakes.js';

const CONTEXT = { name: 'delivery', taken: [], agent: 'claude' } as const;
const build = (id: TemplateId, options: Partial<TemplateOptions> = {}, taken: readonly string[] = []): Flow => buildFlow(id, { ...defaultOptions(), ...options }, { ...CONTEXT, taken });
const stage = (flow: Flow, name: string): Stage => flow.stages.find((s) => s.name === name)!;
const route = (flow: Flow, from: string, when: string, verdict?: string): Transition | undefined => flow.transitions.find((t) => t.from === from && t.when === when && t.verdict === verdict);
const names = (flow: Flow): string[] => flow.stages.map((s) => s.name);

test('the catalog lists delivery, exploratory and discovery, and discovery has no builder yet (#368)', () => {
  assert.deepEqual(FLOW_TEMPLATES.map((t) => [t.id, t.build !== undefined]), [['delivery', true], ['exploratory', true], ['discovery', false]]);
  assert.deepEqual(templateStages('discovery', defaultOptions()), []);
  assert.throws(() => build('discovery'), /"discovery" has no flow yet/);
});

test('every option of both templates, under each Done choice, with no source and with one, passes the parser (#368)', () => {
  const source: TemplateSource = {
    columns: { spec: { from: ['Ready'], move: 'Doing' }, uiDesign: { from: [], move: 'Doing' }, dev: { from: ['Doing', 'Blocked'], move: 'Doing' }, review: { from: ['Review'], move: 'Review' }, done: { from: ['Done'], move: 'Done' } },
    end: 'archive',
  };
  const flags = ['uiDesign', 'ci', 'evaluate', 'reviews', 'merge'] as const;
  let built = 0;
  for (const id of ['delivery', 'exploratory'] as const) for (const done of ['delete', 'rest', 'none'] as const satisfies readonly DoneChoice[]) for (const isFed of [false, true]) {
    for (let bits = 0; bits < 2 ** flags.length; bits += 1) {
      const on = Object.fromEntries(flags.map((flag, i) => [flag, (bits & (1 << i)) !== 0])) as Pick<TemplateOptions, (typeof flags)[number]>;
      const flow = { ...build(id, { ...on, done, sources: isFed ? { [GITHUB_ENTRY.name]: source } : {} }), name: 'main' }; // the fixture's source enters there
      const sources = isFed ? [{ ...GITHUB_ENTRY, switchAt: 'Dev' }] : [];
      assert.deepEqual(parseConfig(combConfig({ flows: [flow], sources })).comb.flows, [flow], JSON.stringify({ id, done, isFed, ...on }));
      built += 1;
    }
  }
  assert.equal(built, 384);
});

test('UI Design adds the verdict and the brief to Spec, opens the designer and comes back to Spec\'s own session (#368)', () => {
  const flow = build('delivery', { uiDesign: true });
  assert.deepEqual(names(flow), ['Spec', 'UI Design', 'Plan', 'Dev', 'CI', 'In Review', 'Done']);
  assert.deepEqual(stage(flow, 'Spec').verdicts, ['bounded', 'plan', 'ui-design']);
  assert.match(stage(flow, 'Spec').prompt!, /^\/hive:spec\n\nDecide whether this task needs its screens designed/);
  for (const part of [/The default is no/, /a new screen or user flow/, /real alternatives/, /an ambiguity in the task/, /Architecture .* is settled in the spec/, /`Open points:`[\s\S]*`feasibility:`/, /save it with hive_handoff, kind "designBrief"[\s\S]*"ui-design"/]) assert.match(stage(flow, 'Spec').prompt!, part);
  const design = stage(flow, 'UI Design');
  assert.deepEqual([design.specializedAgent, design.clearSession], ['hive:designer', true]);
  assert.match(design.prompt!, /\{result\.designBrief\}[\s\S]*save it with hive_handoff, kind "design"[\s\S]*hive_done/);
  for (const prompt of [stage(flow, 'Spec').prompt!, design.prompt!]) assert.doesNotMatch(prompt, /the result \{|"<the /, 'no shipped prompt describes a format (#1262)');
  assert.doesNotMatch(design.prompt!, /designHandoff/);
  assert.equal(route(flow, 'Spec', 'verdict', 'ui-design')?.to, 'UI Design');
  const back = route(flow, 'UI Design', 'done');
  assert.deepEqual([back?.to, back?.session], ['Spec', { continueOf: 'Spec' }]);
  assert.match(back!.prompt!, /\{result\.design\}/);
  assert.doesNotMatch(back!.prompt!, /designHandoff/);
  assert.doesNotMatch(design.prompt!, /rounds/);
  assert.match(back!.prompt!, /then continue the spec\. A bounded task that grew moves to architectural, never the other way\./);
  assert.match(back!.prompt!, /"ui-design" and a new brief, kind "designBrief", again only for a question this design itself opened/);
  assert.deepEqual(stage(build('delivery'), 'Spec').verdicts, ['bounded', 'plan'], 'off: Spec knows nothing of it');
  assert.doesNotMatch(stage(build('delivery'), 'Spec').prompt!, /designBrief|ui-design|Open points/);
});

test('CI off hands Dev\'s done to the stage after it, and no transition names CI (#368)', () => {
  const off = build('delivery', { ci: false });
  assert.equal(route(off, 'Dev', 'done')?.to, 'In Review');
  assert.equal(off.transitions.some((t) => t.from === 'CI' || t.to === 'CI'), false);
  assert.equal(route(build('delivery', { ci: false, evaluate: true }), 'Dev', 'done')?.to, 'Evaluate');
});

test('Evaluate runs two reviewers and a judge on the context\'s agent at threshold 7, and a failure goes back to Dev\'s session twice (#368)', () => {
  const flow = buildFlow('delivery', { ...defaultOptions(), evaluate: true }, { ...CONTEXT, agent: 'codex' });
  const evaluate = stage(flow, 'Evaluate');
  assert.deepEqual([evaluate.action, evaluate.threshold, evaluate.judge], ['evaluate', 7, { agent: 'codex' }]);
  assert.deepEqual(evaluate.reviewers?.map((r) => [r.agent, r.specializedAgent]), [['codex', 'hive:code-reviewer'], ['codex', 'hive:security-reviewer']]);
  assert.equal(evaluate.rubric?.split('\n').length, 3);
  assert.doesNotMatch(evaluate.rubric!, /\{/, 'the judged agent writes the result: none of it reads as the rubric');
  assert.equal(route(flow, 'CI', 'passed')?.to, 'Evaluate');
  assert.equal(route(flow, 'Evaluate', 'verdict', 'passed')?.to, 'In Review');
  assert.deepEqual(route(flow, 'Evaluate', 'verdict', 'failed'), { from: 'Evaluate', to: 'Dev', when: 'verdict', verdict: 'failed', prompt: 'The evaluation rejected the work. Fix what it found.\n\n{verdict}', maxTries: 2, session: { continueOf: 'Dev' } });
});

test('In Review checks the approval, the reviews and the merge in order; reviews adds a way back, merge none, and exploratory ignores both (#368)', () => {
  const on = { reviews: true, merge: true };
  const flow = build('delivery', on);
  assert.deepEqual(stage(flow, 'In Review').conditions, ['approval', 'reviews', 'merge']);
  assert.deepEqual(route(flow, 'In Review', 'changesRequested')?.session, { continueOf: 'Dev' });
  assert.equal(route(flow, 'In Review', 'merged'), undefined);
  const exploratory = build('exploratory', { ...on, uiDesign: true, evaluate: true });
  assert.deepEqual(names(exploratory), ['Dev', 'In Review', 'Done']);
  assert.deepEqual(stage(exploratory, 'In Review').conditions, ['approval']);
  assert.deepEqual(exploratory.transitions.map((t) => [t.from, t.when, t.to]), [['Dev', 'done', 'In Review'], ['In Review', 'passed', 'Done'], ['In Review', 'feedback', 'Dev'], ['Done', 'done', END]]);
  assert.match(stage(exploratory, 'Dev').prompt!, /^You work on this task together with the user/);
});

test('Done deletes the activity after its delay, at once with none, only rests with no way out, or is no stage at all (#368)', () => {
  for (const id of ['delivery', 'exploratory'] as const) {
    assert.deepEqual(stage(build(id), 'Done'), { name: 'Done', from: {}, action: 'deleteActivity', after: '12h' }, id);
    assert.deepEqual(stage(build(id, { after: '' }), 'Done'), { name: 'Done', from: {}, action: 'deleteActivity' }, id);
    const rest = build(id, { done: 'rest' });
    assert.deepEqual(stage(rest, 'Done'), { name: 'Done', from: {} }, id);
    assert.equal(rest.transitions.some((t) => t.from === 'Done'), false, id);
    const none = build(id, { done: 'none' });
    assert.deepEqual([names(none).includes('Done'), route(none, 'In Review', 'passed')?.to], [false, END], id);
  }
});

test('a taken stage name gets the first free number, and every transition and continued session follows it (#368)', () => {
  assert.deepEqual([freeName('Dev', []), freeName('Dev', ['Dev']), freeName('Dev', ['Dev', 'Dev 2'])], ['Dev', 'Dev 2', 'Dev 3']);
  const flow = build('delivery', { uiDesign: true }, ['Dev', 'Spec', 'Spec 2']);
  assert.deepEqual(names(flow), ['Spec 3', 'UI Design', 'Plan', 'Dev 2', 'CI', 'In Review', 'Done']);
  assert.deepEqual(stageNames('exploratory', defaultOptions(), ['Dev']), { dev: 'Dev 2', review: 'In Review', done: 'Done' });
  assert.equal(flow.transitions.some((t) => ['Dev', 'Spec'].includes(t.from) || ['Dev', 'Spec'].includes(t.to)), false);
  assert.deepEqual(route(flow, 'UI Design', 'done')?.session, { continueOf: 'Spec 3' });
  assert.deepEqual(route(flow, 'CI', 'ciFailed')?.session, { continueOf: 'Dev 2' });
});

test('a source\'s columns go on the stages, its moves on every way into a stage or on the first stage\'s start, and its end on the way out (#368)', () => {
  const work: TemplateSource = { columns: { spec: { from: ['Ready'], move: 'Doing' }, dev: { from: [], move: 'Doing' }, evaluate: { from: ['Judged'], move: 'Judged' } }, end: 'close' };
  const flow = build('delivery', { uiDesign: true, sources: { work, notes: { columns: { plan: { from: ['Todo'] } } } } });
  const move = { work: [{ type: 'move', column: 'Doing' }] };
  assert.deepEqual([stage(flow, 'Spec').from, stage(flow, 'Spec').onStart, stage(flow, 'Plan').from, stage(flow, 'Dev').from], [{ work: ['Ready'] }, move, { notes: ['Todo'] }, {}]);
  assert.deepEqual(flow.transitions.filter((t) => t.to === 'Dev').map((t) => t.sources), [move, move, move, move], 'Spec, Plan, CI and In Review into Dev');
  assert.equal(route(flow, 'UI Design', 'done')?.sources, undefined, 'the first stage moves as its agent starts');
  assert.deepEqual(route(flow, 'Done', 'done')?.sources, { work: [{ type: 'close' }] });
  assert.equal(JSON.stringify(flow).includes('Judged'), false, 'nothing is written for a hidden stage');
  assert.equal(JSON.stringify(build('delivery', { done: 'rest', sources: { work } })).includes('"close"'), false, 'a Done that only rests never ends');
  assert.deepEqual(route(build('delivery', { done: 'none', sources: { work } }), 'In Review', 'passed')?.sources, { work: [{ type: 'close' }] });
});

test('the catalog imports only types.js and its prompts, so the dashboard can bundle it (#368)', async () => {
  const imports = async (file: string): Promise<string[]> => [...(await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8')).matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(await imports('flow-templates.js'), ['./flow-template-prompts.js', './types.js']);
  assert.deepEqual(await imports('flow-template-prompts.js'), []);
});
