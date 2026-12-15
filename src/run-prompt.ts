// What a stage run is told when it starts (#283, #134), out of server-spawn.ts, which was at its size limit (#1196).
import { renderPrompt, stackedPrLine, verdictsLine, withHandoff } from './spawn.js';
import { agentPrompt } from './stage-agent.js';
import type { Effect, Stage, Task, TaskBase } from './types.js';

type SpawnEffect = Extract<Effect, { type: 'spawn' }>;

// The stacked-PR line when the popup asked for it (#131): every run of the task is told, its stage prompt or a handover's (#134)
const stackedLine = (base?: TaskBase): string => (base?.tellWorker ? stackedPrLine(base.ref) : '');

/** The rendered stage prompt with the task's result (#99), the verdicts line (#134) and the stacked-PR line when the popup asked for it (#131): what every stage run
 * (spawn or continuation) is told, so the line follows the task through every stage. How to end the stage is not here: it is the
 * protocol, handed to the agent at launch (#167). */
export const stagePrompt = (stage: Stage, task: Task, result?: Record<string, unknown>, base?: TaskBase): string =>
  renderPrompt(agentPrompt(stage) ?? '', task.item, result) + verdictsLine(stage) + stackedLine(base); // #710: a skill stage's /hive:<skill>

/** Continue's prompt (#283): the session already holds the stage's prompt and its launch the protocol (#167), so a fixed English line is enough. */
export const CONTINUE_PROMPT = 'You were stopped in the middle of this stage. Continue from where you left off.';

/** What the run after a block is told (#1196). True too when the relation was removed instead of the blocker closed. */
export const UNBLOCKED_PROMPT = 'You stopped this stage because another issue blocked it. Nothing blocks it any more. Continue from where you left off.';

// What a spawn is told (#283, #134): a handover's prompt, composed by the transition, with the stacked-PR line; else the stage's prompt for a
// stage run, Continue's line for a resume, and the end of the block for a blocked session (#1196), whose start may have chosen a base.
const ownPrompt = ({ run, stage, activity, task, prompt, result }: SpawnEffect): string => {
  if (prompt !== undefined) return prompt + stackedLine(activity.base);
  if (run === 'unblocked') return UNBLOCKED_PROMPT + stackedLine(activity.base);
  return run === 'continue' ? CONTINUE_PROMPT : stagePrompt(stage, task, result, activity.base);
};
/** What a spawn is told, whole: a handoff stage's new session reads the previous stage's handoff first (#692). */
export const runPrompt = (effect: SpawnEffect): string => withHandoff(ownPrompt(effect), effect.stage, effect.result, effect.session);
