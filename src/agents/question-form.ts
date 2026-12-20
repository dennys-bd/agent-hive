// An agent's question form (#1284): a tool that shows the user options and waits for the answer. Each runner knows its own tool's name and
// marks that tool's hooks here, so the reducer reads one field and never a tool's name
import { isRecord } from '../rate-limits.js';
import { QUESTION_MAX, type HookPayload } from '../types.js';

const FORM_EVENTS: readonly string[] = ['PreToolUse', 'PostToolUse'];

const trimmed = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** A subagent's hook: Claude Code gives it the parent's session_id, so only agent_id tells it from the worker's own. */
export const isSubagentHook = (payload: HookPayload): boolean => typeof payload.agent_id === 'string' && payload.agent_id !== '';

/** The text of `{ questions: [{ question }] }`, Claude's and Codex's shape: one question a line. */
export function questionsText(input: unknown): string {
  const questions: unknown[] = isRecord(input) && Array.isArray(input.questions) ? input.questions : [];
  return questions.map((q) => (isRecord(q) ? trimmed(q.question) : '')).filter((text) => text !== '').join('\n');
}

/** The text of `{ message }`, Copilot's shape. */
export const messageText = (input: unknown): string => (isRecord(input) ? trimmed(input.message) : '');

const withoutForm = ({ form: _form, ...rest }: HookPayload): HookPayload => rest;

/** The hook with `form` set when it is one of `names` opening or ending. Any `form` the body came with goes first: only a runner sets it.
 * Nothing to change answers the same object. Every field is read as unknown: nothing in a forged body throws. */
export function markForm(raw: HookPayload, names: readonly string[], textOf: (input: unknown) => string): HookPayload {
  if (!isRecord(raw)) return raw;
  const payload = 'form' in raw ? withoutForm(raw) : raw;
  const isForm = FORM_EVENTS.includes(payload.hook_event_name) && typeof payload.tool_name === 'string' && names.includes(payload.tool_name);
  if (!isForm || isSubagentHook(payload)) return payload;
  return { ...payload, form: textOf(payload.tool_input).slice(0, QUESTION_MAX) };
}
