import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prsOf } from '../src/activities.js';
import { initialState, reduce } from '../src/orchestrator.js';
import type { HookPayload, Item, State, Worker } from '../src/types.js';
import { chained, STAGES } from './fakes.js';

// #1284: a question open in chat or in the agent's form keeps the worker waiting until it is answered
const ID = 'board:item1';
const ITEM: Item = { itemId: ID, id: '1', title: 'Task 1', body: '', url: 'https://github.com/o/r/issues/1', source: 'board' };
const PR = 'https://github.com/o/r/pull/9';
const QUESTION = 'Which base?';
const FORM_TEXT = 'Which base, main or develop?';
const FORM = { tool_name: 'AskUserQuestion', form: FORM_TEXT };
const BASH = { tool_name: 'Bash', tool_input: { command: 'ls' } };
const CHILD = { agent_id: 'a409fb34e7b386d22' };
const IN_FORM: Worker['lastEvent'] = { kind: 'ask', detail: 'form' };

const running = (): State =>
  reduce({ ...initialState(1), workspaces: ['hive'], syncs: { board: {} }, ...chained(STAGES) }, { type: 'poll', source: 'board', items: [{ item: ITEM, column: 'Ready' }] }).state;
const ptyOf = (s: State): string => s.workers[0]?.runId ?? '';
const hook = (s: State, hook_event_name: string, extra: Partial<HookPayload> = {}): State =>
  reduce(s, { type: 'hook', ptyId: ptyOf(s), payload: { hook_event_name, ...extra }, gitlabHosts: [] }).state;
const ask = (s: State, question = QUESTION): State => reduce(s, { type: 'ask', ptyId: ptyOf(s), question }).state;
const inForm = (): State => hook(ask(running()), 'PreToolUse', FORM);
const seen = (s: State): [Worker['status'], Worker['question'], Worker['lastEvent']] => [s.workers[0]?.status, s.workers[0]?.question, s.workers[0]?.lastEvent];

test('hive_ask then the form waits with hive_ask\'s question; a form with no hive_ask waits with its own; one with no text with none (#1284)', () => {
  assert.deepEqual(seen(inForm()), ['waiting', QUESTION, IN_FORM]);
  assert.deepEqual(seen(hook(running(), 'PreToolUse', FORM)), ['waiting', FORM_TEXT, IN_FORM]);
  assert.deepEqual(seen(hook(running(), 'PreToolUse', { ...FORM, form: '' })), ['waiting', undefined, IN_FORM]);
});

test('an open form is the same wait hive_ask opened: waitingSince stays (#1284, #233)', () => {
  const asking = ask(running());
  const since = '2026-12-20T12:00:00.000Z';
  const dated: State = { ...asking, workers: asking.workers.map((w) => ({ ...w, waitingSince: since })) };
  assert.equal(hook(dated, 'PreToolUse', FORM).workers[0]?.waitingSince, since);
});

test('while the form is open, a subagent\'s tools, the worker\'s other tools and the agent\'s own prompts leave the wait as it is (#1284)', () => {
  const hooks: [string, Partial<HookPayload>][] = [
    ['PreToolUse', { ...BASH, ...CHILD }], ['PostToolUse', { ...BASH, ...CHILD }], ['PreToolUse', BASH], ['PostToolUse', BASH],
    ['Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' }],
    ['Notification', { notification_type: 'elicitation_dialog', message: 'Information requested' }],
  ];
  for (const [event, extra] of hooks) assert.deepEqual(seen(hook(inForm(), event, extra)), ['waiting', QUESTION, IN_FORM], `${event} ${JSON.stringify(extra)}`);
});

test('a hive_ask with the form already open changes the question and keeps the form (#1284)', () => {
  assert.deepEqual(seen(ask(hook(running(), 'PreToolUse', FORM), 'Which port?')), ['waiting', 'Which port?', IN_FORM]);
});

test('the form\'s end puts the worker back to working with no question, and so does a prompt (#1284)', () => {
  const answered = hook(inForm(), 'PostToolUse', FORM);
  assert.deepEqual(seen(answered), ['working', undefined, { kind: 'tool', detail: 'AskUserQuestion' }]);
  assert.equal('waitingSince' in answered.workers[0]!, false, 'the wait is left (#233)');
  assert.deepEqual(seen(hook(inForm(), 'UserPromptSubmit')), ['working', undefined, { kind: 'prompt' }]);
});

test('after the answer, a Stop with background work in flight is working, as any turn\'s (#1284, #367)', () => {
  const stopped = hook(hook(inForm(), 'PostToolUse', FORM), 'Stop', { background_tasks: [{ id: 'b1' }] });
  assert.deepEqual(seen(stopped), ['working', undefined, { kind: 'background', detail: '1' }]);
});

test('a question asked in chat survives a subagent\'s tools; the worker\'s own next tool still ends it (#1284, #99)', () => {
  const asking = ask(running());
  for (const event of ['PreToolUse', 'PostToolUse']) assert.deepEqual(seen(hook(asking, event, { ...BASH, ...CHILD })), ['waiting', QUESTION, { kind: 'ask' }], event);
  assert.deepEqual(seen(hook(asking, 'PreToolUse', BASH)), ['working', undefined, { kind: 'tool', detail: 'Bash: ls' }]);
});

test('with no question open a subagent\'s tool still reads as the worker\'s work (#1284)', () => {
  assert.deepEqual(seen(hook(running(), 'PreToolUse', { ...BASH, ...CHILD })), ['working', undefined, { kind: 'tool', detail: 'Bash: ls' }]);
});

test('a Stop with the form still open keeps the question as a chat one, background work or not, so the worker\'s next own tool ends it (#1284)', () => {
  const stopped = hook(inForm(), 'Stop', { background_tasks: [{ id: 'b1' }] });
  assert.deepEqual(seen(stopped), ['waiting', QUESTION, { kind: 'ask' }]);
  assert.equal(seen(hook(stopped, 'PreToolUse', BASH))[0], 'working');
});

test('a PR opened while a question is open is recorded and the wait stays (#1284, #663)', () => {
  const created: Partial<HookPayload> = { tool_name: 'Bash', tool_input: { command: 'gh pr create --fill' }, tool_response: `${PR}\n` };
  for (const [state, event] of [[inForm(), IN_FORM], [ask(running()), { kind: 'ask' }]] as const) {
    const opened = hook(state, 'PostToolUse', created);
    assert.deepEqual(seen(opened), ['waiting', QUESTION, event]);
    assert.deepEqual(prsOf(opened, ID).map((pr) => pr.url), [PR]);
  }
});

test('no rule mutates the state it was given (#1284)', () => {
  const open = inForm();
  const before = structuredClone(open);
  for (const [event, extra] of [['PreToolUse', FORM], ['PreToolUse', BASH], ['PostToolUse', FORM], ['Stop', {}]] as const) hook(open, event, extra);
  ask(open, 'Which port?');
  assert.deepEqual(open, before);
});
