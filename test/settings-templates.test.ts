import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/config.js';
import { buildFlow, defaultOptions, type TemplateId, type TemplateOptions } from '../src/flow-templates.js';
import type { Flow, SettingsInfo, Stage, Task } from '../src/types.js';
import { draftFrom, type SettingsDraft, toSettingsBody, validateSettings } from '../src/ui/lib/settings-form.js';
import { deletionMoves } from '../src/ui/lib/settings-stages.js';
import { editedSource, seedSources, takenNames, vanishedStages, withHiddenColumns, withTemplateAdded, withTemplateReplaced } from '../src/ui/lib/settings-templates.js';
import { combConfig, GITHUB_ENTRY } from './fakes.js';

const OLD: Flow = {
  name: 'main',
  stages: [{ name: 'Triage', from: { board: ['Ready', 'Blocked'] }, prompt: 'x' }, { name: 'Dev', from: { board: ['Doing'] }, prompt: 'x' }, { name: 'Ship', from: { board: ['dev'] } }],
  transitions: [{ from: 'Triage', to: 'Dev', when: 'done' }, { from: 'Dev', to: 'Ship', when: 'done' }],
};
const BUG: Flow = { name: 'bug', stages: [{ name: 'Fix', from: { board: ['Bug'] }, prompt: 'x' }], transitions: [{ from: 'Fix', to: 'end', when: 'done' }] };
const entry = { flow: 'main', stage: 'Triage' };
const SOURCE = { ...GITHUB_ENTRY, switchAt: 'Ship', taskProps: { defaults: { workspace: 'hive', auto: true, entry }, rules: [{ field: 'Type', op: 'equals', value: 'Bug', set: { entry: { flow: 'main', stage: 'Dev' } } }] } };
const info = (flows: Flow[] = [OLD, BUG], source: object = SOURCE): SettingsInfo => ({ configured: true, home: '/home', language: 'en', tools: [], agents: [{ agent: 'claude', available: true }], config: parseConfig(combConfig({ flows, sources: [source] })) });
const build = (draft: SettingsDraft, id: TemplateId, options: Partial<TemplateOptions> = {}, flowId?: string): Flow =>
  buildFlow(id, { ...defaultOptions(), ...options }, { name: id, taken: takenNames(draft, flowId), agent: 'claude' });
const stage = (draft: Pick<SettingsDraft, 'stages'>, name: string) => draft.stages.find((s) => s.name === name)!;
const replace = (draft: SettingsDraft, id: TemplateId, moves: Record<string, string> = {}, options: Partial<TemplateOptions> = {}): SettingsDraft =>
  ({ ...draft, ...withTemplateReplaced(draft, draft.flows[0].id, build(draft, id, options, draft.flows[0].id), moves, OLD) });

test('adding a template appends a flow whose clashing stages are numbered, and the other flows stay as they were (#368)', () => {
  const draft = draftFrom(info());
  const { id, patch } = withTemplateAdded(draft, build(draft, 'delivery'));
  const next = { ...draft, ...patch };
  assert.equal(next.flows.at(-1)?.id, id);
  const body = toSettingsBody(next);
  assert.deepEqual(body.flows?.slice(0, 2), toSettingsBody(draft).flows);
  const { stages, ...flow } = build(draft, 'delivery');
  const asks = (s: Stage): boolean => s.approval === true || s.conditions?.includes('approval') === true;
  assert.deepEqual(body.flows?.[2], { ...flow, stages: stages.map((s) => (asks(s) ? { ...s, onApprove: [] } : s)) }, 'the draft sends the flow the template built, its approvals doing nothing more (#1240)');
  assert.equal(body.flows?.[2].stages[2].name, 'Dev 2');
  assert.deepEqual([body.stageMoves, body.stageRenames, validateSettings(next)], [undefined, undefined, undefined]);
});

test('replacing keeps the id and saved name of a same-named stage, and sends the tasks, switchAt and entries of the others to their destination (#368)', () => {
  const draft = draftFrom(info());
  const next = replace(draft, 'delivery', { Triage: 'Plan' }, { sources: { [draft.sources[0].id]: { columns: { spec: { from: ['Ready'] } } } } });
  assert.deepEqual([stage(next, 'Dev').id, stage(next, 'Dev').savedName], [stage(draft, 'Dev').id, 'Dev']);
  assert.equal(stage(next, 'Plan').savedName, undefined);
  const body = toSettingsBody(next);
  assert.deepEqual(body.stageMoves, { Triage: 'Plan', Ship: 'Spec' }, 'Ship has no choice: the first stage');
  assert.deepEqual([body.sources?.[0].switchAt, body.sources?.[0].taskProps.defaults.entry, body.sources?.[0].taskProps.rules[0].set.entry], ['Spec', { flow: 'main', stage: 'Plan' }, { flow: 'main', stage: 'Dev' }]);
  assert.deepEqual([body.flows?.[0].name, body.flows?.[0].stages[0].from, body.flows?.[1]], ['main', { board: ['Ready'] }, BUG]);
  assert.equal(validateSettings(next), undefined);
});

test('a second replace in one draft still knows the first one\'s vanished stages, and a stage it brings back is the saved one again (#368)', () => {
  const draft = draftFrom(info());
  const once = replace(draft, 'delivery', { Triage: 'Plan' });
  const twice = replace(once, 'exploratory', { Triage: 'In Review' });
  assert.deepEqual(toSettingsBody(twice).stageMoves, { Triage: 'In Review', Ship: 'Dev' });
  assert.deepEqual(vanishedStages(once, once.flows[0].id, build(once, 'exploratory', {}, once.flows[0].id), OLD), ['Triage', 'Ship']);
  const gone = { ...draft, ...withTemplateReplaced(draft, draft.flows[0].id, { ...BUG, name: 'main', stages: [{ name: 'Solo', from: {} }], transitions: [] }, {}, OLD) };
  assert.deepEqual(toSettingsBody(gone).stageMoves, { Triage: 'Solo', Dev: 'Solo', Ship: 'Solo' });
  const back = replace(gone, 'exploratory');
  assert.deepEqual([stage(back, 'Dev').savedName, toSettingsBody(back).stageMoves], ['Dev', { Triage: 'Dev', Ship: 'Dev' }]);
});

test('a template added after a replace numbers the names the replace took out, which the save still moves tasks from (#368)', () => {
  const spec: Flow = { name: 'main', stages: [{ name: 'Spec', from: { board: ['Ready'] } }, { name: 'Ship', from: {} }], transitions: [] };
  const source = { ...SOURCE, taskProps: { defaults: { workspace: 'hive', auto: true, entry: { flow: 'main' } }, rules: [] } };
  const draft = draftFrom(info([spec], source));
  const once = { ...draft, ...withTemplateReplaced(draft, draft.flows[0].id, build(draft, 'exploratory', {}, draft.flows[0].id), {}, spec) };
  const next = { ...once, ...withTemplateAdded(once, build(once, 'delivery')).patch };
  const body = toSettingsBody(next);
  assert.deepEqual(body.stageMoves, { Spec: 'Dev', Ship: 'Dev' });
  assert.deepEqual(body.flows?.[1].stages.map((s) => s.name), ['Spec 2', 'Plan', 'Dev 2', 'CI', 'In Review 2', 'Done 2']);
});

test('a stage with a chosen destination is not asked about again; once that destination is removed the old rule asks (#368)', () => {
  const draft = draftFrom(info());
  const tasks: Task[] = [{ item: { itemId: 'board:1', id: '1', title: 'T', body: '', url: '', source: 'board' }, stage: 'Triage', boardColumn: 'Ready', auto: true }];
  const next = replace(draft, 'delivery', { Triage: 'Plan' });
  assert.deepEqual(deletionMoves(next.stages, [OLD, BUG], toSettingsBody(next).flows!, tasks), []);
  const cut = { ...next, stages: next.stages.filter((s) => s.name !== 'Plan') };
  assert.deepEqual(toSettingsBody(cut).stageMoves, { Ship: 'Spec' });
  assert.deepEqual(deletionMoves(cut.stages, [OLD, BUG], toSettingsBody(cut).flows!, tasks), [{ stage: 'Dev', n: 1 }]);
});

test('seedSources keeps a kept stage\'s columns, gives a new one the column of its name in any case, and the rest of the replaced flow\'s to the first (#368)', () => {
  const draft = draftFrom(info());
  const row = draft.sources[0].id;
  const columns = { [row]: ['Ready', 'Blocked', 'Doing', 'dev', 'in review', 'Bug'] };
  const seeded = seedSources(draft, 'delivery', defaultOptions(), columns, draft.flows[0].id)[row].columns;
  assert.deepEqual(seeded.dev, { from: ['Doing'], move: 'dev' }, 'Dev was in the flow: its own column, and its tasks move to the one of its name');
  assert.deepEqual(seeded.review, { from: ['in review'], move: 'in review' });
  assert.deepEqual(seeded.spec, { from: ['Ready', 'Blocked', 'dev'] }, 'what only the replaced flow read; Bug is bug\'s');
  assert.deepEqual(Object.keys(seeded), ['spec', 'uiDesign', 'plan', 'dev', 'ci', 'evaluate', 'review', 'done'], 'the hidden stages too');
  const added = seedSources(draft, 'delivery', defaultOptions(), columns)[row].columns;
  assert.deepEqual([added.spec, added.dev], [{ from: [] }, { from: ['dev'], move: 'dev' }], 'nothing is replaced, so nothing is left over');
  const unread = seedSources(draft, 'delivery', defaultOptions(), {}, draft.flows[0].id)[row].columns;
  assert.deepEqual(unread.spec?.from, ['Ready', 'Blocked', 'dev'], 'with no answer from the source, the columns the draft cites');
});

test('a replaced flow does not take the column of a stage\'s name from the flow that reads it (#368)', () => {
  const draft = draftFrom(info([OLD, { ...BUG, stages: [{ ...BUG.stages[0], from: { board: ['Plan'] } }] }]));
  const row = draft.sources[0].id;
  const columns = { [row]: ['Ready', 'Plan'] };
  assert.deepEqual(seedSources(draft, 'delivery', defaultOptions(), columns, draft.flows[0].id)[row].columns.plan, { from: [], move: 'Plan' });
});

test('a stage kept under a numbered name keeps its columns when the number comes from a name given (#368)', () => {
  const two: Flow = { ...BUG, stages: [{ ...BUG.stages[0], name: 'Dev 2', from: { board: ['Plan'] } }], transitions: [] };
  const saved = draftFrom(info([OLD, two]));
  const draft = { ...saved, stages: saved.stages.filter((s) => s.name !== 'Dev') }; // deleted by hand
  const row = draft.sources[0].id;
  assert.deepEqual(seedSources(draft, 'delivery', defaultOptions(), { [row]: [] }, draft.flows[1].id, ['Dev'])[row].columns.dev, { from: ['Plan'] });
});

test('an edited source keeps the columns of a stage turned off in the first stage, and never brings back one the user took out (#368)', () => {
  const ci: Flow = { ...OLD, stages: OLD.stages.map((s) => (s.name === 'Triage' ? { ...s, name: 'CI' } : s)), transitions: [] };
  const draft = draftFrom(info([ci], { ...SOURCE, taskProps: { defaults: { workspace: 'hive', auto: true, entry: { flow: 'main' } }, rules: [] } }));
  const [row, flow, on] = [draft.sources[0].id, draft.flows[0].id, defaultOptions()];
  const off = { ...on, ci: false };
  const seeded = seedSources(draft, 'delivery', on, {}, flow)[row];
  const held = seeded.columns.ci!.from;
  assert.ok(held.length > 0);
  const edited = editedSource('delivery', on, seeded, { ...seeded, columns: { ...seeded.columns, plan: { from: ['New'] } } });
  assert.deepEqual(withHiddenColumns(draft, 'delivery', on, row, edited, flow), edited, 'nothing is off');
  const moved = withHiddenColumns(draft, 'delivery', off, row, edited, flow);
  assert.deepEqual(moved.columns.spec?.from, [...seeded.columns.spec!.from, ...held]);
  const without = editedSource('delivery', off, moved, { ...moved, columns: { ...moved.columns, spec: { from: [] } } });
  assert.deepEqual(withHiddenColumns(draft, 'delivery', off, row, without, flow).columns.spec?.from, []);
  assert.deepEqual(without.columns.ci?.from, []);
});

test('no column of the replaced flow is lost for any template, and the result passes the form\'s check (#368)', () => {
  const draft = draftFrom(info([OLD]));
  const row = draft.sources[0].id;
  for (const id of ['delivery', 'exploratory'] as const) {
    const options = { ...defaultOptions(), sources: seedSources(draft, id, defaultOptions(), {}, draft.flows[0].id) };
    const next = { ...draft, ...withTemplateReplaced(draft, draft.flows[0].id, build(draft, id, options, draft.flows[0].id), {}, OLD) };
    assert.deepEqual(next.stages.flatMap((s) => s.from[row] ?? []).sort(), ['Blocked', 'Doing', 'Ready', 'dev'], id);
    assert.equal(validateSettings(next), undefined, id);
  }
});
