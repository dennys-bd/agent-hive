import { useState } from 'react';
import { ModelMenu } from '@/components/LaunchMenus';
import { AgentIcon } from '@/components/SessionLabel';
import { AgentAdvanced } from '@/components/settings/AgentAdvanced';
import { AgentStatus } from '@/components/settings/AgentStatus';
import { FIELD, FIELD_LABEL, MODEL_ROW_FIELD } from '@/components/settings/field-row';
import type { SavedWorkspace } from '@/components/settings/machine-rows';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useCopilotTrust } from '@/hooks/use-copilot-trust';
import { useLaunchOptions } from '@/hooks/use-launch-options';
import { t } from '@/i18n';
import { type AgentPlaces, agentPlaces, countedMachines } from '@/lib/machine-facts';
import { distroOf, type MachinesRead } from '@/lib/machines';
import { trustHintFolders } from '@/lib/settings-agents';
import type { SettingsDraft } from '@/lib/settings-form';
import { settingAnchor } from '@/lib/settings-search';
import { agentName } from '../../../agents';
import { AGENT_IDS, type AgentAvailability, type AgentId, type AgentLaunchOptions, LOCAL_MACHINE, TIER_CELLS, type TierCell, type UntrustedFolder } from '../../../types';

// Settings › execução's agentes (#482, the handoff): one section per agent, its mark in its own colour (design system "Agent colour"), the
// default's badge or tornar padrão, the habilitado switch (the default's is locked on), then its default model and its arguments (#924), and
// under the model its cheap and strong models (#1129). An agent no machine a workspace uses has shows why and no fields (#1341): being there is
// what was found (#516), never written to agentEnabled. Under Copilot, the workspace folders it does not trust yet (#880).

type Patch = (patch: Partial<SettingsDraft>) => void;
// agents: what boot found on this machine, which stands until the machines answer. workspaces: the saved ones, whose distros count before that
interface AgentsCardProps {
  draft: SettingsDraft; agents: readonly AgentAvailability[]; read: MachinesRead; workspaces?: readonly SavedWorkspace[]; launchWorkspace?: string;
  onChange: Patch; onOpenFlow(): void;
}
interface SectionProps { agent: AgentId; draft: SettingsDraft; onChange: Patch }

function AgentHeader({ agent, draft, places, read, onChange }: SectionProps & { places: AgentPlaces; read: MachinesRead }) {
  const isDefault = draft.defaultAgent === agent;
  const isMissing = places.state === 'missing';
  const isOn = !isMissing && draft.agentEnabled[agent];
  const id = `settings-agent-enabled-${agent}`;
  return (
    <div id={settingAnchor('settings.agents.enabled.of', agent)} className="flex items-center gap-2">
      <AgentIcon agent={agent} className="size-4 shrink-0" />
      <span className="font-semibold text-sm">{agentName(agent)}</span>
      <AgentStatus agent={agent} isDefault={isDefault} isEnabled={draft.agentEnabled[agent]} places={places} read={read} />
      <span className="ml-auto flex shrink-0 items-center gap-3">
        {isDefault
          ? <Badge variant="secondary">{t('settings.agents.default')}</Badge>
          : isOn && <Button type="button" variant="outline" size="sm" onClick={() => onChange({ defaultAgent: agent })}>{t('settings.agents.makeDefault')}</Button>}
        <Switch
          id={id} aria-label={t('settings.agents.enabled.of', { agent: agentName(agent) })} checked={isOn} disabled={isMissing || isDefault}
          title={isDefault && !isMissing ? t('settings.agents.lockedDefault') : undefined}
          onCheckedChange={(on) => onChange({ agentEnabled: { ...draft.agentEnabled, [agent]: on } })}
        />
        <Label htmlFor={id} className="font-normal text-sm">{t('settings.agents.enabled')}</Label>
      </span>
    </div>
  );
}

// #1129: the model `cheap` and `strong` map to, two cells of the model row (#1139); '' shows the session's model, since no model is written
function TierFields({ agent, draft, options, onChange }: SectionProps & { options?: AgentLaunchOptions }) {
  const [openTier, setOpenTier] = useState<TierCell | undefined>(undefined);
  const name = agentName(agent);
  const pick = (tier: TierCell, model: string): void => onChange({ agentTiers: { ...draft.agentTiers, [agent]: { ...draft.agentTiers[agent], [tier]: model } } });
  return TIER_CELLS.map((tier) => (
    <div key={tier} id={settingAnchor('settings.agents.tier.of', `${agent}-${tier}`)} className={MODEL_ROW_FIELD}>
      <span className={FIELD_LABEL}>{t('settings.agents.tier.label', { tier })}</span>
      <ModelMenu
        label={t('settings.agents.tier.of', { agent: name, tier })} agent={agent} options={options} value={draft.agentTiers[agent][tier]}
        defaultLabel={t('settings.agents.tier.session')} defaultHint={t('settings.agents.tier.session.hint')} open={openTier === tier} onOpenChange={(isOpen) => setOpenTier(isOpen ? tier : undefined)}
        onPick={(model) => pick(tier, model)}
      />
    </div>
  ));
}

// modelo · cheap · strong in one row, stacked under a 36rem card, then argumentos full width (#1129, #1139) and claude's avançado (#1261); at half opacity and inert while the agent is off, so nothing in them takes a click or the focus
function AgentFields({ agent, draft, options, onChange }: SectionProps & { options?: AgentLaunchOptions }) {
  const [isOpen, setOpen] = useState(false);
  const isOn = draft.agentEnabled[agent];
  const name = agentName(agent);
  return (
    <div className={`@container ${isOn ? '' : 'opacity-50'}`} inert={!isOn}>
      <div className="grid grid-cols-3 gap-3 @max-[36rem]:grid-cols-1">
        <div id={settingAnchor('settings.agents.model.of', agent)} className={MODEL_ROW_FIELD}>
          <span className={FIELD_LABEL}>{t('newSession.model')}</span>
          <ModelMenu
            label={t('settings.agents.model.of', { agent: name })} agent={agent} options={options} value={draft.agentModels[agent]} open={isOpen} onOpenChange={setOpen}
            onPick={(model) => onChange({ agentModels: { ...draft.agentModels, [agent]: model } })}
          />
        </div>
        <TierFields agent={agent} draft={draft} options={options} onChange={onChange} />
        <div id={settingAnchor('settings.agentArgs', agent)} className={`${FIELD} col-span-full`}>
          <Label htmlFor={`settings-agent-args-${agent}`} className={FIELD_LABEL}>{t('newSession.args')}</Label>
          <Input
            id={`settings-agent-args-${agent}`} aria-label={t('settings.agentArgs', { agent: name })} className="font-mono" placeholder={t('settings.agents.args.none')}
            value={draft.agentArgs[agent]} onChange={(e) => onChange({ agentArgs: { ...draft.agentArgs, [agent]: e.target.value } })}
          />
          <p className="text-muted-foreground text-xs">{t('settings.agentArgs.hint')}</p>
        </div>
        {agent === 'claude' && <AgentAdvanced draft={draft} onChange={onChange} />}
      </div>
    </div>
  );
}

// #880: the folders Copilot would stop in on its trust question, one line each under its header, the path in mono; none when Copilot is off or
// trusts every workspace. A WSL folder's line names its distro, where Copilot is opened (#1332), also when this computer has no Copilot. Muted
// like the status beside the name: a step to take once, not a status colour
function TrustHint({ folders }: { folders: readonly UntrustedFolder[] }) {
  if (folders.length === 0) return null;
  const name = agentName('copilot');
  return (
    <div className="flex flex-col gap-1 text-muted-foreground text-xs">
      <p>{t('settings.agents.trust.hint', { agent: name })}</p>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {folders.map(({ machine, path }) => (
          <li key={`${machine} ${path}`}>
            <span className="font-mono">{path}</span>{machine === LOCAL_MACHINE ? '' : ` · ${distroOf(machine)}`}{' · '}{t('settings.agents.trust.step', { agent: name })}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AgentsCard({ draft, agents, read, workspaces = [], launchWorkspace, onChange, onOpenFlow }: AgentsCardProps) {
  const options = useLaunchOptions(launchWorkspace); // the config's first workspace's lists, as ReviewerMenu reads them
  const trust = trustHintFolders(draft, useCopilotTrust());
  const counted = countedMachines(read, agents, workspaces.map(({ machine }) => machine));
  const hint = (
    <span className="text-muted-foreground text-xs">
      {t('settings.agents.hint')}{' '}<button type="button" className="text-review" onClick={onOpenFlow}>{t('settings.section.flow')}</button>
    </span>
  );
  return (
    <SettingsGroup title="settings.agents" control={hint} flush>
      {AGENT_IDS.map((agent) => {
        const places = agentPlaces(agent, counted);
        return (
          <fieldset key={agent} aria-label={agentName(agent)} className="m-0 flex min-w-0 flex-col gap-3 border-0 border-t px-5 py-4 first:border-t-0">
            <AgentHeader agent={agent} draft={draft} places={places} read={read} onChange={onChange} />
            {agent === 'copilot' && <TrustHint folders={trust} />}
            {places.state !== 'missing' && <AgentFields agent={agent} draft={draft} options={options?.[agent]} onChange={onChange} />}
          </fieldset>
        );
      })}
    </SettingsGroup>
  );
}
