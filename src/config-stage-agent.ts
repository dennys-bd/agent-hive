import { isSpecializedAgent } from './launch-pick.js';
import { checksApproval, SKILL_NAME } from './stage-agent.js';
import { APPROVE_ACTIONS, type ApproveAction, type Stage } from './types.js';
import { failField } from './reason.js';

// A stage's skill and specialized agent in hive.config.json (#710), out of config.ts, which is over 400 lines.

/** The two stage shapes the wait action replaced (#1191), refused with what to write instead and never converted: there is no legacy path. First
 * of a stage's checks, so no other fault of it hides the answer. */
export function refuseRetired(raw: Record<string, unknown>, field: string): void {
  if (raw.action === 'waitForCi') failField(`${field}.action`, 'waitForCiRetired');
  if (raw.approval !== true || raw.action !== undefined || raw.prompt !== undefined || raw.skill !== undefined) return;
  failField(`${field}.approval`, 'approvalAlone');
}

/** Whether a raw stage runs an agent (#710): a skill stage, or no action and a prompt. What config.ts's combinations read before the stage exists. */
export const runsAgentRaw = (raw: Record<string, unknown>): boolean => raw.action === 'skill' || (raw.action === undefined && raw.prompt !== undefined);

/** Whether a raw stage's action is one the Hive runs itself (#710): any action but skill, which runs an agent and takes a prompt stage's keys. */
export const hiveActionRaw = (raw: Record<string, unknown>): boolean => raw.action !== undefined && raw.action !== 'skill';

const requireSkill = (value: unknown, field: string): string =>
  (typeof value === 'string' && SKILL_NAME.test(value) ? value : failField(field, 'skillName'));

/** skill (#710): required with action skill, one folder name of the plugin's skills/, refused with any other action or none. specializedAgent:
 * hive:<name>, on a stage that runs an agent only. Whether the workspace's plugin has either is the run's to check (spec decision 5). */
export function parseStageAgent(raw: Record<string, unknown>, field: string): Pick<Stage, 'skill' | 'specializedAgent'> {
  if (raw.action !== 'skill' && raw.skill !== undefined) failField(`${field}.skill`, 'needs', { other: '"action": "skill"' });
  const skill = raw.action === 'skill' ? { skill: requireSkill(raw.skill, `${field}.skill`) } : {};
  if (raw.specializedAgent === undefined) return skill;
  if (!runsAgentRaw(raw)) failField(`${field}.specializedAgent`, 'agentStage');
  if (!isSpecializedAgent(raw.specializedAgent)) return failField(`${field}.specializedAgent`, 'specializedAgent');
  return { ...skill, specializedAgent: raw.specializedAgent };
}

const isApproveAction = (value: unknown): value is ApproveAction => APPROVE_ACTIONS.some((action) => action === value);

/** onApprove (#1240): what approving the stage does first, each action once, kept in the order they run. Only a stage that asks for approval
 * takes it: `approval: true`, or a wait checking approval. `conditions` is the wait's, already parsed. */
export function parseOnApprove(raw: Record<string, unknown>, field: string, { conditions }: Pick<Stage, 'conditions'>): Pick<Stage, 'onApprove'> {
  const value = raw.onApprove;
  if (value === undefined) return {};
  if (!Array.isArray(value) || !value.every(isApproveAction) || new Set(value).size !== value.length) return failField(`${field}.onApprove`, 'listEachOnce', { values: APPROVE_ACTIONS.join(', ') });
  const asksApproval = raw.approval === true || checksApproval({ ...(raw.action === 'wait' ? { action: 'wait' as const } : {}), ...(conditions === undefined ? {} : { conditions }) });
  if (!asksApproval) failField(`${field}.onApprove`, 'onApproveStage');
  return { onApprove: APPROVE_ACTIONS.filter((action) => value.includes(action)) };
}
