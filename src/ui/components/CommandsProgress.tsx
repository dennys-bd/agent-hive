import { knownAgent, AGENTS } from '../../agents';
import { activityOf, resultOf } from '../../activities';
import { stageChannel } from '../../console';
import { type SpawnFailureCode, spawnFailureCode } from '../../spawn-failure';
import { stageOf } from '../../tasks';
import { CHECKS_FAILED, CI_FAILED, EVALUATION_FAILED, EVALUATION_REJECTED, type ItemAction, NO_TRANSITION, SESSION_RUNNING, SOURCE_ACTION_FAILED, SPAWN_FAILED, STAGE_GONE, TRIES_OUT, type State, type Task } from '../../types';
import { Button } from '@/components/ui/button';
import { useOpenStageOutput } from '@/hooks/use-console';
import { type MessageKey, t, tPlural } from '@/i18n';
import { exitLabel } from '@/lib/flow-labels';

// A commands stage on the task (#755): the command running while the stage runs, the failure once it failed, and the way to its output, the
// activity's locked console tab. The card's footer and the status box read these.

type Work = Pick<State, 'stages' | 'activities' | 'activityRecords'>;

/** The command running and its place in the stage's list, `executando lint · 2/4`; undefined while no commands stage runs, and while the worktree
 * setup runs, whose own line shows first. */
export function commandsProgress(task: Task, state: Work): string | undefined {
  const live = activityOf(state, task.item.itemId);
  const run = live?.commands;
  if (run === undefined || live?.setup !== undefined) return undefined;
  const names = stageOf(state.stages, run.stage)?.commands ?? [];
  return t('stageCommands.running', { name: names[run.at] ?? '', n: run.at + 1, total: names.length });
}

/** An evaluation's phase (#877): `avaliando · 2 revisores`, then `julgando`; undefined with none, and while the worktree setup's own line shows. */
export function evaluateProgress(task: Task, state: Work): string | undefined {
  const live = activityOf(state, task.item.itemId);
  const run = live?.evaluate;
  if (run === undefined || live?.setup !== undefined) return undefined;
  if (run.phase === 'judging') return t('stageEvaluate.judging');
  const n = stageOf(state.stages, run.stage)?.reviewers?.length ?? 0;
  return tPlural('stageEvaluate.reviewing', n, { n });
}

// #945: one short message per spawn failure code; a map, not a template key, so tsc checks every code has its copy
const START_FAILED: Record<SpawnFailureCode, MessageKey> = {
  agent_missing: 'start.failed.agent_missing', no_workspace: 'start.failed.no_workspace', workspace_gone: 'start.failed.workspace_gone',
  command_disabled: 'start.failed.command_disabled', setup_failed: 'start.failed.setup_failed', checkout_dirty: 'start.failed.checkout_dirty',
  git_failed: 'start.failed.git_failed', pty_failed: 'start.failed.pty_failed', error: 'start.failed.error',
  account_claude_missing: 'start.failed.account_claude_missing',
  account_claude_mismatch: 'start.failed.account_claude_mismatch',
  account_claude_unreachable: 'start.failed.account_claude_unreachable',
  account_copilot_missing: 'start.failed.account_copilot_missing',
  account_copilot_mismatch: 'start.failed.account_copilot_mismatch',
  account_copilot_unreachable: 'start.failed.account_copilot_unreachable',
  account_github_missing: 'start.failed.account_github_missing',
  account_github_mismatch: 'start.failed.account_github_mismatch',
  account_github_unreachable: 'start.failed.account_github_unreachable',
};

/** A failed start's error (#945): what the reducer's spawnFailed writes on the activity. */
export const isStartFailure = (error: string | undefined): error is string => error?.startsWith(SPAWN_FAILED) === true;
/** The spawn's own message behind a failed start's error (#945): a path, git's lines; the details panel shows it only when asked. */
export const startFailureRaw = (error: string): string => error.slice(SPAWN_FAILED.length);

/** A spawn failure's short message by its code (#945), in the viewer's language; an account refusal names its agent from AGENTS (#953): no copy names one. */
export function startFailureText(message: string): string {
  const code = spawnFailureCode(message);
  const agent = code.startsWith('account_') ? knownAgent(code.split('_')[1]) : undefined; // github is no agent: its copy has no {agent}
  return t(START_FAILED[code], agent === undefined ? undefined : { agent: AGENTS[agent].label });
}

/** The bar's toast (#953): an account refusal's copy; any other State.error as the server wrote it. */
export const barError = (error: string): string => (spawnFailureCode(error).startsWith('account_') ? startFailureText(error) : error);

// #1075: one key per source action, so tsc checks every action has its copy
const SOURCE_ACTION_KEY: Record<ItemAction['type'], MessageKey> = {
  archive: 'sourceAction.failed.archive', remove: 'sourceAction.failed.remove', close: 'sourceAction.failed.close', delete: 'sourceAction.failed.delete',
};
const isItemAction = (name: string): name is ItemAction['type'] => Object.hasOwn(SOURCE_ACTION_KEY, name);
const WORDS_AT = ' · ';

// The action before the first ` · `, the source's words after it; anything else stays as the server wrote it
function sourceActionText(error: string): string {
  const rest = error.slice(SOURCE_ACTION_FAILED.length);
  const at = rest.indexOf(WORDS_AT);
  const action = at < 0 ? '' : rest.slice(0, at);
  return isItemAction(action) ? t(SOURCE_ACTION_KEY[action], { reason: rest.slice(at + WORDS_AT.length) }) : error;
}

/** A task's error as the page shows it: a failed start's short message, a commands stage's, a wait's or an evaluation's failure, a stage end with no
 * transition, a transition out of tries, a refused source action (#945, #755, #834, #134, #1075), in the viewer's language; any other as the state holds it. */
export function taskError(error: string): string {
  if (error.startsWith(SPAWN_FAILED)) return startFailureText(startFailureRaw(error)); // not isStartFailure: its guard would narrow the rest to never
  if (error.startsWith(CHECKS_FAILED)) return t('stageCommands.failed', { list: error.slice(CHECKS_FAILED.length) });
  if (error.startsWith(CI_FAILED)) return t('stageCi.failed', { list: error.slice(CI_FAILED.length) });
  if (error.startsWith(EVALUATION_REJECTED)) return t('stageEvaluate.rejected', { list: error.slice(EVALUATION_REJECTED.length) }); // #877
  if (error.startsWith(EVALUATION_FAILED)) return t('stageEvaluate.failed', { reason: error.slice(EVALUATION_FAILED.length) }); // #877
  if (error.startsWith(STAGE_GONE)) return t('stage.error.stageGone', { stage: error.slice(STAGE_GONE.length) }); // #861
  if (error.startsWith(NO_TRANSITION)) return t('stage.error.noTransition', { trigger: exitLabel(error.slice(NO_TRANSITION.length)) });
  if (error.startsWith(SOURCE_ACTION_FAILED)) return sourceActionText(error); // #1075: not in FAILURES, a source's refusal is no stage's commands failing
  if (error === SESSION_RUNNING) return t('stage.error.sessionRunning'); // #1393
  if (!error.startsWith(TRIES_OUT)) return error;
  const [name, max] = error.slice(TRIES_OUT.length).split(' · ');
  return t('stage.error.triesOut', { trigger: exitLabel(name), n: max ?? '' });
}
const FAILURES: readonly string[] = [CHECKS_FAILED, CI_FAILED, EVALUATION_REJECTED, EVALUATION_FAILED, NO_TRANSITION, TRIES_OUT, STAGE_GONE];
const isStageFailure = (error: string | undefined): error is string => error !== undefined && FAILURES.some((prefix) => error.startsWith(prefix));

// The stage whose output ver saída opens: the one running, else the task's own once its commands failed there
function outputStage(task: Task, state: Work): string | undefined {
  const live = activityOf(state, task.item.itemId);
  if (live?.commands !== undefined) return live.commands.stage;
  return live?.error?.startsWith(CHECKS_FAILED) ? task.stage : undefined;
}

// The execution ver saída shows: the running one, else the one the record's verdict names; none, no link, never a tab of the whole channel
function outputRun(task: Task, state: Work): string | undefined {
  const live = activityOf(state, task.item.itemId)?.commands;
  if (live !== undefined) return live.runId;
  const verdict = resultOf(state, task.item.itemId)?.commands;
  const runId = typeof verdict === 'object' && verdict !== null ? (verdict as { runId?: unknown }).runId : undefined;
  return typeof runId === 'string' ? runId : undefined;
}

/** ver saída: the task's locked console tab on its commands stage's channel, scoped to that execution. Nothing outside a Dashboard, with no
 * commands stage to show or no execution to name. */
export function StageOutputButton({ task, state }: { task: Task; state: Work }) {
  const open = useOpenStageOutput();
  const stage = outputStage(task, state);
  const run = outputRun(task, state);
  if (open === undefined || stage === undefined || run === undefined) return null;
  return (
    <Button
      type="button" variant="ghost" size="xs" className="h-auto px-1.5 py-0.5 font-normal text-muted-foreground text-xs"
      onClick={() => open(task.item.itemId, stageChannel(stage).id, run)}
    >
      {t('stageCommands.viewOutput')}
    </Button>
  );
}

/** The status box's line: a commands stage's progress or an evaluation's (#877), the failure after either or after a wait's CI, with ver saída
 * where there is output; nothing otherwise. What a wait waits for is the box's own word (#1268). */
export function CommandsLine({ task, state }: { task: Task; state: Work }) {
  const error = activityOf(state, task.item.itemId)?.error;
  const text = commandsProgress(task, state) ?? evaluateProgress(task, state) ?? (isStageFailure(error) ? taskError(error) : undefined);
  if (text === undefined) return null;
  return (
    <p className="flex min-w-0 items-center gap-2 text-muted-foreground text-xs">
      <span className="min-w-0 truncate">{text}</span>
      <StageOutputButton task={task} state={state} />
    </p>
  );
}
