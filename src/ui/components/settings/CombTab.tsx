import { type ComponentProps, useEffect, useState } from 'react';
import { ConnectionsGroup } from '@/components/settings/ConnectionsGroup';
import { EndCard } from '@/components/settings/EndCard';
import { FlowRow } from '@/components/settings/FlowRow';
import { FlowTemplateDialog } from '@/components/settings/FlowTemplateDialog';
import { GitlabHostsGroup } from '@/components/settings/GitlabHostsGroup';
import { SourcesGroup } from '@/components/settings/SourcesGroup';
import { StageEditor, type StageFocus, type TransitionFocus } from '@/components/settings/StageEditor';
import { useLaunchOptions } from '@/hooks/use-launch-options';
import { t } from '@/i18n';
import type { NewSource } from '@/lib/flow-sources';
import { commandFrom } from '@/lib/settings-commands';
import type { SettingsDraft } from '@/lib/settings-form';
import { enteringFlow, scopedFlow, withFlowEdit, withoutFlow } from '@/lib/settings-flows';
import { flowOfStage, routeName } from '@/lib/settings-transitions';
import { stageNameClash, stageSources } from '@/lib/settings-stages';
import type { AgentAvailability, Command, Flow, GithubAuth, GithubAuthStatus, ProjectSummary, Task } from '../../../types';

export interface CombTabProps {
  draft: SettingsDraft; options: Record<string, string[]>; githubProjects: Record<string, ProjectSummary[]>; github?: GithubAuthStatus;
  onChange(patch: Partial<SettingsDraft>): void; onConnectGithub(): void;
  onEditSource(id: string): void; onAddSource(added: NewSource): void; onOpenRules(): void;
  agents: readonly AgentAvailability[]; // found on boot (#516): each stage's agent select
  launchWorkspace?: string; // #710: the config's first workspace, whose lists the run fields offer
  focus?: TransitionFocus; // #918: the transition a refused save selects
  isSaveRefused?: boolean; // #1187: a wait's empty check list says why
  stage?: StageFocus; // #689: the stage the Settings search opens
  newFlow?: boolean; // #565, #368: open with the + fluxo dialog shown
  flowTasks(id: string): number; // #565: a draft flow's saved tasks
  savedFlow(id: string): Flow | undefined; // #368: a draft flow as the file has it
  tasks: readonly Task[];
}

// Settings › fluxo's list page (#514): sources first (the local source, then the sources), then how the Hive reaches GitHub, the GitLab hosts (#1044) and the stages (#515 reworks those, #524 the local row).
export function CombTab({ draft, options, githubProjects, github, agents, launchWorkspace, focus, isSaveRefused, stage, newFlow, flowTasks, savedFlow, tasks, onChange, onConnectGithub, onEditSource, onAddSource, onOpenRules }: CombTabProps) {
  const launchOptions = useLaunchOptions(launchWorkspace);
  const githubSources = draft.sources.filter((b) => b.type === 'github');
  const hasGithub = githubSources.length > 0;
  const workspaceNames = draft.workspaces.map((p) => p.name.trim()).filter((n) => n !== '');
  // #755: the Comb's commands as a commands stage reads them, each with its lines per workspace; a row with no name yet is no command
  const commands: Command[] = draft.commands.filter((c) => c.name.trim() !== '').map((c) => commandFrom(c, draft.workspaces, draft.commandSemaphores));

  const actionSources = stageSources(draft.sources, options, draft.hiveSource);

  return (
    <>
      <SourcesGroup
        sources={draft.sources} scope={draft} githubProjects={githubProjects} auth={draft.auth} workspaces={workspaceNames} prefix={draft.prefix}
        onEdit={onEditSource} onAdd={onAddSource} onPrefix={(prefix) => onChange({ prefix })}
        hiveSource={draft.hiveSource} createIn={draft.createIn} onHiveSource={(hiveSource) => onChange({ hiveSource })} onCreateIn={(createIn) => onChange({ createIn })}
      />
      <ConnectionsGroup
        githubRow={hasGithub ? {
          auth: draft.auth, github, sourceNames: githubSources.map((b) => b.name.trim() || t('settings.source.unnamed')),
          onConnect: onConnectGithub, onAuthChange: (auth: GithubAuth) => onChange({ auth }), onOpenQuota: onOpenRules,
        } : undefined}
      />
      <GitlabHostsGroup hosts={draft.gitlabHosts} onChange={(gitlabHosts) => onChange({ gitlabHosts })} />
      {/* (#515, #134, #887, #565) the stages card, over the open flow: StageEditor owns it, since its header's + etapa and + transição act on its selection */}
      <FlowStages
        draft={draft} options={options} newFlow={newFlow} flowTasks={flowTasks} savedFlow={savedFlow} tasks={tasks} stage={stage} focus={focus} isSaveRefused={isSaveRefused} onChange={onChange}
        sources={actionSources}
        commands={commands} workspaces={workspaceNames} agents={agents} launchOptions={launchOptions}
      />
      <EndCard end={draft.end} sources={actionSources} onChange={(end) => onChange({ end })} />
    </>
  );
}

// #565: the open flow, by draft id: the searched stage's flow, else the first. A refused save's stage or transition (#918) opens its flow; a flow a
// revert took away reads as the first
function useOpenFlow(draft: SettingsDraft, stage?: StageFocus, focus?: TransitionFocus): [string, (id: string) => void] {
  const [open, setOpen] = useState(() => flowOfStage(draft.stages, stage?.id) ?? draft.flows[0]?.id ?? '');
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on n alone, as StageEditor's selection is
  useEffect(() => { const flow = flowOfStage(draft.stages, stage?.id); if (flow !== undefined) setOpen(flow); }, [stage?.n]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on n alone, as StageEditor's selection is
  useEffect(() => {
    const flow = flowOfStage(draft.stages, draft.transitions.find((d) => d.id === focus?.transition)?.from);
    if (flow !== undefined) setOpen(flow);
  }, [focus?.n]);
  return [draft.flows.some((f) => f.id === open) ? open : (draft.flows[0]?.id ?? ''), setOpen];
}

type EditorProps = Pick<ComponentProps<typeof StageEditor>, 'sources' | 'commands' | 'workspaces' | 'agents' | 'launchOptions' | 'isSaveRefused'>;
interface FlowStagesProps extends EditorProps, Pick<CombTabProps, 'draft' | 'options' | 'newFlow' | 'flowTasks' | 'savedFlow' | 'tasks' | 'stage' | 'focus' | 'onChange'> {}

// The etapas card over the open flow (#565): StageEditor sees only its stages and transitions, keyed on it so its selection starts on the flow's
// own stage; its changes go back into the flat lists in flow order. The + fluxo dialog's state lives here, since the keyed card remounts its row;
// a replace keeps the flow open but not its stages, so it remounts the card too
function FlowStages({ draft, options, newFlow, flowTasks, savedFlow, tasks, stage, focus, onChange, ...editor }: FlowStagesProps) {
  const [open, setOpen] = useOpenFlow(draft, stage, focus);
  const [isAdding, setAdding] = useState(newFlow === true);
  const [applied, setApplied] = useState(0);
  const apply = (patch: Partial<SettingsDraft>, flow: string): void => { onChange(patch); setOpen(flow); setApplied((n) => n + 1); setAdding(false); };
  const remove = (): void => { const next = withoutFlow(draft, open); onChange(next); setOpen(next.flows[0]?.id ?? ''); };
  const rename = (name: string): void => onChange({ flows: draft.flows.map((f) => (f.id === open ? { ...f, name } : f)) });
  const scope = scopedFlow(draft, open);
  const blocker = enteringFlow(draft, open)[0]; // #691: excluir fluxo is refused at the click while another flow's arrow enters this one
  const entered = blocker && t('settings.flows.entered', { transition: routeName(blocker, draft.stages, draft.flows, open) });
  const row = <FlowRow flows={draft.flows} open={open} entered={entered} taskCount={flowTasks(open)} onOpen={setOpen} onAdd={() => setAdding(true)} onRename={rename} onRemove={remove} />;
  return (
    <>
      <StageEditor
        key={`${open}:${applied}`} flow={open} comb={draft} flowRow={row} stages={scope.stages} transitions={scope.transitions} focus={focus} stage={stage}
        clashOf={(id) => stageNameClash(draft.stages, draft.flows, id)} defaultAgent={draft.defaultAgent} {...editor}
        onChange={(next) => onChange(withFlowEdit(draft, open, next))}
      />
      {isAdding && <FlowTemplateDialog draft={draft} open={open} columns={options} savedFlow={savedFlow} tasks={tasks} onApply={apply} onClose={() => setAdding(false)} />}
    </>
  );
}
