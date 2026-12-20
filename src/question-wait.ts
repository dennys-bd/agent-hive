// A question the worker put to the user (#1284): hive_ask opens it, and the agent's question form, marked by its runner, holds it open until
// the answer. Pure: what each hook means for it, as the worker's changes; the reducer applies them
import { isSubagentHook } from './agents/question-form.js';
import type { HookPayload, Worker } from './types.js';

const FORM = 'form'; // the detail of an `ask` whose form is on screen

/** The worker waits on its own question, in chat or in a form. */
export const hasOpenQuestion = (worker: Worker): boolean => worker.lastEvent?.kind === 'ask';

/** The question is in a form still on screen. */
export const hasOpenForm = (worker: Worker): boolean => hasOpenQuestion(worker) && worker.lastEvent?.detail === FORM;

/** hive_ask. In one message with the form, the form's hook can come first: the form stays open. */
export const asked = (worker: Worker, question: string): Partial<Worker> =>
  ({ status: 'waiting', question, lastEvent: { kind: 'ask', ...(hasOpenForm(worker) ? { detail: FORM } : {}) } });

/** The form opened. hive_ask's question is the text written for the Hive, so it wins; without one the form opens the wait by itself. */
export const formOpened = (worker: Worker, form: string): Partial<Worker> =>
  ({ status: 'waiting', question: hasOpenQuestion(worker) ? worker.question : form || undefined, lastEvent: { kind: 'ask', detail: FORM } });

/** A tool that starts and leaves the question open: a subagent's, or any of the worker's own while the form is on screen, since a tool of the
 * same message can start after it. In chat the worker's own next tool ends the wait, as ever (#99). */
export const keepsQuestion = (worker: Worker, payload: HookPayload): boolean =>
  hasOpenQuestion(worker) && (hasOpenForm(worker) || isSubagentHook(payload));

/** The form's end: the user's answer, which fires no prompt. */
export const answersForm = (worker: Worker, payload: HookPayload): boolean =>
  payload.hook_event_name === 'PostToolUse' && payload.form !== undefined && hasOpenQuestion(worker);
