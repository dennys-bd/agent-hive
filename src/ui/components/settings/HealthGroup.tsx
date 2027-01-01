import { FIELD, FIELD_LABEL, FIELD_ROW } from '@/components/settings/field-row';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { t } from '@/i18n';
import { cardEntries, type SettingEntry, settingAnchor } from '@/lib/settings-search';
import { LINUX_STALL_LIMIT_MAX, LINUX_STALL_LIMIT_MIN } from '../../../types';

interface HealthGroupProps { value: string; onChange(limit: string): void }

/** Settings › app, "health" (#976): from how much stalled time Linux's memory pressure is high; a save counts at the next sample. Shown on every
 * system, since the page does not know the daemon's: the hint says where the limit counts. */
export function HealthGroup({ value, onChange }: HealthGroupProps) {
  return (
    <SettingsGroup title="settings.group.health" isWide>
      <div className={FIELD_ROW}>
        <div id={settingAnchor('settings.linuxStallLimit')} className={FIELD}>
          <Label htmlFor="settings-linux-stall-limit" className={FIELD_LABEL}>{t('settings.linuxStallLimit')}</Label>
          <Input
            id="settings-linux-stall-limit" type="number" min={LINUX_STALL_LIMIT_MIN} max={LINUX_STALL_LIMIT_MAX} step={1} aria-describedby="settings-linux-stall-limit-hint"
            defaultValue={value} onChange={(e) => onChange(e.target.value)}
          />
          <p id="settings-linux-stall-limit-hint" className="text-muted-foreground text-xs">{t('settings.linuxStallLimit.hint')}</p>
        </div>
      </div>
    </SettingsGroup>
  );
}

/** The card's entries of the Settings search (#689). */
export const searchEntries = (): SettingEntry[] => cardEntries('app', 'settings.group.health', ['settings.linuxStallLimit']);
