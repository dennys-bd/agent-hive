import { useId } from 'react';
import type { FlowEnd } from '../../../types';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { SettingSwitch } from '@/components/settings/SettingSwitch';
import { SourceActionsTable } from '@/components/settings/SourceActionsTable';
import type { StageSource } from '@/components/settings/StageEditor';
import { t } from '@/i18n';

interface EndCardProps { end: FlowEnd; sources: StageSource[]; onChange(end: FlowEnd): void }

/** The end's configuration (#1393), one for every flow: what it does on each source, and whether it deletes the activity. */
export function EndCard({ end, sources, onChange }: EndCardProps) {
  const id = useId();
  return (
    <SettingsGroup title="settings.end" hint="settings.end.hint">
      {sources.length > 0 && (
        <SourceActionsTable label={t('settings.end.sources')} column={t('settings.end.when')} value={end.sources} sources={sources} onChange={(next) => onChange({ ...end, sources: next })} />
      )}
      <SettingSwitch
        id={id} label="settings.end.deleteActivity" hint="settings.end.deleteActivity.hint" checked={end.deleteActivity}
        onCheckedChange={(deleteActivity) => onChange({ ...end, deleteActivity })}
      />
    </SettingsGroup>
  );
}
