import { useId } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { t } from '@/i18n';
import type { WorkspaceDraft } from '@/lib/settings-form';
import { settingAnchor } from '@/lib/settings-search';
import { isEmptyOrNonNegativeInt } from '@/lib/settings-stages';

interface WorkspaceMaxWorkersProps { row: WorkspaceDraft; onChange(patch: Partial<WorkspaceDraft>): void }

// What the draft holds for a text the browser cannot read as a number (`2e`, a lone `-`), whose value is '': the save refuses it, where ''
// would save as no limit
const UNREADABLE = '?';

/** A workspace's own limit of workers (#1401): empty = none, 0 = nothing starts on its own, which the line under the field then says. */
export function WorkspaceMaxWorkers({ row, onChange }: WorkspaceMaxWorkersProps) {
  const id = useId();
  const { maxWorkers } = row;
  const isValid = isEmptyOrNonNegativeInt(maxWorkers);
  const isPaused = isValid && maxWorkers.trim() !== '' && Number(maxWorkers) === 0;
  return (
    <div id={settingAnchor('settings.workspaces.maxWorkers', row.id)} className="flex flex-col gap-2">
      <Label htmlFor={id}>{t('settings.workspaces.maxWorkers')}</Label>
      {/* onInput, not onChange: the value is '' both before and after a lone `-`, and React fires no onChange when it stays the same */}
      <Input
        id={id} type="number" min={0} step={1} className="w-36" placeholder={t('settings.workspaces.maxWorkers.none')}
        defaultValue={maxWorkers === UNREADABLE ? '' : maxWorkers} aria-invalid={isValid ? undefined : true} aria-describedby={`${id}-hint`}
        onInput={({ currentTarget: { validity, value } }) => onChange({ maxWorkers: validity.badInput ? UNREADABLE : value })}
        // back from another section the text is gone and an empty field sends no input event, so leaving it is what clears the draft
        onBlur={({ currentTarget: { validity, value } }) => { if (maxWorkers === UNREADABLE && value === '' && !validity.badInput) onChange({ maxWorkers: '' }); }}
      />
      <p id={`${id}-hint`} className={isPaused ? 'text-foreground text-xs' : 'text-muted-foreground text-xs'}>
        {t(isPaused ? 'settings.workspaces.maxWorkers.zero' : 'settings.workspaces.maxWorkers.hint')}
      </p>
    </div>
  );
}
