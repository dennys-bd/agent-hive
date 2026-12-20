import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

interface StageSwitchProps { id: string; anchor: string; label: string; hint: string; checked: boolean; disabled?: boolean; onChange(checked: boolean): void }

/** A stage's switch with its label, and its muted hint under it (#268, #692), which also describes it (#1240). */
export function StageSwitch({ id, anchor, label, hint, checked, disabled = false, onChange }: StageSwitchProps) {
  return (
    <div id={anchor} className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Switch id={id} aria-describedby={`${id}-hint`} checked={checked} disabled={disabled} onCheckedChange={onChange} />
        <Label htmlFor={id}>{label}</Label>
      </div>
      <p id={`${id}-hint`} className="text-muted-foreground text-xs">{hint}</p>
    </div>
  );
}
