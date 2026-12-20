import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSubagentHook, markForm, messageText, questionsText } from '../../src/agents/question-form.js';
import { QUESTION_MAX, type HookPayload } from '../../src/types.js';

// #1284: a runner marks the hooks of its agent's question form, so the reducer never reads a tool's name
const NAMES = ['ask_form'];
const ASKED = { questions: [{ question: 'Which base?', options: [] }, { question: ' Which port? ' }] };
const hook = (hook_event_name: string, extra: Partial<HookPayload> = {}): HookPayload => ({ hook_event_name, tool_name: 'ask_form', tool_input: ASKED, ...extra });
const mark = (payload: HookPayload): HookPayload => markForm(payload, NAMES, questionsText);

test('the form\'s PreToolUse and PostToolUse carry the questions\' text; every other field stays (#1284)', () => {
  for (const event of ['PreToolUse', 'PostToolUse']) assert.deepEqual(mark(hook(event)), { ...hook(event), form: 'Which base?\nWhich port?' }, event);
});

test('another tool, another event and a subagent\'s hook go through as the same object, unmarked (#1284)', () => {
  const payloads = [
    hook('PreToolUse', { tool_name: 'Bash' }), hook('PreToolUse', { tool_name: 'ask_form_async' }), hook('PreToolUse', { tool_name: undefined }),
    hook('Notification'), hook('Stop'), hook('PreToolUse', { agent_id: 'a1' }), hook('PostToolUse', { agent_id: 'a1' }),
  ];
  for (const payload of payloads) assert.equal(mark(payload), payload, JSON.stringify(payload));
});

test('a form key in the posted body is dropped, and never survives on the form\'s own hook (#1284)', () => {
  assert.equal('form' in mark(hook('PreToolUse', { tool_name: 'Bash', form: 'forged' })), false);
  assert.equal('form' in mark(hook('Stop', { form: 'forged' })), false);
  assert.equal(mark(hook('PreToolUse', { form: 'forged' })).form, 'Which base?\nWhich port?');
});

test('a malformed input is an empty text, never a throw; a long one is cut at hive_ask\'s limit (#1284)', () => {
  const inputs: unknown[] = [undefined, null, 'x', 7, [], {}, { questions: 'x' }, { questions: [null, 3, {}, { question: 4 }, { question: '  ' }] }];
  for (const tool_input of inputs) assert.equal(mark(hook('PreToolUse', { tool_input })).form, '', JSON.stringify(tool_input));
  assert.equal(mark(hook('PreToolUse', { tool_input: { questions: [{ question: 'x'.repeat(QUESTION_MAX + 1) }] } })).form?.length, QUESTION_MAX);
  assert.deepEqual([messageText({ message: ' Pick a color ' }), messageText({ message: 3 }), messageText(undefined)], ['Pick a color', '', '']);
});

test('only a non-empty string agent_id makes a hook a subagent\'s (#1284)', () => {
  assert.equal(isSubagentHook(hook('PreToolUse', { agent_id: 'a1' })), true);
  for (const agent_id of [undefined, null, '', 42, { id: 'x' }]) assert.equal(isSubagentHook(hook('PreToolUse', { agent_id })), false, JSON.stringify(agent_id));
});
