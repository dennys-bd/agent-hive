import { ChevronRightIcon } from 'lucide-react';
import { SettingSwitch } from '@/components/settings/SettingSwitch';
import { t } from '@/i18n';
import type { SettingsDraft } from '@/lib/settings-form';
import { agentName } from '../../../agents';

interface AgentAdvancedProps { draft: Pick<SettingsDraft, 'claudePlanSidebar'>; onChange(patch: Partial<SettingsDraft>): void }

// The claude section's last row (#1261, the handoff): a native <details>, closed at first and its open state never saved. While closed, the words
// beside its name say which value is not the default, so a changed one is never hidden. Claude's alone: no other agent has a plan sidebar.
export function AgentAdvanced({ draft, onChange }: AgentAdvancedProps) {
  return (
    <details className="group/advanced col-span-full text-sm">
      <summary className="group/summary -mx-[5px] flex w-fit cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md border border-transparent px-1 py-[3px] outline-none hover:bg-accent focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/advanced:rotate-90 group-hover/summary:text-foreground motion-reduce:transition-none" />
        <span className="font-medium">{t('settings.agents.advanced')}</span>
        {draft.claudePlanSidebar && <span className="text-muted-foreground text-xs group-open/advanced:hidden group-hover/summary:text-foreground">{t('settings.agents.planSidebar.changed')}</span>}
      </summary>
      {/* 22px: the chevron (14px) and its gap (8px), so the switch sits under the name */}
      <div className="pt-2 pb-0.5 pl-[22px] [&_label]:font-normal [&_label]:leading-5 [&_p]:text-pretty">
        <SettingSwitch
          id="settings-claude-plan-sidebar" label="settings.agents.planSidebar" hint="settings.agents.planSidebar.hint" vars={{ agent: agentName('claude') }}
          checked={draft.claudePlanSidebar} onCheckedChange={(claudePlanSidebar) => onChange({ claudePlanSidebar })}
        />
      </div>
    </details>
  );
}
