import { SourceDetail, sourceEntries } from '@/components/settings/SourceDetail';
import { CombTab } from '@/components/settings/CombTab';
import type { StageFocus, TransitionFocus } from '@/components/settings/StageEditor';
import { stageEntries } from '@/components/settings/StageDetail';
import { scrollToConnections } from '@/components/settings/ConnectionsGroup';
import type { JiraLoad, JiraRowOptions } from '@/hooks/use-jira-source-options';
import { needsGithubToken, type NewSource } from '@/lib/flow-sources';
import type { SourceDraft, SettingsDraft } from '@/lib/settings-form';
import { scopedRows } from '@/lib/settings-clickup';
import { cardEntries, type SettingEntry, settingEntry } from '@/lib/settings-search';
import type { AgentAvailability, FilterOptions, Flow, GithubAuthStatus, ProjectSummary, State, Task } from '../../../types';

export interface FlowProps {
  focus?: TransitionFocus;
  isSaveRefused?: boolean; // #1187: the last save was refused and nothing was edited since
  newFlow?: boolean; // #565: the view's newFlow
  flowTasks(id: string): number; // #565: a draft flow's saved tasks
  savedFlow(id: string): Flow | undefined; // #368: a draft flow as the file has it
  tasks: readonly Task[];
  stage?: StageFocus; // #689: the stage the Settings search opens
  options: Record<string, string[]>; githubProjects: Record<string, ProjectSummary[]>; github?: GithubAuthStatus; filterOptions: Record<string, FilterOptions>;
  onConnectGithub(): void; onLoadProjects(source: SourceDraft): void; onLoadColumns(source: SourceDraft): void;
  jiraOptions: Record<string, JiraRowOptions>; onLoadJira(source: SourceDraft, load: JiraLoad): void; // #822
  onLoadClickup(source: SourceDraft): void; // #1249: a new team or scope's reads
  onOpenSource(id?: string): void; onAddSource(added: NewSource): void; onOpenRules(): void;
}
interface FlowSectionProps { draft: SettingsDraft; source?: SourceDraft; flow: FlowProps; agents: readonly AgentAvailability[]; launchWorkspace?: string; state?: State; onChange(patch: Partial<SettingsDraft>): void }

// Settings › fluxo (#514): the list, or one source's detail when the view names a row. Every edit is a draft edit; the page saves.
export function FlowSection({ draft, source, flow, agents, launchWorkspace, state, onChange }: FlowSectionProps) {
  if (!source) {
    return (
      <CombTab
        draft={draft} options={flow.options} githubProjects={flow.githubProjects} github={flow.github} agents={agents} launchWorkspace={launchWorkspace} focus={flow.focus} isSaveRefused={flow.isSaveRefused} stage={flow.stage} newFlow={flow.newFlow} flowTasks={flow.flowTasks} savedFlow={flow.savedFlow} tasks={flow.tasks} onChange={onChange}
        onConnectGithub={flow.onConnectGithub} onEditSource={flow.onOpenSource} onAddSource={flow.onAddSource} onOpenRules={flow.onOpenRules}
      />
    );
  }
  const workspaces = draft.workspaces.map((p) => p.name.trim()).filter((n) => n !== '');
  return (
    <SourceDetail
      key={source.id} source={source} flows={draft.flows} stages={draft.stages} workspaces={workspaces} githubProjects={flow.githubProjects[source.id] ?? []} needsToken={needsGithubToken(draft.auth, flow.github)}
      auth={draft.auth} filterOptions={flow.filterOptions[source.id]} state={state}
      onChange={(patch) => onChange({ sources: draft.sources.map((b) => (b.id === source.id ? { ...b, ...patch } : b)) })}
      onRemove={() => { onChange({ sources: draft.sources.filter((b) => b.id !== source.id) }); flow.onOpenSource(undefined); }}
      jira={flow.jiraOptions[source.id]} columns={flow.options[source.id]} onLoadJira={(jira, load) => flow.onLoadJira({ ...source, jira }, load)}
      clickupRows={scopedRows(draft.sources)} onLoadClickup={(clickup) => flow.onLoadClickup({ ...source, clickup })}
      onLoadProjects={() => flow.onLoadProjects(source)}
      onLoadColumns={(number) => flow.onLoadColumns(number === undefined ? source : { ...source, number })}
      onOpenList={() => {
        flow.onOpenSource(undefined);
        // the list renders on this click's commit, before the next frame: then the group exists to scroll to
        scrollToConnections();
      }}
    />
  );
}

/** Settings › fluxo's entries of the Settings search (#689): the sources card, the connections and stages cards, then each source's and stage's own. */
export function searchEntries(draft: SettingsDraft): SettingEntry[] {
  return [
    ...cardEntries('flow', 'settings.sources', ['settings.sources.createIn', 'settings.sources.local', 'settings.prefix']),
    settingEntry('settings.connections', 'flow'),
    settingEntry('settings.gitlabHosts', 'flow'), // #1044
    settingEntry('settings.stages', 'flow'),
    ...cardEntries('flow', 'settings.end', ['settings.end.deleteActivity']), // #1393
    ...draft.sources.flatMap(sourceEntries),
    ...draft.stages.flatMap(stageEntries),
  ];
}
