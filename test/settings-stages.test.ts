import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage, t } from '../src/ui/i18n.js';
import {
  actionLabel, addableActions, approveMeta, type StageDraft, HIVE_ROW, stageSources, badEvaluation, canContinueSession, deletionMoves, emptyRow, emptyStage, entryKey, entryKeys, entryLabel, flowTaskCount, fromKeys, stageDraft, stageNameClash, stageFrom, stageMeta, stageRenamesFrom, withAction, withEntry, withoutAction,
} from '../src/ui/lib/settings-stages.js';
import { draftVerdicts } from '../src/ui/lib/settings-transitions.js';
import type { Flow, SourceAction, Stage, Task } from '../src/types.js';
const FLOW = 'f';

const task = (n: number, stage: string, column: string): Task => ({ item: { itemId: `work:${n}`, id: String(n), title: '', body: '', url: '', source: 'work' }, stage, boardColumn: column, auto: true });
const inMain = (stages: Stage[]): Flow[] => [{ name: 'main', stages, transitions: [] }];
const move = (column: string): SourceAction => ({ type: 'move', column });
const CLOSE: SourceAction = { type: 'close' };
const ARCHIVE: SourceAction = { type: 'archive' };
const ROWS = [{ id: 'r1', name: 'work' }, { id: 'r2', name: 'notes' }];
const COLUMNS = ['Ready', 'Done'];
const types = (list: SourceAction[]): string[] => list.map((a) => (a.type === 'move' ? `move:${a.column}` : a.type));

test('the draft keeps the action lists by row and stageFrom sends them by name; empty lists are left out (#515)', () => {
  const stage: Stage = { name: 'dev', from: { work: ['Ready'] }, onStart: { work: [move('In progress'), CLOSE] }, prompt: 'x' };
  const draft = stageDraft(stage, ROWS, FLOW);
  assert.deepEqual(draft.onStart, { r1: [move('In progress'), CLOSE] });
  assert.deepEqual(stageFrom(draft, ROWS), stage);
  const emptied = stageFrom({ ...draft, onStart: { r1: [] } }, ROWS);
  assert.equal('onStart' in emptied, false, 'no list, no key');
  assert.deepEqual(stageFrom(draft, [{ id: 'r1', name: ' job ' }]).onStart, { job: [move('In progress'), CLOSE] }, 'a renamed row sends under its new name (#278)');
});

test('a commands stage keeps its names, its switch and onMissing through the draft; a new draft starts the switch on and onMissing on fail; another action sends none of them (#755)', () => {
  const stage: Stage = { name: 'checks', from: { work: ['Checks'] }, action: 'commands', commands: ['build', 'lint'], stopOnFailure: false, onMissing: 'skip' };
  const draft = stageDraft(stage, ROWS, FLOW);
  assert.deepEqual([draft.action, draft.commands, draft.stopOnFailure, draft.onMissing], ['commands', ['build', 'lint'], false, 'skip']);
  assert.deepEqual(stageFrom(draft, ROWS), stage);
  assert.deepEqual([emptyStage(FLOW).commands, emptyStage(FLOW).stopOnFailure, emptyStage(FLOW).onMissing], [[], true, 'fail']);
  const turned = stageDraft({ name: 'dev', from: {}, prompt: 'x' }, ROWS, FLOW);
  assert.deepEqual([turned.stopOnFailure, turned.onMissing], [true, 'fail'], 'a stage turned into commands in the form starts with the switch on and onMissing on fail');
  const prompt = stageFrom({ ...draft, action: '', prompt: '/x' }, ROWS);
  assert.equal('commands' in prompt || 'stopOnFailure' in prompt || 'onMissing' in prompt, false);
  const removal = stageFrom({ ...draft, action: 'deleteActivity' }, ROWS);
  assert.deepEqual([removal.action, 'commands' in removal, 'stopOnFailure' in removal, 'onMissing' in removal], ['deleteActivity', false, false, false]);
});

test('addableActions offers only what keeps the list valid, per source type and moment (#515)', () => {
  assert.deepEqual(types(addableActions([], 'github', COLUMNS, false)), ['move:Ready', 'move:Done', 'archive', 'remove', 'close', 'delete']);
  assert.deepEqual(types(addableActions([move('Done')], 'github', COLUMNS, false)), ['archive', 'remove', 'close', 'delete'], 'one move per list');
  assert.deepEqual(types(addableActions([ARCHIVE], 'github', COLUMNS, false)), ['move:Ready', 'move:Done', 'close'], 'one leaving action per list');
  assert.deepEqual(types(addableActions([CLOSE], 'github', COLUMNS, false)), ['move:Ready', 'move:Done', 'archive', 'remove', 'delete']);
  assert.deepEqual(types(addableActions([], 'github', COLUMNS, true)), ['move:Ready', 'move:Done', 'close'], 'nothing that leaves on start');
});

test('addableActions for a jira source offers its columns\' moves, close, delete and archive, and never remove (#823)', () => {
  assert.deepEqual(types(addableActions([], 'jira', COLUMNS, false)), ['move:Ready', 'move:Done', 'close', 'delete', 'archive']);
  assert.deepEqual(types(addableActions([], 'jira', COLUMNS, true)), ['move:Ready', 'move:Done', 'close'], 'nothing that leaves on start');
  assert.deepEqual(types(addableActions([ARCHIVE], 'jira', COLUMNS, false)), ['move:Ready', 'move:Done', 'close'], 'one leaving action per list');
});

test('withAction keeps a leaving action last; withoutAction returns a new list (#515)', () => {
  assert.deepEqual(withAction([ARCHIVE], CLOSE), [CLOSE, ARCHIVE]);
  assert.deepEqual(withAction([move('A')], ARCHIVE), [move('A'), ARCHIVE]);
  assert.deepEqual(withAction([], CLOSE), [CLOSE]);
  const list = [CLOSE, ARCHIVE];
  assert.deepEqual(withoutAction(list, 1), [CLOSE]);
  assert.deepEqual(list, [CLOSE, ARCHIVE], 'the input is not mutated');
  const map: Record<string, SourceAction[]> = { a: [CLOSE] };
  assert.deepEqual([withEntry(map, 'a', undefined), withEntry(map, 'b', [ARCHIVE])], [{}, { a: [CLOSE], b: [ARCHIVE] }]);
  assert.deepEqual(map, { a: [CLOSE] });
});

test('stageMeta reads what a stage does in one line (#515)', () => {
  setLanguage('pt');
  const stage = { ...emptyStage(FLOW), name: 'dev' };
  assert.equal(stageMeta({ ...stage, action: 'deleteActivity' }, 'claude'), t('settings.stages.meta.deleteActivity'));
  assert.equal(stageMeta({ ...stage, approval: true }, 'claude'), t('settings.stages.meta.show'), 'approval with no prompt yet is no gate (#1187)');
  assert.equal(stageMeta({ ...stage, action: 'wait' }, 'claude'), 'aguarda aprovação, CI e revisões');
  assert.equal(stageMeta({ ...stage, action: 'wait', conditions: [] }, 'claude'), 'sem condições');
  assert.equal(stageMeta({ ...stage, prompt: '  ' }, 'claude'), t('settings.stages.meta.show'));
  assert.equal(stageMeta({ ...stage, prompt: '/hive-spec {url}' }, 'claude'), 'claude · hive-spec');
  assert.equal(stageMeta({ ...stage, prompt: '/hive-spec {url}', agent: 'claude' }, 'claude'), 'claude · hive-spec', 'a pinned agent (#516)');
  assert.equal(stageMeta({ ...stage, prompt: `  ${'x'.repeat(30)} more` }, 'claude'), `claude · ${'x'.repeat(24)}`);
});

test("a stage's agent round-trips: '' is no key, a pin is kept, a cleanup sends none (#516)", () => {
  assert.equal(emptyStage(FLOW).agent, '');
  const base: Stage = { name: 'dev', from: { work: ['Ready'] }, prompt: 'x' };
  assert.equal(stageDraft(base, ROWS, FLOW).agent, '', 'absent = the default');
  assert.equal('agent' in stageFrom(stageDraft(base, ROWS, FLOW), ROWS), false);
  const pinned: Stage = { ...base, agent: 'claude' };
  assert.equal(stageDraft(pinned, ROWS, FLOW).agent, 'claude');
  assert.deepEqual(stageFrom(stageDraft(pinned, ROWS, FLOW), ROWS), pinned, 'kept even when it equals the default');
  const cleanup = stageFrom({ ...stageDraft(pinned, ROWS, FLOW), prompt: '', action: 'deleteActivity' }, ROWS);
  assert.equal('agent' in cleanup, false, 'the parser refuses an agent next to an action');
});

test('entry keys join a row id and a column, split on the first colon, and read as "source · column" (#515)', () => {
  assert.deepEqual(entryKeys({ r1: ['Ready', 'Doing'], r2: ['todo'] }, ROWS), ['r1:Ready', 'r1:Doing', 'r2:todo']);
  assert.deepEqual(entryKeys({ r1: ['Ready'], gone: ['todo'] }, ROWS), ['r1:Ready'], 'a removed source\'s entry is not shown');
  assert.equal(entryKey('r1', 'a:b'), 'r1:a:b');
  assert.deepEqual(fromKeys(['r1:Ready', 'r2:todo', 'r1:a:b']), { r1: ['Ready', 'a:b'], r2: ['todo'] });
  assert.deepEqual(fromKeys([]), {});
  assert.equal(entryLabel('r2:Ready', ROWS), 'notes · Ready');
  assert.equal(entryLabel('r2:Ready', [ROWS[0], { id: 'r2', name: ' ' }]), '#2 · Ready', 'an unnamed row reads as its place');
});

test('actionLabel names each action in the user\'s language (#515)', () => {
  setLanguage('pt');
  assert.deepEqual([move('Done'), { type: 'remove' }, CLOSE, { type: 'delete' }, ARCHIVE].map((a) => actionLabel(a as SourceAction, 'github')), ['mover para Done', 'remover da source', 'concluir', 'apagar', 'arquivar']);
});

test('stageFrom sends handoff only on a prompt stage that starts a new session; stageDraft reads it back (#692)', () => {
  const stage: Stage = { name: 'plan', from: {}, prompt: '/hive:plan {url}', handoff: true };
  const draft = stageDraft(stage, ROWS, FLOW);
  assert.equal(draft.handoff, true);
  assert.deepEqual(stageFrom(draft, ROWS), stage);
  assert.equal('handoff' in stageFrom({ ...draft, session: 'continue' }, ROWS), false, 'the parser refuses it next to continue');
  assert.equal('handoff' in stageFrom({ ...draft, action: 'deleteActivity' }, ROWS), false, 'nor next to an action');
  assert.equal('handoff' in stageFrom({ ...draft, prompt: '  ' }, ROWS), false, 'nor on a stage without a prompt: it never spawns');
  assert.equal(emptyStage(FLOW).handoff, false);
});

test('stageFrom sends clearSession on a prompt or a skill stage, a continued session included, never on a stage that runs nothing; stageDraft reads it back (#494)', () => {
  const stage: Stage = { name: 'spec', from: {}, prompt: '/hive:spec {url}', clearSession: true };
  const draft = stageDraft(stage, ROWS, FLOW);
  assert.equal(draft.clearSession, true);
  assert.deepEqual(stageFrom(draft, ROWS), stage);
  assert.equal(stageFrom({ ...draft, session: 'continue' }, ROWS).clearSession, true, 'the continued session is cleared when the stage ends');
  assert.equal(stageFrom({ ...draft, action: 'skill', skill: 'spec', prompt: '' }, ROWS).clearSession, true);
  for (const off of [{ prompt: '  ' }, { action: 'deleteActivity' as const }, { approval: true, prompt: '' }]) {
    assert.equal('clearSession' in stageFrom({ ...draft, ...off }, ROWS), false, JSON.stringify(off));
  }
  assert.equal(emptyStage(FLOW).clearSession, false);
});

test('a commands stage\'s meta lists its names, or the action with none (#755)', () => {
  setLanguage('pt');
  assert.equal(stageMeta({ ...emptyStage(FLOW), action: 'commands', commands: ['build', 'lint'] }, 'claude'), 'build, lint');
  assert.equal(stageMeta({ ...emptyStage(FLOW), action: 'commands' }, 'claude'), 'executar comandos');
});

test('a wait on CI keeps its checks, its switch and its limit through the draft; a new draft starts on required, 60m and the switch off; checks go only with list and an empty wait sends no key (#834)', () => {
  const stage: Stage = { name: 'ci', from: { work: ['CI'] }, action: 'wait', conditions: ['ci'], ciChecks: 'list', checks: ['build', 'e2e-*'], rerunOnce: true, timeout: '30m' };
  const draft = stageDraft(stage, ROWS, FLOW);
  assert.deepEqual(stageFrom(draft, ROWS), stage);
  const fresh = emptyStage(FLOW);
  assert.deepEqual([fresh.ciChecks, fresh.checks, fresh.rerunOnce, fresh.timeout], ['required', [], false, '60m']);
  assert.deepEqual(stageFrom({ ...draft, ciChecks: 'required', timeout: ' ' }, ROWS), { name: 'ci', from: { work: ['CI'] }, action: 'wait', conditions: ['ci'], ciChecks: 'required', rerunOnce: true });
  assert.equal(stageDraft({ ...stage, timeout: undefined }, ROWS, FLOW).timeout, '', 'a saved wait with no limit stays without one');
  const prompt = stageFrom({ ...draft, action: '', prompt: '/x' }, ROWS);
  assert.equal(['ciChecks', 'checks', 'rerunOnce', 'timeout'].some((key) => key in prompt), false);
});

test('a wait stage keeps its conditions through the draft, so a Settings save sends it back whole; no other action sends conditions (#1181)', () => {
  const stage: Stage = { name: 'PR', from: { work: ['Review'] }, action: 'wait', conditions: ['approval'], onApprove: [] };
  const draft = stageDraft(stage, ROWS, FLOW);
  assert.deepEqual(stageFrom(draft, ROWS), stage);
  const NEW_WAIT = ['approval', 'ci', 'reviews'];
  assert.deepEqual([emptyStage(FLOW).conditions, stageDraft({ name: 'b', from: {}, prompt: '/b' }, ROWS, FLOW).conditions], [NEW_WAIT, NEW_WAIT], 'a stage turned into a wait starts on the defaults (#1187)');
  const turned = stageFrom({ ...emptyStage(FLOW), name: 'PR', action: 'wait' }, ROWS);
  assert.deepEqual(turned, { name: 'PR', from: {}, action: 'wait', conditions: NEW_WAIT, onApprove: [], ciChecks: 'required', rerunOnce: false, timeout: '60m', queueTimeout: '30m' });
  assert.equal('refusedCheck' in stageFrom({ ...draft, refusedCheck: 'x', refusedRepository: 'y' }, ROWS), false, 'what a field refused is never sent (#1187)');
  assert.equal('conditions' in stageFrom({ ...draft, action: '', prompt: '/x' }, ROWS), false);
});

test('a wait stage checking ci keeps its CI keys through the draft, with and without limits; one that does not sends none (#1183)', () => {
  const stage: Stage = { name: 'PR', from: {}, action: 'wait', conditions: ['approval', 'ci'], onApprove: [], ciChecks: 'list', checks: ['build'], rerunOnce: true, timeout: '30m', queueTimeout: '2h' };
  assert.deepEqual(stageFrom(stageDraft(stage, ROWS, FLOW), ROWS), stage);
  const unlimited: Stage = { name: 'PR', from: {}, action: 'wait', conditions: ['ci'], ciChecks: 'required', rerunOnce: false };
  assert.deepEqual(stageFrom(stageDraft(unlimited, ROWS, FLOW), ROWS), unlimited);
  assert.deepEqual(stageFrom({ ...stageDraft(stage, ROWS, FLOW), conditions: ['approval'] }, ROWS), { name: 'PR', from: {}, action: 'wait', conditions: ['approval'], onApprove: [] });
});

test('a wait stage checking reviews keeps its reviewsExcept through the draft; one with none, or that checks no reviews, sends no key (#1184)', () => {
  const stage: Stage = { name: 'PR', from: {}, action: 'wait', conditions: ['approval', 'reviews'], onApprove: [], reviewsExcept: ['acme/site', 'group/sub/app'] };
  const draft = stageDraft(stage, ROWS, FLOW);
  assert.deepEqual(stageFrom(draft, ROWS), stage);
  const bare: Stage = { name: 'PR', from: {}, action: 'wait', conditions: ['reviews'] };
  assert.deepEqual(stageFrom(stageDraft(bare, ROWS, FLOW), ROWS), bare);
  assert.equal('reviewsExcept' in stageFrom({ ...draft, conditions: ['approval'] }, ROWS), false);
});

test('a wait on CI keeps its queue limit through the draft; a new draft and a stage turned into a wait start on 30m; a saved wait without the key stays without one; an empty one sends no key (#598)', () => {
  const stage: Stage = { name: 'ci', from: { work: ['CI'] }, action: 'wait', conditions: ['ci'], ciChecks: 'required', rerunOnce: false, timeout: '30m', queueTimeout: '2h' };
  const draft = stageDraft(stage, ROWS, FLOW);
  assert.deepEqual(stageFrom(draft, ROWS), stage);
  assert.equal(emptyStage(FLOW).queueTimeout, '30m');
  assert.equal(stageDraft({ name: 'b', from: {}, prompt: '/b' }, ROWS, FLOW).queueTimeout, '30m');
  assert.equal(stageDraft({ ...stage, queueTimeout: undefined }, ROWS, FLOW).queueTimeout, '');
  assert.equal('queueTimeout' in stageFrom({ ...draft, queueTimeout: ' ' }, ROWS), false);
  assert.equal('queueTimeout' in stageFrom({ ...draft, action: '', prompt: '/x' }, ROWS), false);
});

test('a wait sends none of an agent\'s keys left over; a prompt stage sends its verdicts when it has some (#134, #1187)', () => {
  assert.deepEqual(stageFrom({ ...emptyStage(FLOW), name: 'PR', action: 'wait', conditions: ['approval'], approval: true, prompt: 'left over', model: 'opus' }, ROWS), { name: 'PR', from: {}, action: 'wait', conditions: ['approval'], onApprove: [] });
  assert.deepEqual(stageFrom({ ...emptyStage(FLOW), name: 'Rev', prompt: '/r', verdicts: ['ok', 'redo'] }, ROWS).verdicts, ['ok', 'redo']);
  assert.equal('verdicts' in stageFrom({ ...emptyStage(FLOW), name: 'Rev', prompt: '/r' }, ROWS), false);
  assert.deepEqual(stageDraft({ name: 'B', from: {}, prompt: '/b', verdicts: ['ok'] }, ROWS, FLOW).verdicts, ['ok']);
});

test('stageRenamesFrom sends each saved stage whose trimmed name changed; a new stage renames nothing (#861)', () => {
  const spec = stageDraft({ name: 'spec', from: {} }, ROWS, FLOW);
  assert.equal(spec.savedName, 'spec');
  assert.equal('savedName' in emptyStage(FLOW), false);
  assert.deepEqual(stageRenamesFrom([{ ...spec, name: ' Spec ' }, { ...emptyStage(FLOW), name: 'new' }, stageDraft({ name: 'dev', from: {} }, ROWS, FLOW)]), { spec: 'Spec' });
});

test('deletionMoves counts the tasks of the deleted stages by destination, under the new names; adjacent deletions meet on one survivor (#861)', () => {
  const saved: Stage[] = [{ name: 'spec', from: { work: ['Backlog'] } }, { name: 'dev', from: { work: ['Ready'] } }, { name: 'qa', from: { work: ['QA'] } }, { name: 'done', from: { work: ['Done'] } }];
  const drafts = [{ ...stageDraft(saved[0], ROWS, FLOW), name: 'Spec' }, stageDraft(saved[3], ROWS, FLOW)]; // spec renamed, dev and qa deleted
  const next = drafts.map((d) => stageFrom(d, ROWS));
  assert.deepEqual(deletionMoves(drafts, inMain(saved), inMain(next), [task(1, 'dev', 'Ready'), task(2, 'qa', 'QA'), task(3, 'done', 'Done'), task(4, 'qa', 'Done')]), [{ stage: 'Spec', n: 2 }, { stage: 'done', n: 1 }]);
  assert.deepEqual(deletionMoves(drafts, inMain(saved), inMain(next), [task(3, 'done', 'Done')]), [], 'no deleted stage holds a task');
});

test('deletionMoves keeps a deleted stage\'s tasks in its own flow (#565)', () => {
  const s = (name: string): Stage => ({ name, from: {} });
  const saved: Flow[] = [{ name: 'feature', stages: [s('spec'), s('build')], transitions: [] }, { name: 'bug', stages: [s('triage'), s('fix')], transitions: [] }];
  const drafts = [saved[0].stages[0], saved[0].stages[1], saved[1].stages[1]].map((c, i) => stageDraft(c, ROWS, i < 2 ? 'a' : 'b'));
  const next: Flow[] = [saved[0], { ...saved[1], stages: [saved[1].stages[1]] }];
  assert.deepEqual(deletionMoves(drafts, saved, next, [task(1, 'triage', '')]), [{ stage: 'fix', n: 1 }]);
});

test('a skill stage keeps its skill, its specialized agent and every prompt key through the draft, and sends no prompt (#710)', () => {
  const stage: Stage = { name: 'plan', from: { work: ['Plan'] }, action: 'skill', skill: 'plan', agent: 'codex', model: 'gpt-5.6-terra', specializedAgent: 'hive:planner', session: 'continue', approval: true, onApprove: [], verdicts: ['redo'], maxWorkers: 2 };
  const draft = stageDraft(stage, ROWS, FLOW);
  assert.deepEqual([draft.action, draft.skill, draft.specializedAgent, draftVerdicts(draft)], ['skill', 'plan', 'hive:planner', ['redo']]);
  assert.deepEqual(stageFrom(draft, ROWS), stage);
  assert.equal('prompt' in stageFrom({ ...draft, prompt: 'left over' }, ROWS), false);
  assert.deepEqual([emptyStage(FLOW).skill, emptyStage(FLOW).specializedAgent], ['', '']);
});

test('a prompt stage sends its specialized agent only with a prompt to run, a Hive action sends neither key, and a skill stage\'s chip names its skill (#710)', () => {
  setLanguage('pt');
  const draft = { ...emptyStage(FLOW), name: 'dev', specializedAgent: 'hive:designer' };
  assert.equal(stageFrom({ ...draft, prompt: '/x' }, ROWS).specializedAgent, 'hive:designer');
  assert.equal('specializedAgent' in stageFrom(draft, ROWS), false, 'a blank prompt runs nothing: the parser refuses it there');
  const commands = stageFrom({ ...draft, prompt: '/x', skill: 'plan', action: 'commands', commands: ['lint'] }, ROWS);
  assert.equal('specializedAgent' in commands || 'skill' in commands, false);
  assert.equal(stageMeta({ ...draft, action: 'skill', skill: 'plan' }, 'claude'), 'claude · plan');
  assert.equal(stageMeta({ ...draft, action: 'skill', agent: 'codex' }, 'claude'), 'codex · hive skill');
});

test('a stage may continue the previous session only when an earlier stage runs the same agent: never the first, never the first with its agent (#710)', () => {
  const run = (extra: Partial<ReturnType<typeof emptyStage>>) => ({ ...emptyStage(FLOW), name: 'x', prompt: '/x', ...extra });
  const stages = [run({}), { ...emptyStage(FLOW), name: 'PR', action: 'wait' as const, approval: true }, run({ agent: 'codex' }), run({}), run({ agent: 'codex' }), run({ action: 'skill', skill: 'plan' })];
  assert.deepEqual(stages.map((_, i) => canContinueSession(stages, i, 'claude')), [false, false, false, true, true, true]);
  assert.equal(canContinueSession(stages, 2, 'codex'), true, "the default agent is codex: the first stage's agent");
  assert.equal(canContinueSession([{ ...emptyStage(FLOW), name: 'c', action: 'commands' }, run({})], 1, 'claude'), false, 'a commands stage opens no session');
});

test('an evaluate stage keeps its reviewers, judge, threshold and rubric through the draft, its cap too; a new draft has no reviewer, the judge on the default agent and 7; an empty pick sends no key (#877)', () => {
  setLanguage('pt');
  const stage: Stage = {
    name: 'eval', from: { work: ['Eval'] }, action: 'evaluate', maxWorkers: 1,
    reviewers: [{ agent: 'claude', specializedAgent: 'hive:security-reviewer', focus: 'security' }, { agent: 'codex', model: 'gpt-5.6-terra', focus: 'the spec' }],
    judge: { agent: 'claude', model: 'opus' }, threshold: 8, rubric: 'a\nb',
  };
  const draft = stageDraft(stage, ROWS, FLOW);
  assert.deepEqual(stageFrom(draft, ROWS), stage);
  assert.deepEqual(draft.reviewers.map((r) => [r.agent, r.model, r.specializedAgent, r.focus]), [['claude', '', 'hive:security-reviewer', 'security'], ['codex', 'gpt-5.6-terra', '', 'the spec']]);
  const fresh = emptyStage(FLOW, 'codex');
  assert.deepEqual([fresh.reviewers, fresh.judge.agent, fresh.judge.model, fresh.threshold, fresh.rubric], [[], 'codex', '', '7', '']);
  assert.equal(stageDraft({ name: 'p', from: {}, prompt: '/x' }, ROWS, FLOW, 'codex').judge.agent, 'codex', 'a stage turned into one starts its judge on the default');
  const prompt = stageFrom({ ...draft, action: '', prompt: '/x' }, ROWS);
  assert.equal(['reviewers', 'judge', 'threshold', 'rubric'].some((key) => key in prompt), false);
  assert.equal(stageMeta(draft, 'claude'), '2 revisores e um juiz');
});

test('badEvaluation: a blank focus, a threshold off 0..10 or not whole, a rubric with no line (#877)', () => {
  const ok = { ...emptyStage(FLOW), action: 'evaluate' as const, reviewers: [{ ...emptyRow('claude'), focus: 'x' }], rubric: 'a' };
  assert.equal(badEvaluation(ok), false);
  for (const bad of [{ reviewers: [{ ...emptyRow('claude'), focus: ' ' }] }, { threshold: '11' }, { threshold: '6.5' }, { threshold: '' }, { rubric: ' \n ' }]) assert.equal(badEvaluation({ ...ok, ...bad }), true, JSON.stringify(bad));
  assert.equal(badEvaluation({ ...ok, action: 'commands' as const, rubric: '' }), false, 'only an evaluate stage');
});

test('stageNameClash names the other flow holding a stage\'s trimmed name; flowTaskCount counts a saved flow\'s tasks (#565)', () => {
  const flows = [{ id: 'a', name: 'feature' }, { id: 'b', name: 'bug' }];
  const stages = [{ ...emptyStage('a'), name: 'spec' }, { ...emptyStage('b'), name: ' spec ' }, { ...emptyStage('b'), name: 'fix' }];
  assert.deepEqual(stages.map((s) => stageNameClash(stages, flows, s.id)), ['bug', 'feature', undefined]);
  const saved: Flow[] = [{ name: 'feature', stages: [{ name: 'spec', from: {} }], transitions: [] }, { name: 'bug', stages: [{ name: 'fix', from: {} }], transitions: [] }];
  const tasks = ['fix', 'fix', 'spec'].map((stage, n) => task(n, stage, ''));
  assert.deepEqual(['bug', 'feature', 'new'].map((name) => flowTaskCount(name, saved, tasks)), [2, 1, 0]);
});

test('the hive list rides a stage\'s draft under its own key and goes back as hive; stageSources adds the hive row only while it is on (#1086)', () => {
  const stage: Stage = { name: 'dev', from: { work: ['Ready'] }, onStart: { work: [CLOSE], hive: [CLOSE] }, prompt: 'x' };
  const draft = stageDraft(stage, ROWS, FLOW);
  assert.deepEqual(draft.onStart, { r1: [CLOSE], hive: [CLOSE] });
  assert.deepEqual(stageFrom(draft, ROWS), stage);
  const rows = [{ id: 'r1', name: ' work ', type: 'github' as const }, { id: 'r2', name: '', type: 'jira' as const }];
  assert.deepEqual(stageSources(rows, { r1: COLUMNS }, true), [
    { id: 'r1', name: 'work', type: 'github', options: COLUMNS }, { id: 'r2', name: '#2', type: 'jira', options: [] }, HIVE_ROW,
  ]);
  assert.deepEqual(stageSources(rows, {}, false).map((s) => s.id), ['r1', 'r2'], 'the hive source off: no hive row');
  assert.deepEqual(HIVE_ROW, { id: 'hive', name: 'hive', type: 'hive', options: [] });
});

test('the hive source takes close alone, on start too, read as close the task (#1086)', () => {
  assert.deepEqual(types(addableActions([], 'hive', [], false)), ['close']);
  assert.deepEqual(types(addableActions([], 'hive', [], true)), ['close'], 'close never leaves, so on start too');
  assert.deepEqual(addableActions([CLOSE], 'hive', [], false), []);
  setLanguage('pt');
  assert.equal(actionLabel(CLOSE, 'hive'), 'fechar a tarefa');
  setLanguage('en');
  assert.deepEqual([actionLabel(CLOSE, 'hive'), actionLabel(CLOSE, 'github')], ['close the task', 'complete']);
});

test('what approving does is sent with the approval, an empty list when both are off, and never without it; a saved one is read back (#1240)', () => {
  const agent = { ...emptyStage(FLOW), name: 'split', prompt: '/p', createsTasks: true, merges: true };
  const wait = { ...emptyStage(FLOW), name: 'PR', action: 'wait' as const, merges: true };
  const sent = (draft: StageDraft): Stage['onApprove'] => stageFrom(draft, ROWS).onApprove;
  assert.deepEqual([sent(agent), sent({ ...agent, approval: true }), sent({ ...agent, approval: true, createsTasks: false, merges: false })], [undefined, ['createTasks', 'merge'], []]);
  assert.deepEqual([sent(wait), sent({ ...wait, merges: false }), sent({ ...wait, conditions: ['ci'] })], [['merge'], [], undefined]);
  assert.deepEqual([sent({ ...agent, approval: true, action: 'commands', commands: ['lint'] }), sent({ ...agent, approval: true, action: 'deleteActivity' })], [undefined, undefined]);
  const read = stageDraft({ name: 'split', from: {}, prompt: '/p', approval: true, onApprove: ['merge'] }, ROWS, FLOW);
  assert.deepEqual([read.createsTasks, read.merges], [false, true]);
});

test('approveMeta names what approving does, or only the approval of an agent stage; nothing on a stage nobody approves (#1240)', () => {
  setLanguage('pt');
  const agent = { ...emptyStage(FLOW), prompt: '/p', approval: true };
  const of = (extra: Partial<StageDraft>): string | undefined => approveMeta({ ...agent, ...extra });
  assert.deepEqual([of({}), of({ createsTasks: true }), of({ merges: true }), of({ createsTasks: true, merges: true }), of({ approval: false, merges: true })], ['aprovação', 'cria tarefas', 'mergeia', 'cria e mergeia', undefined]);
  assert.deepEqual([of({ action: 'wait' }), of({ action: 'wait', merges: true })], [undefined, 'mergeia'], 'a wait names its approval on the line above');
});
