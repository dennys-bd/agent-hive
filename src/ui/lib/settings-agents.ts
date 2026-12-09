// Settings › execução's agents (#482): each agent's default model as typed, its cheap and strong models (#1129) and its switch, and the
// problems a save would meet, named before the round trip as parseConfig names them.
import { agentName, isAvailable } from '../../agents.js';
import { foreignModel } from '../../config-agent-args.js';
import { isLaunchModel } from '../../launch-pick.js';
import { AGENT_IDS, type AgentAvailability, type AgentId, TIER_CELLS, type TierCell, type TierCells } from '../../types.js';
import { t } from '../i18n.js';
import type { SettingsDraft, SettingsProblem } from './settings-form.js';
import { isAgentDraft, type StageDraft } from './settings-stages.js';

const perAgent = <T>(of: (id: AgentId) => T): Record<AgentId, T> => Object.fromEntries(AGENT_IDS.map((id) => [id, of(id)])) as Record<AgentId, T>;

export const agentModelsDraft = (saved?: Partial<Record<AgentId, string | null>>): Record<AgentId, string> => perAgent((id) => saved?.[id] ?? '');
export const agentModelsFrom = (draft: Record<AgentId, string>): Record<AgentId, string | null> => perAgent((id) => draft[id].trim() || null);
/** #1129: a tier cell as typed, '' = no model written (the session's model). */
export type TierDraft = Record<TierCell, string>;
export const agentTiersDraft = (saved?: Partial<Record<AgentId, TierCells>>): Record<AgentId, TierDraft> =>
  perAgent((id) => ({ cheap: saved?.[id]?.cheap ?? '', strong: saved?.[id]?.strong ?? '' }));
export const agentTiersFrom = (draft: Record<AgentId, TierDraft>): Record<AgentId, TierCells> =>
  perAgent((id) => ({ cheap: draft[id].cheap.trim() || null, strong: draft[id].strong.trim() || null }));
/** A first setup has every agent on (#482) but copilot (#873): off until its hooks (#874) land, since a worker of it would never leave working. */
const OFF_AT_FIRST_SETUP: readonly AgentId[] = ['copilot'];
export const agentEnabledDraft = (saved?: Partial<Record<AgentId, boolean>>): Record<AgentId, boolean> =>
  perAgent((id) => saved?.[id] ?? !OFF_AT_FIRST_SETUP.includes(id));

// The agents a stage sends (#482): its own when it runs an agent, its rows when it evaluates; a gate's leftover agent is never sent
const namedAgents = (stage: StageDraft): AgentId[] => [
  ...(isAgentDraft(stage) && stage.agent !== '' ? [stage.agent] : []),
  ...(stage.action === 'evaluate' ? [...stage.reviewers, stage.judge].map((row) => row.agent) : []),
];

// One model field (#482, #1129): its shape, with the field's own message, then another agent's model (foreignModel), named by the model
function modelProblem(agent: AgentId, typed: string, shape: () => string): SettingsProblem | undefined {
  const model = typed.trim();
  if (model !== '' && !isLaunchModel(model)) return { section: 'execution', message: shape() };
  return foreignModel(agent, model) ? { section: 'execution', message: t('settings.agents.error.claudeModel', { agent: agentName(agent), model }) } : undefined;
}

// An agent's default model, then its cheap and strong cells (#1129)
function agentModelProblem(draft: Pick<SettingsDraft, 'agentModels' | 'agentTiers'>, agent: AgentId): SettingsProblem | undefined {
  const name = agentName(agent);
  return modelProblem(agent, draft.agentModels[agent], () => t('settings.agents.error.model', { agent: name }))
    ?? TIER_CELLS.map((tier) => modelProblem(agent, draft.agentTiers[agent][tier], () => t('settings.agents.error.tierModel', { agent: name, tier }))).find((p) => p !== undefined);
}

/** The first agents problem (#482): a default model or a tier cell (#1129) out of shape or another agent's (execution), then a stage that
 * names a disabled agent (flow, on that stage). */
export function agentsProblem(draft: Pick<SettingsDraft, 'agentModels' | 'agentTiers' | 'agentEnabled' | 'stages'>): SettingsProblem | undefined {
  for (const agent of AGENT_IDS) {
    const problem = agentModelProblem(draft, agent);
    if (problem !== undefined) return problem;
  }
  const n = draft.stages.findIndex((stage) => namedAgents(stage).some((agent) => !draft.agentEnabled[agent]));
  const stage = draft.stages[n];
  const agent = stage === undefined ? undefined : namedAgents(stage).find((a) => !draft.agentEnabled[a]);
  return stage === undefined || agent === undefined ? undefined : { section: 'flow', stage: stage.id, message: t('settings.agents.error.stage', { n: n + 1, agent: agentName(agent) }) };
}

/** The folders the Copilot trust hint names (#880): GET /settings/copilot-trust's answer while Copilot is installed and on in the draft, else
 * none, since a disabled Copilot runs no worker to stop on its trust screen. */
export const trustHintFolders = (draft: Pick<SettingsDraft, 'agentEnabled'>, agents: readonly AgentAvailability[], uncovered: readonly string[]): readonly string[] =>
  (isAvailable('copilot', agents) && draft.agentEnabled.copilot ? uncovered : []);
