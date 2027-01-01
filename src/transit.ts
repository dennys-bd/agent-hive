import { activityOf, resultOf, slugOf, withActivity } from './activities.js';
import { liveDefaultAgent, stageAgentIn, stageModelFor } from './agents.js';
import { deletedAtEnd, endActions } from './end.js';
import { withoutControls } from './pty-paste.js';
import { forgetSession } from './record-kit.js';
import { ensureActivity, hasColumn, none, type Reduced, settleEntries, sourceWrites, stoppedWork, withError, withoutLeaving, withTask } from './reducer-kit.js';
import { renderPrompt, verdictsLine } from './spawn.js';
import { stageSession } from './task-runs.js';
import { forgetTerminals } from './terminal-runs.js';
import { canDismissError, canMoveToStage, enter, inFlow, onSource, sessionsOf, sourceOf, stageOf, taskId, workersOf } from './tasks.js';
import { hasFixedVerdicts, hiveAction, runsAgent } from './stage-agent.js';
import { exitName, exitOf, isAutomatic, needsHandover, resolveSession, retryTransition, takeTry, transitionByKey, transitionKey, transitionPrompt, verdictsOf, verdictText } from './transitions.js';
import {
  END, END_DEFAULTS, FEEDBACK_MAX, NO_TRANSITION, SESSION_RUNNING, STAGE_GONE, TRIES_OUT, type Activity, type Effect, type Handover, type Stage, type State, type Task, type Transition, type Trigger, type TryRecord,
} from './types.js';

// A stage end taking its transition (#134): the source writes, the move, the arrow the task came through. Out of reducer-kit.ts, which this
// would push past 400 lines. Pure: every function returns new objects.

/** How a stage ended (#134): its trigger, the verdict it gave, the user's feedback, and (#812) the free session whose hive_done ended it.
 * (#915) cause: the failed commands or checks a commands stage's or a wait's end names, what its try records. */
export interface EndOf { trigger: Trigger; verdict?: string; feedback?: string; sessionId?: string; cause?: string }

/** A stage end's outcome: the state, the task as stored, the stage it entered (none on end, a hold or a stop) and the source writes. */
export interface Advanced {
  state: State; moved: Task; next?: Stage; effects: Effect[];
  transition?: Transition; // the one taken
  handover?: Handover; // what the destination's next run is told, when the transition says more than its stage would
}

const held = (state: State, task: Task, effects: Effect[] = []): Advanced => ({ state: withTask(state, task), moved: task, effects });

// The task stays in its stage, out of the fill until a manual start or a move, with an error the card reads in the viewer's language
function halted(state: State, task: Task, error: string): Advanced {
  const born = ensureActivity(state, task);
  return { state: born ? withActivity(born.state, { ...stoppedWork(born.activity), error }) : state, moved: task, effects: [] };
}

// Out of the Hive, as past the last stage before #134: the task goes, its activity stays for its record
function left(state: State, task: Task, effects: Effect[]): Advanced {
  return { state: settleEntries(state.tasks, { ...state, tasks: state.tasks.filter((c) => taskId(c) !== taskId(task)) }), moved: task, effects };
}

/** The task stopped where it is with STAGE_GONE naming `gone` (#861): the stage its run started in was deleted, or its stage is unknown. Never
 * removed, so nothing closes a task because its stage is unknown. */
export const haltGone = (state: State, task: Task, gone: string): Advanced => halted(state, task, `${STAGE_GONE}${gone}`);

// The arrow the task came through and the tries it took, on its activity: what the card reads. A user's transition drops the tries (#134: a
// review's feedback earns the loop its tries back); a task with no activity gets one only when there is a try to keep. #915: the log keeps
// only the records of the counters it explains
function routed(state: State, task: Task, transition: Transition, tries: Record<string, number>): State {
  const kept = Object.keys(tries).length > 0;
  const live = activityOf(state, taskId(task));
  const born = live === undefined ? (kept ? ensureActivity(state, task) : undefined) : { state, activity: live };
  if (born === undefined) return state;
  const { tries: _was, tryLog, ...rest } = born.activity;
  const log = (tryLog ?? []).filter((r) => tries[r.transition] !== undefined);
  return withActivity(born.state, { ...rest, ...(kept ? { tries } : {}), ...(log.length > 0 ? { tryLog: log } : {}), via: transitionKey(transition) });
}

// Into `to` with a fresh entry, or out on end. A loop to its own stage is no new entry: `after`, the pin and the entry stay. No end: an epic's
// move (#213), which hands over nothing, since no run of its own would read it
function moveOn(state: State, task: Task, transition: Transition, end: EndOf | undefined, effects: Effect[]): Advanced {
  const next = stageOf(state.stages, transition.to);
  if (next === undefined) return { ...held(state, task, effects), transition };
  // #670: a transition conducted the task, so its source's entry never pulls it back, even with no activity (a stage action on a new task)
  const moved = next.name === task.stage ? task : { ...enter(task, next), placedByHand: true as const };
  const entered = resumesFree(settleEntries(state.tasks, withTask(state, moved)), moved, transition, end);
  const handover = end === undefined ? undefined : handoverOf(entered, moved, transition, next, end);
  return { state: handover === undefined ? entered : withHandover(entered, moved, handover), moved, next, effects, transition, ...(handover === undefined ? {} : { handover }) };
}

// #720: a free session that ended a stage whose own run left no session is what the destination's plain `continue` resumes (occupy reads the
// activity's sessionId), over an earlier stage's id left there. A session that ran the origin and a stage run holding the activity keep
// the activity as it is. Written whatever the destination resumes (a new session, a commands, evaluate or wait stage): the free session is the task's latest conversation, so a later continue stage should resume it
function resumesFree(state: State, task: Task, transition: Transition, end: EndOf | undefined): State {
  const live = activityOf(state, taskId(task));
  if (live === undefined || live.workerId !== undefined || end?.sessionId === undefined) return state;
  return stageSession(task, state, transition.from) === undefined ? withActivity(state, { ...live, sessionId: end.sessionId }) : state;
}

// The run that just ended, as `previous` resumes it (#134): the latest session that ran the origin; else the free session whose hive_done ended the
// stage (#812, #720: it ran no stage, so stageSession never finds it, and only the origin's own run beats it); else the activity's
function endedRun(state: State, task: Task, transition: Transition, end?: EndOf): Pick<Activity, 'sessionId'> {
  return { sessionId: stageSession(task, state, transition.from)?.id ?? end?.sessionId ?? activityOf(state, taskId(task))?.sessionId };
}

// What the destination's next run is told (#134), only when the transition says more than its stage would: its own prompt, a feedback, a
// session of its own. Rendered here, {verdict} and {feedback} in the item's single pass
function handoverOf(state: State, task: Task, transition: Transition, next: Stage, end: EndOf): Handover | undefined {
  if (!runsAgent(next) || !needsHandover(transition)) return undefined;
  const session = resolveSession(state, task, endedRun(state, task, transition, end), transition, next);
  const result = resultOf(state, taskId(task));
  const vars = { verdict: transition.when === 'verdict' ? verdictText(stageOf(state.stages, transition.from), result) : '', feedback: end.feedback ?? '' };
  const prompt = renderPrompt(transitionPrompt(transition, next, session.policy), task.item, result, vars) + verdictsLine(next); // #134: the destination's verdicts, whatever session reads it
  return session.policy === 'continue' ? { prompt, sessionId: session.sessionId } : { prompt };
}

// The handover on the task's activity, born for it when it has none: the next spawn takes it
function withHandover(state: State, task: Task, handover: Handover): State {
  const born = ensureActivity(state, task);
  return born ? withActivity(born.state, { ...born.activity, handover }) : state;
}

/** The activity without its handover (#134): a session typed into already has it. */
export function withoutHandover(state: State, task: Task): State {
  const live = activityOf(state, taskId(task));
  if (live?.handover === undefined) return state;
  const { handover: _handover, ...rest } = live;
  return withActivity(state, rest);
}

/** Whether `transition` hands `next` the session the task's run holds now (#134): only then may the run go on in place, a held Stop included. */
export function keepsRun(state: State, task: Task, transition: Transition, next: Stage): boolean {
  const live = activityOf(state, taskId(task));
  const session = resolveSession(state, task, endedRun(state, task, transition), transition, next);
  return runsAgent(next) && session.policy === 'continue' && session.sessionId === live?.sessionId && sameModel(state, live.workerId, next);
}

// #692: --model is passed only at launch, so a run goes on in place only on the model `next` would launch with. A hand pick lasts until the run
// leaves its stage. The agent's default model (Config.agentModels) is left out: resumableBy keeps the agent, so it is the same on both sides
function sameModel(state: State, workerId: string | undefined, next: Stage): boolean {
  const worker = state.workers.find((w) => w.id === workerId);
  if (worker === undefined || next.name === worker.stage) return true;
  const agent = worker.agent ?? stageAgentIn(state, next);
  const defaultAgent = liveDefaultAgent(state);
  const ran = stageOf(state.stages, worker.stage);
  const live = worker.launch?.model ?? (ran === undefined ? undefined : stageModelFor(ran, agent, defaultAgent));
  return live === stageModelFor(next, agent, defaultAgent);
}

const firstLine = (text: string): string => text.split('\n').find((line) => line.trim() !== '')?.trim() ?? '';
// Command and CI output reach the record raw: no control characters (the page may paste it into a pty) and capped, as an evidence is
const shown = (text: string): string => withoutControls(text).slice(0, FEEDBACK_MAX);

// The try take just counted (#915), as the try history reads it: the failed names a commands stage's or a wait's end gave, else the exit name; the
// first line of what {verdict} reads, only on a verdict end (a done carries no evidence, and an older verdict may still sit on the record), or of
// the CI output a wait's ciFailed left there (#1183)
function tryRecord(state: State, task: Task, transition: Transition, end: EndOf, n: number): TryRecord {
  const result = resultOf(state, taskId(task));
  const ciText = end.trigger === 'ciFailed' ? verdictText({ action: 'wait' }, result) : '';
  const text = end.trigger === 'verdict' ? verdictText(stageOf(state.stages, transition.from), result) : ciText;
  return {
    transition: transitionKey(transition), n, max: transition.maxTries ?? 0, cause: shown(end.cause ?? exitName(end.trigger, end.verdict)),
    error: shown(firstLine(text)), at: new Date().toISOString(), stage: transition.to,
  };
}

// The record on the activity after the move, which a task leaving on end keeps too; the destination's session when the handover names one
function logged(advanced: Advanced, task: Task, record: TryRecord): Advanced {
  const live = activityOf(advanced.state, taskId(task));
  if (live === undefined) return advanced;
  const sessionId = advanced.handover?.sessionId;
  const entry: TryRecord = sessionId === undefined ? record : { ...record, sessionId };
  return { ...advanced, state: withActivity(advanced.state, { ...live, tryLog: [...(live.tryLog ?? []), entry] }) };
}

/** What a clearSession stage's end leaves (#494): the state with its run's session forgotten, and the removal of its transcript. */
interface Cleared { state: State; effects: Effect[] }

// The run's session a stage with clearSession forgets as `transition` takes the task out (#494): the activity's, only when it ran that stage
// (a free session's end may leave an earlier stage's id there, #812) and no stage run still holds the task (a free session's end leaves a live
// stage run running). A loop stays in the stage; a destination the state lacks holds the task. The transcript goes only under
// deleteActivity.transcripts, as the panel's clear does (#304). The record's usage is never touched, so the totals stay
export function clearedRun(state: State, task: Task, transition: Transition): Cleared {
  const live = activityOf(state, taskId(task));
  const leaves = transition.to === END || (transition.to !== transition.from && stageOf(state.stages, transition.to) !== undefined);
  const id = live?.workerId === undefined ? live?.sessionId : undefined;
  const session = id === undefined ? undefined : sessionsOf(state, taskId(task)).find((s) => s.id === id);
  if (!leaves || live === undefined || session === undefined || stageOf(state.stages, transition.from)?.clearSession !== true || !session.stages.includes(transition.from)) {
    return { state, effects: [] };
  }
  const effects: Effect[] = state.deleteActivity.transcripts ? [{ type: 'removeTranscripts', task, activity: live, session }] : [];
  return { state: forgetSession(state, task, session.id), effects };
}

/** A task at the end (#1393): `key` names the transition it came through, '' for a finish outside the flow; one that is gone adds nothing. Its
 * source actions hold it, leaving, until the last one's ok closes it (closeTask); with none to wait for it leaves now. */
export function atEnd(state: State, task: Task, key: string): Advanced {
  const arrow = transitionByKey(state.transitions, key);
  const source = sourceOf(task);
  const { ending: _ending, leaving: _leaving, ...fresh } = task;
  const actions = endActions(onSource(arrow?.sources, source), onSource((state.end ?? END_DEFAULTS).sources, source));
  const { task: written, effects } = sourceWrites(fresh, actions);
  const last = effects.reduce((found, e, i) => (e.type === 'sourceAction' ? i : found), -1);
  if (last === -1) {
    const cleared = arrow === undefined ? { state, effects: [] } : clearedRun(state, written, arrow);
    return left(cleared.state, written, [...effects, ...cleared.effects]);
  }
  const marked = effects.map((e, i): Effect => (e.type === 'sourceAction' ? { ...e, end: i === last ? 'last' : 'step' } : e));
  return held(state, { ...written, leaving: true, ending: key }, marked);
}

// #1393: the end's deletion comes before its source writes, so a refusal by git writes nothing. The task waits in its stage, stopped so no
// fill takes it; activityDeleted goes on with atEnd. A free session still open would lose its folder under it: the task stops instead. #1429:
// leaving from here on, so a boot tells an end in flight from one that failed, which has ending alone
function deletion(state: State, task: Task, live: Activity, key: string): Advanced {
  const ending: Task = { ...task, ending: key };
  if (workersOf(state, task).some((w) => w.freeSession && w.runId !== undefined)) {
    const stopped = halted(state, ending, SESSION_RUNNING);
    return { ...stopped, state: withTask(stopped.state, ending) };
  }
  const slug = slugOf(state, taskId(task));
  const closed = forgetTerminals(state, state.terminals.filter((t) => t.activityId === live.id), () => slug); // #573: never git under one
  const { error: _error, ...clean } = activityOf(closed.state, taskId(task)) ?? live;
  const marked: Activity = { ...stoppedWork(clean), deleting: true };
  const leaving: Task = { ...ending, leaving: true };
  return held(withActivity(closed.state, marked), leaving, [...closed.effects, { type: 'deleteActivity', activity: marked, task: leaving, scope: state.deleteActivity }]);
}

// The end from its first step (#1393): the activity first, when Settings has one deleted, then the source actions. One way in for a transition
// and for a boot (#1429), so the order is the same after a restart
function reachEnd(state: State, task: Task, key: string): Advanced {
  const live = deletedAtEnd(task, state);
  return live === undefined ? atEnd(state, task, key) : deletion(state, task, live, key);
}

// A leaving write in flight when the Hive died never answers (#286): the task carries this until the user starts it again or closes it
const LEAVING_LOST = 'a ação na source não terminou';

// #1429: sourceWrites moved boardColumn as it emitted the write, so the list run again skips a move the source may never have got. While the
// write's mark is there no poll has shown it: written once more. Read as the file held it, so its column is checked
function lostMove(task: Task, effects: readonly Effect[]): Effect[] {
  const column: unknown = task.columnWrite?.column;
  if (typeof column !== 'string' || !hasColumn(task) || effects.some((e) => e.type === 'setColumn')) return [];
  return [{ type: 'setColumn', itemId: taskId(task), column }];
}

function resumed(state: State, task: Task): Reduced {
  if (task.ending === undefined) return none(withError(state, task, LEAVING_LOST)); // no end to run: a leaving action between two stages
  const { state: next, effects } = reachEnd(state, task, task.ending);
  const isDeleting = effects.some((e) => e.type === 'deleteActivity'); // its moves come with activityDeleted, none was written yet
  return { state: next, effects: isDeleting ? effects : [...lostMove(task, effects), ...effects] };
}

/** The tasks that were leaving when the Hive died (#1429), on the booted state: an end in flight runs again from its first step, every step
 * being safe to repeat, and any other leaving action, which never answers, is an error. */
export function resumeEnds(state: State, interrupted: readonly Task[]): Reduced {
  return interrupted.reduce<Reduced>((acc, task) => {
    const next = resumed(acc.state, withoutLeaving(task));
    return { state: next.state, effects: [...acc.effects, ...next.effects] };
  }, none(state));
}

// A transition past its count (#915: take's and a retry's): its sources written in order, as onFinish was (#286, #515), a leaving action
// holding the task until the source answers; then the arrow and the tries on the activity, and the move. No end: an epic's (#213). A stage
// with clearSession forgets its run's session on the way out (#494)
function pass(state: State, task: Task, transition: Transition, end: EndOf | undefined, tries: Record<string, number>): Advanced {
  const { ending: _ending, ...fresh } = task; // #1393: this passage replaces an end that failed
  if (transition.to === END) {
    const key = transitionKey(transition);
    return { ...reachEnd(routed(state, fresh, transition, tries), fresh, key), transition };
  }
  const { task: written, effects } = sourceWrites(fresh, onSource(transition.sources, sourceOf(fresh)));
  const marked = routed(state, written, transition, tries);
  if (written.leaving) return { ...held(marked, written, effects), transition };
  const cleared = clearedRun(marked, written, transition); // #494: before the move; by the config rule no destination resumes it
  return moveOn(cleared.state, written, transition, end, [...effects, ...cleared.effects]);
}

/** The task through `transition` (#134): an automatic one with maxTries counts a try first, and out of them the task stops in its stage with
 * TRIES_OUT, its verdict kept on the record; then pass. A counted try leaves its record (#915); the exhausting end is no try. A task already
 * leaving is left as it is. */
export function take(state: State, task: Task, transition: Transition, end: EndOf): Advanced {
  if (task.leaving) return { ...held(state, task), transition };
  const live = activityOf(state, taskId(task));
  const tries = isAutomatic(transition.when) ? takeTry(live, transition) : {};
  if (tries === undefined) return halted(state, task, `${TRIES_OUT}${exitName(transition.when, transition.verdict)} · ${transition.maxTries ?? 0}`);
  const advanced = pass(state, task, transition, end, tries);
  const key = transitionKey(transition);
  const n = tries[key] ?? 0;
  return n > (live?.tries?.[key] ?? 0) ? logged(advanced, task, tryRecord(state, task, transition, end, n)) : advanced;
}

/** A show epic through `transition` (#213): pass's source writes, its arrow and its move, with no try counted or recorded and no handover, as
 * the epic runs nothing (a try limit would only halt it in a loop). A leaving action holds it until the source answers, as pass does. */
export const follow = (state: State, task: Task, transition: Transition): Advanced => pass(state, task, transition, undefined, {});

/** hive_done's result with its verdict (#134): `result.verdict = { name, evidence? }`, what {verdict} and the panel read. The evidence loses
 * its control characters, as the user's feedback does: it is rendered into prompts and may be typed into a live pty. */
export const withVerdict = (result: Record<string, unknown> | undefined, verdict?: string, evidence?: string): Record<string, unknown> | undefined =>
  (verdict === undefined ? result : { ...result, verdict: { name: verdict, ...(evidence === undefined ? {} : { evidence: withoutControls(evidence) }) } });

const EVIDENCE_ALONE_MESSAGE = 'evidence needs a verdict';
const NO_VERDICT_MESSAGE = 'this stage gives no verdict';
const EVIDENCE_SIZE_MESSAGE = `evidence must be at most ${FEEDBACK_MAX} characters`;

/** What a missing verdict is checked against (#493): whether the stage has a done exit to take the task, and the call's own result. #693:
 * hasApproved, whether it has an approved one, the only exit an approval stage's verdict-less end can take; absent reads as none. */
export interface VerdictEnd { hasDone: boolean; hasApproved?: boolean; result?: Record<string, unknown> }

// #493: without a done exit a missing verdict would stop the task; a verdict key in result is the agent's verdict in the wrong field
function missingVerdict(allowed: readonly string[], end: VerdictEnd): string | undefined {
  const misplaced = end.result !== undefined && 'verdict' in end.result;
  if (allowed.length === 0 || (end.hasDone && !misplaced)) return undefined;
  const named = `verdict is missing: pass one of this stage's: ${allowed.join(', ')}`;
  return misplaced ? `${named}, in its own verdict field, not inside result` : named;
}

/** Why hive_done's verdict is refused, or undefined (#134): one of the stage's verdicts, the list named when it is not or when it is missing
 * and nothing else takes the task (#493); an evidence only with a verdict, at most FEEDBACK_MAX characters. Here, beside withVerdict, rather
 * than in mcp.ts, which it would push past 400 lines. */
export function verdictProblem(verdict: string | undefined, evidence: string | undefined, stage: Pick<Stage, 'action' | 'approval' | 'prompt' | 'skill' | 'verdicts'> | undefined, end: VerdictEnd): string | undefined {
  const allowed = stage === undefined ? [] : verdictsOf(stage);
  // a stage whose verdicts are the Hive's own (commands, evaluate) keeps #339's answer: the agent was never asked for one
  const own = stage === undefined || hasFixedVerdicts(stage) ? [] : allowed;
  // an approval stage never has a done exit (config-transitions): its end waits for the user, who can approve a verdict-less one only
  // through an approved transition (#693); without one the agent must name a verdict that has its own
  const taken = { ...end, hasDone: end.hasDone || (stage?.approval === true && end.hasApproved === true) };
  if (verdict === undefined) return missingVerdict(own, taken) ?? (evidence === undefined ? undefined : EVIDENCE_ALONE_MESSAGE);
  if (!allowed.includes(verdict)) return allowed.length === 0 ? NO_VERDICT_MESSAGE : `verdict must be one of this stage's: ${allowed.join(', ')}`;
  return evidence !== undefined && evidence.length > FEEDBACK_MAX ? EVIDENCE_SIZE_MESSAGE : undefined;
}

/** A move by hand (#134): the tries, their log (#915) and the arrow go with the stage left behind. */
export function unrouted(state: State, id: string): State {
  const live = activityOf(state, id);
  if (live === undefined || (live.tries === undefined && live.via === undefined && live.tryLog === undefined)) return state;
  const { tries: _tries, via: _via, tryLog: _tryLog, ...rest }: Activity = live;
  return withActivity(state, rest);
}

/** A stage end (#134): the transition its trigger fires, taken; none, and the task stops in its stage with NO_TRANSITION. A run whose stage was
 * deleted under it (stageGone), or a stage this state does not have, halts the task with STAGE_GONE (#861): no transition, no source write. */
export function advance(state: State, task: Task, end: EndOf): Advanced {
  if (task.leaving) return held(state, task);
  if (!inFlow(task)) return held(state, task); // #566: no stage, no transition
  const gone = activityOf(state, taskId(task))?.stageGone;
  if (gone !== undefined || stageOf(state.stages, task.stage) === undefined) return haltGone(state, task, gone ?? task.stage);
  const transition = exitOf(state, task.stage, end.trigger, end.verdict);
  return transition ? take(state, task, transition, end) : halted(state, task, `${NO_TRANSITION}${exitName(end.trigger, end.verdict)}`);
}

/** Retry (#915): a task stopped with TRIES_OUT takes the spent transition again, as its automatic try would have: that transition's counter
 * back at 0 and its records gone, the other transitions' kept; the error and the stop go so its next run starts. The user's act: it counts no
 * try and records none. Undefined when the task is not halted so, the transition is gone, or a run holds it or it is leaving. */
export function retry(state: State, id: string): Reduced | undefined {
  const task = state.tasks.find((t) => taskId(t) === id);
  const live = activityOf(state, id);
  const transition = task && retryTransition(state, task, live?.error);
  if (task === undefined || live === undefined || transition === undefined || !canMoveToStage(task, state)) return undefined;
  const { error: _error, stopped: _stopped, stoppedAt: _stoppedAt, ...unstopped } = live;
  const { [transitionKey(transition)]: _spent, ...tries } = live.tries ?? {};
  const { state: next, effects } = pass(withActivity(state, unstopped), task, transition, { trigger: transition.when, verdict: transition.verdict }, tries);
  return { state: next, effects };
}

/** Dismiss (#354): the task's error goes, whatever set it, and so does its stop in a stage with an action (commands, a wait, delete
 * activity), which holds no session: the action acts again on the same dispatch. A prompt stage keeps the stop, or the fill would start a
 * session at once; someone starts it. Moves nothing, writes nothing to the source, keeps tries and tryLog (resetting them is retry's).
 * Undefined when the task is unknown, has no error, or canDismissError refuses it: a live worker owns the activity and would race this. */
export function dismissError(state: State, id: string): Reduced | undefined {
  const task = state.tasks.find((t) => taskId(t) === id);
  const live = activityOf(state, id);
  if (task === undefined || live?.error === undefined || !canDismissError(task, state)) return undefined;
  const { error: _error, ...cleared } = live;
  const { stopped: _stopped, stoppedAt: _stoppedAt, ...unstopped } = cleared;
  const hasAction = hiveAction(stageOf(state.stages, task.stage)) !== undefined; // #710: a skill stage keeps its stop, as a prompt stage does
  // A prompt stage stops even when the error came without a stop, or the fill would start a session on this dispatch
  const held: Activity = cleared.stopped === true ? cleared : { ...cleared, stopped: true, stoppedAt: new Date().toISOString() };
  return { state: withActivity(state, hasAction ? unstopped : held), effects: [] };
}
