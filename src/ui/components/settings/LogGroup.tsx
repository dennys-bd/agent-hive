import { useId } from 'react';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { type MessageKey, t } from '@/i18n';
import { type SettingEntry, settingAnchor, settingEntry } from '@/lib/settings-search';
import { LOG_LEVELS, type LogLevel } from '../../../types';

interface LogGroupProps { value: LogLevel; onChange(level: LogLevel): void }

const WRITES: Record<LogLevel, MessageKey> = { warn: 'settings.logLevel.warn', info: 'settings.logLevel.info', debug: 'settings.logLevel.debug' };

// The level is shown as hive.log and hive.config.json write it, in every language
function LevelRow({ level }: { level: LogLevel }) {
  const id = useId();
  return (
    <div className="flex items-start gap-2 text-[13px] leading-[18px]">
      <RadioGroupItem id={id} value={level} aria-describedby={`${id}-text`} className="mt-0.5" />
      <div className="flex flex-col">
        <label htmlFor={id} className="font-mono">{level}</label>
        <span id={`${id}-text`} className="text-muted-foreground text-xs">{t(WRITES[level])}</span>
      </div>
    </div>
  );
}

/** Settings › app, "log": what hive.log records, applied by the save with no restart. Radio rows, not a select: what each level writes has to be
 * read before choosing it. */
export function LogGroup({ value, onChange }: LogGroupProps) {
  const id = useId();
  return (
    <SettingsGroup title="settings.group.log" isWide>
      <div id={settingAnchor('settings.logLevel')} className="flex flex-col gap-3">
        <span id={id} className="font-medium text-sm leading-none">{t('settings.logLevel')}</span>
        <RadioGroup aria-labelledby={id} value={value} onValueChange={(level) => onChange(level as LogLevel)}>
          {LOG_LEVELS.map((level) => <LevelRow key={level} level={level} />)}
        </RadioGroup>
      </div>
    </SettingsGroup>
  );
}

/** The card's entries of the Settings search (#689); debug's line is the synonym, since "debug" is what someone looks for. */
export const searchEntries = (): SettingEntry[] => [
  settingEntry('settings.group.log', 'app'),
  settingEntry('settings.logLevel', 'app', 'settings.group.log', 'settings.logLevel.debug'),
];
