import type { Express, Request, Response } from 'express';
import { activityParam, taskTarget } from './activity-routes.js';
import type { ApprovalMerger } from './approval-merge.js';
import { answerable, approvable } from './transitions.js';
import { writesOwnSource } from './decomposition-write-source.js';
import { taskWorkspace } from './config.js';
import { workspaceBase } from './fork.js';
import { PROMPT_MESSAGE, promptText } from './merge-prompt.js';
import { PRESS_MESSAGE, pressOfBody } from './merge-step.js';
import { createsPending, heldConditions, isApprovalHeld, isApprovalMerging, isMergingNow, MERGING_MESSAGE, pendingConditions } from './on-approve.js';
import { withoutControls } from './pty-paste.js';
import { DELETING_MESSAGE, type TaskRouteDeps, type Refusal } from './server-tasks.js';
import { type Config, type Task, type TaskApproval, FEEDBACK_MAX, type HiveEvent, type State, type Trigger } from './types.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_CONFLICT = 409;
export const NOT_AWAITING_MESSAGE = 'tarefa não aguarda aprovação';
const NOT_HELD_MESSAGE = 'aprovação sem sessão aberta';
const FEEDBACK_MESSAGE = `feedback precisa ser texto de 1 a ${FEEDBACK_MAX} caracteres`;
const START_MESSAGE = 'start precisa ser true ou false';
// #134: an answer no transition takes would leave the task with nowhere to go; the reducer keeps it awaiting, the route says why
type UserTrigger = Extract<Trigger, 'approved' | 'feedback'>;
export const NO_EXIT_MESSAGE: Record<UserTrigger, string> = { approved: 'nenhuma transição sai desta etapa ao aprovar', feedback: 'nenhuma transição sai desta etapa com feedback' };
/** Start, Continue and Restart on a task awaiting approval (#268): the user approves or sends feedback instead. */
export const AWAITING_MESSAGE = 'tarefa aguarda aprovação: aprove ou envie feedback';
/** Aprovar on a task whose decomposition is not written yet (#865): its create button writes it and ends the stage itself. #784: no "GitHub",
 * since a hive-only Comb is refused too. */
export const DECOMPOSITION_MESSAGE = 'a decomposição ainda não foi escrita: use o botão de criar';

const refuse = (res: Response, refusal: Refusal): void => {
  res.status(refusal.status).json({ error: refusal.message });
};

/** A task awaiting approval and the approval it holds (#268, #693): what the routes check an answer against. */
export interface Awaiting { task: Task; approval: TaskApproval; isWaiting: boolean }

// The task a route acts on (#268): a live task activity's (#629), awaiting approval, and with a held session when `held` asks for one.
function awaiting(state: State, activityId: string, held: boolean): Awaiting | Refusal {
  const target = taskTarget(state, activityId);
  if ('status' in target) return target;
  const { approval } = target.activity;
  if (!approval) return { status: HTTP_CONFLICT, message: NOT_AWAITING_MESSAGE };
  if (target.activity.deleting) return { status: HTTP_CONFLICT, message: DELETING_MESSAGE }; // #1393: the reducer ignores the answer then
  return held && approval.until === undefined ? { status: HTTP_CONFLICT, message: NOT_HELD_MESSAGE } : { task: target.task, approval, isWaiting: target.activity.wait !== undefined };
}

// #134, #693: feedback goes where its transition does; an approve where the approval's verdict leads, the rule the reducer's answer reads
export const hasExit = (state: State, { task, approval, isWaiting }: Awaiting, trigger: UserTrigger): boolean =>
  (trigger === 'approved' ? approvable(state, task, approval, isWaiting) : answerable(state, task, trigger, isWaiting));

// The feedback the body asks for, or why not: its text, or the prompt a key names (#379: mergeBase, rendered on the task's base remote as
// the open route renders it), never both; without control characters, trimmed, 1 to FEEDBACK_MAX characters; start a boolean. Every task
// awaiting approval takes it, a wait on approval included (#685, #1181).
function feedbackEvent(activityId: string, body: unknown, task: Task, _state: State, config: Pick<Config, 'comb' | 'baseBranch'>): HiveEvent | Refusal {
  const { text, prompt, promptBase, start } = (body ?? {}) as Record<string, unknown>;
  const asked = promptText(prompt, promptBase, workspaceBase(config, taskWorkspace(config, task)).remote);
  if ('refused' in asked || (asked.text !== undefined && text !== undefined)) return { status: HTTP_BAD_REQUEST, message: PROMPT_MESSAGE };
  const given = asked.text ?? text;
  const trimmed = typeof given === 'string' ? withoutControls(given).trim() : '';
  if (trimmed === '' || trimmed.length > FEEDBACK_MAX) return { status: HTTP_BAD_REQUEST, message: FEEDBACK_MESSAGE };
  if (typeof start !== 'boolean') return { status: HTTP_BAD_REQUEST, message: START_MESSAGE };
  return { type: 'feedback', activityId, text: trimmed, start };
}

/** Whether the task's stage still has tasks to create before it ends (#1240): it creates them on approval, its decomposition is not written and
 * there is somewhere to write it (#784: the hive too; #832, #1260: the goal's own Jira or ClickUp source). The one rule the approve route and a merge by hand share, so
 * neither ends the stage with nothing written. With nowhere to write, the approve is plain. */
export function awaitsCreation(state: State, task: Task, config: Pick<Config, 'comb'>): boolean {
  const { hiveSource, sources } = config.comb;
  const hasTarget = hiveSource || sources.some((s) => s.type === 'github' || (writesOwnSource(s) && s.name === task.item.source));
  return hasTarget && createsPending(state, task);
}

// #1268: what outside the user still holds the wait refuses both answers
function heldWait(state: State, task: Task, held = heldConditions(state, task)): Refusal | undefined {
  return held.length === 0 ? undefined : { status: HTTP_CONFLICT, message: `falta passar: ${held.join(', ')}` };
}

// Why an approve that has somewhere to go waits (#268, #1240), from whichever door it came (the detail, a menu, the flow's button, the search): tasks
// still to create, a merge under way, or a wait something outside still holds
function heldApproval(activityId: string, task: Task, state: State, config: Pick<Config, 'comb'>): Refusal | undefined {
  if (awaitsCreation(state, task, config)) return { status: HTTP_CONFLICT, message: DECOMPOSITION_MESSAGE };
  if (isApprovalMerging(state.activities.find((a) => a.id === activityId))) return { status: HTTP_CONFLICT, message: MERGING_MESSAGE };
  return heldWait(state, task) ?? heldWait(state, task, pendingConditions(state, task)); // pending: a decomposition with nowhere to go holds no wait, yet its PR's merge does
}

/** What the approval routes take (#268, #1240): the server's one end of an approval, and the PRs it would merge. */
export interface ApprovalRouteDeps extends Pick<TaskRouteDeps, 'requireLive' | 'dispatch'> { approvals: Pick<ApprovalMerger, 'finish' | 'rows'> }

/** Aprovar, feedback and Estender on a task awaiting approval (#268): checked here, decided by the reducer (a held worker answers its Stop). An
 * approve ends through approvals.finish, which merges first where the stage asks (#1240), and the list says what it would merge. */
export function registerApprovalRoutes(app: Express, { requireLive, dispatch, approvals }: ApprovalRouteDeps): void {
  type Live = NonNullable<ReturnType<typeof requireLive>>;
  type Run = (req: Request, res: Response, live: Live, checked: Awaiting) => Promise<void>;
  const on = (method: 'get' | 'post', path: string, held: boolean, run: Run, trigger?: UserTrigger): void => {
    app[method](`/activities/:id/${path}`, async (req: Request, res: Response) => {
      const current = requireLive(res);
      if (!current) return;
      const checked = awaiting(current.state, activityParam(req), held);
      if ('status' in checked) return refuse(res, checked);
      if (trigger !== undefined && !hasExit(current.state, checked, trigger)) return refuse(res, { status: HTTP_CONFLICT, message: NO_EXIT_MESSAGE[trigger] });
      await run(req, res, current, checked);
    });
  };
  const answer = (res: Response, refusal: Refusal | undefined): void => {
    if (refusal === undefined) res.json({ ok: true });
    else refuse(res, refusal);
  };
  on('post', 'approve', false, async (req, res, { state, runtime }, { task }) => {
    const id = activityParam(req);
    const held = heldApproval(id, task, state, runtime.config);
    if (held !== undefined) return refuse(res, held);
    const press = pressOfBody(req.body);
    answer(res, press === undefined ? { status: HTTP_BAD_REQUEST, message: PRESS_MESSAGE } : await approvals.finish(id, press));
  }, 'approved');
  on('post', 'feedback', false, async (req, res, { state, runtime }, { task }) => {
    const id = activityParam(req);
    if (isMergingNow(state.activities.find((a) => a.id === id))) return refuse(res, { status: HTTP_CONFLICT, message: MERGING_MESSAGE }); // #1240
    const held = isApprovalHeld(state, task) ? heldWait(state, task) : undefined;
    if (held !== undefined) return refuse(res, held);
    const next = feedbackEvent(id, req.body, task, state, runtime.config);
    if (!('type' in next)) return refuse(res, next); // not 'status': benchmarkRunEnded carries one too
    await dispatch(next);
    res.json({ ok: true });
  }, 'feedback');
  on('post', 'approval/extend', true, async (req, res) => {
    await dispatch({ type: 'extendApproval', activityId: activityParam(req) });
    res.json({ ok: true });
  });
  on('get', 'approval/merge', false, async (_req, res, _live, { task }) => { res.json({ prs: await approvals.rows(task) }); });
}
