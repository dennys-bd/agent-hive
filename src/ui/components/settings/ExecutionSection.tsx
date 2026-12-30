import { AccountsCard, accountsEntries } from '@/components/settings/AccountsCard';
import { AgentsCard } from '@/components/settings/AgentsCard';
import { CHILD, FIELD, FIELD_LABEL, FIELD_ROW } from '@/components/settings/field-row';
import type { SavedWorkspace } from '@/components/settings/machine-rows';
import { MachinesCard } from '@/components/settings/MachinesCard';
import { SESSION_SYNONYMS, SessionsTable } from '@/components/settings/SessionsTable';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { SettingSwitch } from '@/components/settings/SettingSwitch';
import { WorkspaceBases } from '@/components/settings/WorkspaceBases';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { type MessageKey, t } from '@/i18n';
import { useMachines } from '@/lib/machines';
import type { SettingsDraft } from '@/lib/settings-form';
import { cardEntries, type SettingEntry, settingAnchor, settingEntry } from '@/lib/settings-search';
import { agentName, isAvailable } from '../../../agents';
import { AGENT_IDS, type AccountsConfig, type AgentAvailability, type CleanExperimentScope, type DeleteActivityScope, TIER_CELLS } from '../../../types';

// savedAccounts (#964): the saved config's selection, which the accounts card's stale row reads; absent before a first save. savedGitlabHosts
// (#1048): the saved config's GitLab hosts, the card's GitLab connect choices. savedWorkspaces (#1340): who runs on each machine; a workspace
// not saved yet counts for none, as in the server's answer
interface ExecutionSectionProps { draft: SettingsDraft; agents: readonly AgentAvailability[]; launchWorkspace?: string; savedAccounts?: AccountsConfig; savedGitlabHosts?: readonly string[]; savedWorkspaces?: readonly SavedWorkspace[]; onChange(patch: Partial<SettingsDraft>): void; onOpenFlow(): void }

// Literal text, never through t(): its placeholder regex would read {id} as a placeholder.
const BRANCH_TOKENS = ['{id}', '{title}', '{slug}'] as const;

// A child switch hangs under its parent, indented behind a rule, as in the design.

interface SessionSwitchesProps { id: string; context?: string; scope: CleanExperimentScope; onChange(scope: CleanExperimentScope): void }

// The two session rows the delete activity and clean up experiment cards share (#236, #573, #1110). The transcripts need the sessions:
// greyed while the sessions are off, and turned off with them. context gives the second card's rows search anchors of their own.
function SessionSwitches({ id, context, scope, onChange }: SessionSwitchesProps) {
  const anchor = (label: MessageKey): string | undefined => (context === undefined ? undefined : settingAnchor(label, context));
  return (
    <>
      <SettingSwitch
        id={`settings-${id}-session`} label="settings.deleteActivity.session" hint="settings.deleteActivity.session.hint" anchor={anchor('settings.deleteActivity.session')}
        checked={scope.session} onCheckedChange={(session) => onChange({ session, transcripts: session && scope.transcripts })}
      />
      <div className={CHILD}>
        <SettingSwitch
          id={`settings-${id}-transcripts`} label="settings.deleteActivity.transcripts" hint={scope.session ? 'settings.deleteActivity.transcripts.hint' : 'settings.deleteActivity.transcripts.off'}
          anchor={anchor('settings.deleteActivity.transcripts')} checked={scope.transcripts} disabled={!scope.session} onCheckedChange={(transcripts) => onChange({ session: scope.session, transcripts })}
        />
      </div>
    </>
  );
}

interface DeleteActivitySwitchesProps { scope: DeleteActivityScope; onChange(scope: DeleteActivityScope): void }

// What deleting an activity forgets besides its worktree, branch and terminals, which always go (#236, #573). The last one says which tasks
// a delete-activity stage takes (#496).
function DeleteActivitySwitches({ scope, onChange }: DeleteActivitySwitchesProps) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 font-medium text-sm sr-only">{t('settings.deleteActivity')}</legend>
      <SessionSwitches id="delete-activity" scope={scope} onChange={(next) => onChange({ ...scope, ...next })} />
      <SettingSwitch
        id="settings-delete-activity-non-auto" label="settings.deleteActivity.nonAutoTasks" hint="settings.deleteActivity.nonAutoTasks.hint"
        checked={scope.nonAutoTasks} onCheckedChange={(nonAutoTasks) => onChange({ ...scope, nonAutoTasks })}
      />
    </fieldset>
  );
}

// "sessões e espera": what closing a tab does (#614, #696), the sleep notices (#672), the idle (#233) and approval (#268) windows and the
// rate-limit wait (#805), as a table by situation (#778).
function SessionsGroup({ draft, onChange }: Pick<ExecutionSectionProps, 'draft' | 'onChange'>) {
  return (
    <SettingsGroup title="settings.group.waiting" hint="settings.sessions.hint">
      <SessionsTable draft={draft} onChange={onChange} />
    </SettingsGroup>
  );
}

// Settings › execution (#510): how each worker starts (#516), waits for you and what goes when its activity is deleted.
export function ExecutionSection({ draft, agents, launchWorkspace, savedAccounts = {}, savedGitlabHosts, savedWorkspaces = [], onChange, onOpenFlow }: ExecutionSectionProps) {
  const machines = useMachines(); // once per open of the section, for every card that says what a machine has
  return (
    <>
      <MachinesCard read={machines} workspaces={savedWorkspaces} terminalFont={draft.terminalFont} />
      <AgentsCard draft={draft} agents={agents} read={machines} workspaces={savedWorkspaces} launchWorkspace={launchWorkspace} onChange={onChange} onOpenFlow={onOpenFlow} />
      <AccountsCard draft={draft} saved={savedAccounts} read={machines} gitlabHosts={savedGitlabHosts} onChange={onChange} onOpenFlow={onOpenFlow} />
      <SessionsGroup draft={draft} onChange={onChange} />
      <SettingsGroup title="settings.group.branches" hint="settings.group.branches.hint">
        <div className={FIELD_ROW}>
          <div id={settingAnchor('settings.branch')} className={FIELD}>
            <Label htmlFor="settings-branch" className={FIELD_LABEL}>{t('settings.branch')}</Label>
            <Input id="settings-branch" defaultValue={draft.branch} placeholder="hive/{id}-{title}" onChange={(e) => onChange({ branch: e.target.value })} />
            <div className="flex items-center gap-1.5 text-muted-foreground text-xs">
              <span>{t('settings.branch.insert')}</span>
              {BRANCH_TOKENS.map((token) => <Badge key={token} variant="outline" className="font-mono">{token}</Badge>)}
            </div>
          </div>
          <div id={settingAnchor('settings.baseBranch')} className={FIELD}>
            <Label htmlFor="settings-base-branch" className={FIELD_LABEL}>{t('settings.baseBranch')}</Label>
            <Input id="settings-base-branch" defaultValue={draft.baseBranch} placeholder={t('settings.baseBranch.auto')} onChange={(e) => onChange({ baseBranch: e.target.value })} />
            <p className="text-muted-foreground text-xs">{t('settings.baseBranch.hint')}</p>
          </div>
        </div>
        <WorkspaceBases draft={draft} onChange={onChange} /> {/* #854 */}
      </SettingsGroup>
      <SettingsGroup title="settings.deleteActivity" hint="settings.deleteActivity.hint">
        <DeleteActivitySwitches scope={draft.deleteActivity} onChange={(deleteActivity) => onChange({ deleteActivity })} />
      </SettingsGroup>
      <SettingsGroup title="settings.deleteTask" hint="settings.deleteTask.hint">
        <SettingSwitch
          id="settings-keep-deleted-out" label="settings.deleteTask.keepOut" hint="settings.deleteTask.keepOut.hint"
          checked={draft.keepDeletedOut} onCheckedChange={(keepDeletedOut) => onChange({ keepDeletedOut })}
        />
      </SettingsGroup>
      <SettingsGroup title="settings.cleanExperiment" hint="settings.cleanExperiment.hint">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-medium text-sm sr-only">{t('settings.cleanExperiment')}</legend>
          <SessionSwitches id="clean-experiment" context="cleanExperiment" scope={draft.cleanExperiment} onChange={(cleanExperiment) => onChange({ cleanExperiment })} />
        </fieldset>
      </SettingsGroup>
    </>
  );
}

/** Settings › execution's entries of the Settings search (#689). `agents`: what boot found, since a missing claude's card has no fields (#1261). */
export function searchEntries(agents: readonly AgentAvailability[]): SettingEntry[] {
  return [
    settingEntry('settings.agents', 'execution'),
    ...AGENT_IDS.flatMap((agent) => (['settings.agents.model.of', 'settings.agentArgs', 'settings.agents.enabled.of'] as const).map((key): SettingEntry => ({
      label: { key, vars: { agent: agentName(agent) } }, path: ['settings.section.execution', 'settings.agents'],
      view: { section: 'execution' }, anchor: settingAnchor(key, agent),
    }))),
    ...AGENT_IDS.flatMap((agent) => TIER_CELLS.map((tier): SettingEntry => ({ // #1129: AgentsCard's TierFields carries the anchor
      label: { key: 'settings.agents.tier.of', vars: { agent: agentName(agent), tier } }, path: ['settings.section.execution', 'settings.agents'],
      view: { section: 'execution' }, anchor: settingAnchor('settings.agents.tier.of', `${agent}-${tier}`),
    }))),
    ...(isAvailable('claude', agents) ? [{ // #1261: AgentAdvanced's switch
      label: 'settings.agents.planSidebar', path: ['settings.section.execution', 'settings.agents', { raw: agentName('claude') }, 'settings.agents.advanced'],
      view: { section: 'execution' }, anchor: settingAnchor('settings.agents.planSidebar'), keys: 'settings.agents.planSidebar.keys',
    } satisfies SettingEntry] : []),
    ...accountsEntries(), // #964
    settingEntry('settings.group.waiting', 'execution'),
    ...SESSION_SYNONYMS.map(([row, keys]) => settingEntry(`settings.sessions.${row}`, 'execution', 'settings.group.waiting', keys)),
    ...cardEntries('execution', 'settings.group.branches', ['settings.branch', 'settings.baseBranch', 'settings.baseBranch.perWorkspace']),
    ...cardEntries('execution', 'settings.deleteActivity', ['settings.deleteActivity.session', 'settings.deleteActivity.transcripts', 'settings.deleteActivity.nonAutoTasks']),
    ...cardEntries('execution', 'settings.deleteTask', ['settings.deleteTask.keepOut']), // #1392
    ...cardEntries('execution', 'settings.cleanExperiment', []), // #1110: its rows share the delete activity card's labels, which that card's entries already find
  ];
}
