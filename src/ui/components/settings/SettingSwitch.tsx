import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { type MessageKey, t } from '@/i18n';
import { settingAnchor } from '@/lib/settings-search';

interface SettingSwitchProps {
  id: string;
  label: MessageKey;
  hint?: MessageKey; // #672: a switch the spec gives no hint has none
  vars?: Record<string, string | number>; // the values the label's and the hint's placeholders take (#1261)
  checked: boolean;
  disabled?: boolean;
  anchor?: string; // the id the Settings search lands on (#689); the label's by default
  onCheckedChange(checked: boolean): void;
}

// One on/off setting (#198): the switch beside its label and hint, centred on both. A grid, not nested flex, keeps the label a
// sibling of the switch so it greys with it through `peer`.
export function SettingSwitch({ id, label, hint, vars, checked, disabled, anchor, onCheckedChange }: SettingSwitchProps) {
  const hintId = hint === undefined ? undefined : `${id}-hint`;
  return (
    <div id={anchor ?? settingAnchor(label)} className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
      <Switch className="row-span-2 self-center" id={id} aria-describedby={hintId} checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
      <Label htmlFor={id}>{t(label, vars)}</Label>
      {hint && <p id={hintId} className="col-start-2 text-muted-foreground text-xs">{t(hint, vars)}</p>}
    </div>
  );
}
