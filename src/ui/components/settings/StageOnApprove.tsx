import type { BlockProps } from '@/components/settings/StageBlocks';
import { StageSwitch } from '@/components/settings/StageSwitch';
import { t } from '@/i18n';
import { settingAnchor } from '@/lib/settings-search';

/** What approving the stage does (#1240): its two switches, shown only while the stage asks for an approval. Both keep their value while it does
 * not, so turning the approval back on before a save brings them back; the save writes neither (settings-stages.ts). */
export function StageOnApprove({ id, stage, onUpdate, className }: BlockProps & { className: string }) {
  const isWait = stage.action === 'wait';
  const headingId = `${id}-onApprove`;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group of switches, as the wait's conditions; a fieldset's legend cannot be laid out as drawn
    <div role="group" aria-labelledby={headingId} className={`flex flex-col gap-3 ${className}`}>
      <span id={headingId} className="text-muted-foreground text-xs">{t(isWait ? 'settings.stages.onApprove.wait' : 'settings.stages.onApprove')}</span>
      <StageSwitch
        id={`${id}-createsTasks`} anchor={settingAnchor('settings.stages.onApprove.createTasks', stage.id)} label={t('settings.stages.onApprove.createTasks')}
        hint={t('settings.stages.onApprove.createTasks.hint')} checked={stage.createsTasks} onChange={(createsTasks) => onUpdate({ createsTasks })}
      />
      <StageSwitch
        id={`${id}-merges`} anchor={settingAnchor('settings.stages.onApprove.merge', stage.id)} label={t('settings.stages.onApprove.merge')}
        hint={t('settings.stages.onApprove.merge.hint')} checked={stage.merges} onChange={(merges) => onUpdate({ merges })}
      />
      {/* always there, so turning the second one on is announced */}
      <p role="status" className="text-muted-foreground text-xs empty:hidden">
        {stage.createsTasks && stage.merges ? t(isWait ? 'settings.stages.onApprove.both.wait' : 'settings.stages.onApprove.both') : ''}
      </p>
    </div>
  );
}
