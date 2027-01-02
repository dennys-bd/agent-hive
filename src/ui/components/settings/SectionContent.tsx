import type { ReactNode } from 'react';
import { AppSection, searchEntries as appEntries } from '@/components/settings/AppSection';
import { EditorSection, searchEntries as editorSectionEntries } from '@/components/settings/EditorSection';
import { ExecutionSection, searchEntries as executionEntries } from '@/components/settings/ExecutionSection';
import { FlowSection, type FlowProps, searchEntries as flowEntries } from '@/components/settings/FlowSection';
import { McpSection, searchEntries as mcpEntries } from '@/components/settings/McpSection';
import { ProposalPage } from '@/components/settings/ProposalPage';
import { RulesTab, searchEntries as rulesEntries } from '@/components/settings/RulesTab';
import type { ToursProps } from '@/components/settings/ToursGroup';
import { ShortcutsTab, searchEntries as shortcutsEntries } from '@/components/settings/ShortcutsTab';
import { ADD_VARIABLE, VariablesSection, searchEntries as variablesEntries } from '@/components/settings/VariablesSection';
import { WorkspacesSection, searchEntries as workspacesEntries } from '@/components/settings/WorkspacesSection';
import { WorktreesTab, searchEntries as maintenanceEntries } from '@/components/settings/WorktreesTab';
import { Button } from '@/components/ui/button';
import type { ProposalReview } from '@/hooks/use-proposal-review';
import type { Protocol } from '@/hooks/use-protocol';
import type { VariableForms } from '@/hooks/use-variable-forms';
import type { Variables } from '@/hooks/use-variables';
import { LOCALE, t } from '@/i18n';
import { openNewWorkspace } from '@/lib/new-workspace';
import { useProposalSummaries } from '@/lib/proposals';
import { AgentModelsContext, offeredAgents } from '@/lib/agent-settings';
import { agentModelsFrom } from '@/lib/settings-agents';
import type { SettingEntry } from '@/lib/settings-search';
import type { SettingsSection } from '@/lib/settings-sections';
import { type SourceDraft, emptyWorkspace, type SettingsDraft } from '@/lib/settings-form';
import type { AgentAvailability, LanguageId, MachineId, SettingsInfo, State } from '../../../types';

interface SectionContentProps {
  section: SettingsSection; protocol: Protocol; variables: Variables; forms: VariableForms; onSection(section: SettingsSection): void; draft: SettingsDraft; info: SettingsInfo; state?: State; error?: string; source?: SourceDraft;
  flow: FlowProps; language?: LanguageId; machine?: MachineId; onLanguage(language: LanguageId): void; onChange(patch: Partial<SettingsDraft>): void; onCapSaved(workspace: string, cap: number): void;
  onOpenWorkspaces(): void; // #803: the semaphores card's link to workspaces › commands
  onOpenRules(): void; // #804: the commands card's link to rules › Command Semaphores
  tours?: ToursProps; // #937: app's tour and tips card
  proposal?: string; review: ProposalReview; // #1410, #1411: the saved workspace whose proposal page shows, and that page's state
}

// The breadcrumb over a source's detail page (#514), or today's heading + description on any list page, with the section's action on its right.
function SectionHeading({ section, source, action, onBack }: { section: SettingsSection; source?: SourceDraft; action?: ReactNode; onBack(): void }) {
  if (!source) {
    return (
      <header className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="font-semibold text-lg leading-none">{t(`settings.section.${section}`)}</h1>
          <p className="text-muted-foreground text-xs">{t(`settings.section.${section}.description`)}</p>
        </div>
        {action}
      </header>
    );
  }
  const name = source.name.trim() || t('settings.source.unnamed');
  return (
    <div className="flex flex-col gap-1">
      <nav aria-label={t('settings.source.crumb')} className="flex items-center gap-1 text-muted-foreground text-xs">
        <button type="button" className="hover:underline" onClick={onBack}>{t(`settings.section.${section}`)}</button>
        <span aria-hidden>/</span>
        <button type="button" className="hover:underline" onClick={onBack}>{t('settings.sources')}</button>
        <span aria-hidden>/</span>
        <span>{name}</span>
      </nav>
      <h1 className="font-semibold text-lg leading-none">{name}</h1>
    </div>
  );
}

export function SectionContent({ section, error, source, proposal, review, ...props }: SectionContentProps) {
  const summaries = useProposalSummaries();
  if (proposal !== undefined) {
    if (summaries === undefined) return null; // the list would show for the moment before the first read
    const pending = summaries.find((s) => s.workspace === proposal)?.proposal;
    if (pending !== undefined) return <ProposalPage workspace={proposal} proposal={pending} review={review} state={props.state} />;
  }
  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <SectionHeading section={section} source={source} action={headingAction(section, props)} onBack={() => props.flow.onOpenSource(undefined)} />
      {error && <p role="alert" className="whitespace-pre-wrap text-destructive text-sm">{error}</p>}
      {/* #482: the draft's default models, so a change in execução redraws fluxo's model fields before the save */}
      <AgentModelsContext.Provider value={agentModelsFrom(props.draft.agentModels)}>{body(section, source, props)}</AgentModelsContext.Provider>
    </div>
  );
}

// The two ways to a workspace live on the heading row, as in the design, not under the last card.
function headingAction(section: SettingsSection, { draft, info, onChange, variables, forms }: Pick<SectionContentProps, 'draft' | 'info' | 'onChange' | 'variables' | 'forms'>): ReactNode {
  if (section === 'variables') return <Button type="button" id={ADD_VARIABLE} variant="outline" size="sm" disabled={variables.read === undefined} onClick={() => forms.show('')}>{t('variables.add')}</Button>;
  if (section !== 'workspaces') return undefined;
  return (
    <div className="flex shrink-0 gap-2">
      <Button type="button" variant="outline" size="sm" onClick={() => onChange({ workspaces: [...draft.workspaces, emptyWorkspace(draft.workspaces)] })}>{t('settings.workspaces.addFolder')}</Button>
      {info.configured && <Button type="button" variant="outline" size="sm" onClick={openNewWorkspace}>{t('workspace.newEmpty')}</Button>}
    </div>
  );
}

// One component per section (#510); #511–#516 swap these one by one. flow carries what only the flow section needs (#514).
function body(section: SettingsSection, source: SourceDraft | undefined, { draft, info, state, protocol, variables, forms, onSection, flow, language, machine, onLanguage, onChange, onCapSaved, onOpenWorkspaces, onOpenRules, tours }: Omit<SectionContentProps, 'section' | 'error' | 'source' | 'review'>): ReactNode {
  switch (section) {
    case 'workspaces': return <WorkspacesSection draft={draft} state={state} saved={info.config?.comb.workspaces ?? []} onChange={onChange} onCapSaved={onCapSaved} onOpenRules={onOpenRules} />;
    case 'flow': return <FlowSection draft={draft} source={source} flow={flow} agents={offeredAgents(info.agents, draft.agentEnabled)} launchWorkspace={info.config?.comb.workspaces[0]?.name} state={state} onChange={onChange} />;
    case 'execution': return <ExecutionSection draft={draft} agents={info.agents} launchWorkspace={info.config?.comb.workspaces[0]?.name} savedAccounts={info.config?.accounts} savedGitlabHosts={info.config?.gitlabHosts} savedWorkspaces={info.config?.comb.workspaces} onChange={onChange} onOpenFlow={() => flow.onOpenSource(undefined)} />;
    case 'mcp': return <McpSection workspaces={(info.config?.comb.workspaces ?? []).map((w) => w.name)} protocol={protocol} />;
    case 'variables': return <VariablesSection variables={variables} forms={forms} workspaces={(info.config?.comb.workspaces ?? []).map((w) => w.name)} onSection={onSection} />;
    case 'rules': return <RulesTab draft={draft} state={state} locale={LOCALE[info.language]} onChange={onChange} onOpenWorkspaces={onOpenWorkspaces} />;
    case 'app': return <AppSection draft={draft} onChange={onChange} tours={tours} />;
    case 'editor': return <EditorSection draft={draft} savedWorkspaces={info.config?.comb.workspaces} language={language} machine={machine} onLanguage={onLanguage} onChange={onChange} onOpenMachines={() => onSection('execution')} />;
    case 'shortcuts': return <ShortcutsTab shortcuts={draft.shortcuts} onChange={(shortcuts) => onChange({ shortcuts })} />;
    case 'maintenance': return <WorktreesTab state={state} />;
  }
}

/** Every entry of the Settings search (#689), in nav order: each section's module declares its own; a Record, so a new section fails tsc until it does. */
export function settingsEntries(draft: SettingsDraft, offered: readonly SettingsSection[], agents: readonly AgentAvailability[], tours?: ToursProps, variableNames: readonly string[] = []): SettingEntry[] {
  const bySection: Record<SettingsSection, () => SettingEntry[]> = {
    workspaces: () => workspacesEntries(draft), flow: () => flowEntries(draft), execution: () => executionEntries(agents), mcp: mcpEntries, variables: () => variablesEntries(variableNames), rules: rulesEntries,
    app: () => appEntries(tours), editor: editorSectionEntries, shortcuts: shortcutsEntries, maintenance: maintenanceEntries,
  };
  return offered.flatMap((section) => bySection[section]());
}
