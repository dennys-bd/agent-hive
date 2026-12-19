import { type CSSProperties, type RefObject, useState } from 'react';
import type { TemplateId } from '../../../flow-templates';
import type { SettingsInfo } from '../../../types';
import { FlowCatalog } from '@/components/flow-template/FlowCatalog';
import { TemplateDialog } from '@/components/flow-template/TemplateDialog';
import { TourCard, TourFoot } from '@/components/tour/TourCard';
import { Button } from '@/components/ui/button';
import { type FlowPickState, useFlowPick } from '@/hooks/use-flow-pick';
import { t } from '@/i18n';
import { toast } from '@/lib/toast';

interface FlowStepProps { info: SettingsInfo; kept?: RefObject<FlowPickState | undefined>; label: string; style: CSSProperties; onSaved(): Promise<unknown>; onSkip(): void; onNext(): void }

/** The tour's flow step while it picks (#368): the catalog on the card, each pick saved at once so the board behind follows it, then the picked
 * template's dialog, saved on every way out of it. */
export function FlowStep({ info, kept, label, style, onSaved, onSkip, onNext }: FlowStepProps) {
  const it = useFlowPick(info, onSaved, kept);
  const [isTuning, setTuning] = useState(false);
  const leave = async (then: () => void): Promise<void> => { if (await it.apply() === undefined) then(); };
  // the tour ends whatever the save answers, so a refusal has no card left to show on
  const skip = async (): Promise<void> => {
    const refusal = await it.apply();
    onSkip();
    if (refusal !== undefined) toast.error(refusal);
  };
  if (isTuning) {
    const back = (): void => { if (!it.isBusy) void leave(() => setTuning(false)); };
    return (
      <TemplateDialog
        title={t('template.tour.title', { template: it.pick })} text={t('template.tour.text')} lead={label}
        pick={it.pick} onPick={(pick) => it.setPick(pick as TemplateId)} options={it.options} taken={[]} problems={it.problems} rows={it.rows} error={it.error}
        onSwitches={it.choices.setSwitches} onSource={(rowId, source) => it.choices.setSource(it.pick, rowId, source)} onDismiss={back}
        footer={(
          <>
            <Button type="button" variant="ghost" size="sm" disabled={it.isBusy} onClick={() => void skip()}>{t('tour.skip')}</Button>
            <Button type="button" variant="outline" size="sm" disabled={it.isBusy} onClick={back}>{t('template.back')}</Button>
            <Button type="button" size="sm" disabled={it.isBusy || !it.isValid} onClick={() => void leave(onNext)}>{t('tour.next')}</Button>
          </>
        )}
      />
    );
  }
  return (
    <TourCard
      label={label} style={style} title={t('tour.flow.pick.title')} texts={[t('tour.flow.pick.text')]}
      foot={<TourFoot label={label} skip={t('tour.skip')} next={t('tour.next')} disabled={it.isBusy} onSkip={onSkip} onNext={() => setTuning(true)} />}
    >
      <FlowCatalog pick={it.pick} disabled={it.isBusy} onPick={(pick) => void it.choose(pick as TemplateId)} />
      {it.error !== undefined && <p role="alert" className="text-destructive text-xs">{it.error}</p>}
    </TourCard>
  );
}
