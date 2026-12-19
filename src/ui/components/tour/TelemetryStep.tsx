// The tour's telemetry question (#761): what goes and what never does, then two answers that weigh the same, none picked. An answer is saved on the
// click; a first tour moves on once it is saved, as it does for any step done by doing. A replay marks the saved answer and changes it in place.
import { CheckIcon } from 'lucide-react';
import { type KeyboardEvent, useId, useState } from 'react';
import { PolicyLink } from '@/components/PolicyLink';
import { REFUSAL } from '@/components/settings/FlowRow';
import { Button } from '@/components/ui/button';
import type { Telemetry } from '@/hooks/use-telemetry';
import { type MessageKey, t } from '@/i18n';

interface TelemetryStepProps { telemetry: Telemetry; isReplay: boolean }

const ANSWERS: readonly { isOn: boolean; label: MessageKey }[] = [{ isOn: false, label: 'tour.telemetry.no' }, { isOn: true, label: 'tour.telemetry.yes' }];
const SAVED = 'border-foreground bg-accent dark:border-foreground dark:bg-accent';

// The saved answer; undefined while there is none
function answerOf({ info }: Telemetry): boolean | undefined {
  if (info === undefined || info.status.state === 'pending') return undefined;
  return info.status.state === 'enabled';
}

// Arrows move the focus between the radios and pick nothing: a pick saves, so it takes the click or the space bar
function onArrow(event: KeyboardEvent<HTMLButtonElement>): void {
  if (!event.key.startsWith('Arrow')) return;
  event.preventDefault();
  const { previousElementSibling, nextElementSibling } = event.currentTarget;
  ((nextElementSibling ?? previousElementSibling) as HTMLElement | null)?.focus();
}

export function TelemetryStep({ telemetry, isReplay }: TelemetryStepProps) {
  const id = useId();
  const [isSaving, setIsSaving] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);
  const saved = isReplay ? answerOf(telemetry) : undefined;
  const answer = (isOn: boolean): void => {
    if (isSaving) return;
    setIsSaving(true);
    setHasFailed(false);
    void telemetry.choose(isOn).catch(() => setHasFailed(true)).finally(() => setIsSaving(false));
  };
  return (
    <div className="flex flex-col gap-2">
      <dl className="flex flex-col gap-0.5">
        <dt className="font-medium">{t('tour.telemetry.sent')}</dt><dd className="text-pretty text-muted-foreground">{t('telemetry.sent.list')}</dd>
        <dt className="mt-1.5 font-medium">{t('tour.telemetry.never')}</dt><dd className="text-pretty text-muted-foreground">{t('telemetry.never.list')}</dd>
      </dl>
      <PolicyLink className="self-start" />
      <span id={id} hidden>{t('tour.telemetry.title')}</span>
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: both roles take a name */}
      <div role={isReplay ? 'radiogroup' : 'group'} aria-labelledby={id} className="grid grid-cols-2 gap-2 pt-0.5">
        {ANSWERS.map(({ isOn, label }) => (
          <Button
            key={label} type="button" variant="outline" size="sm" aria-disabled={isSaving /* not disabled, which would drop the focus */} onClick={() => answer(isOn)}
            {...(isReplay ? { role: 'radio', 'aria-checked': saved === isOn, className: saved === isOn ? SAVED : undefined, onKeyDown: onArrow } : {})}
          >
            {saved === isOn && <CheckIcon aria-hidden="true" className="size-3.5" />}{t(label)}
          </Button>
        ))}
      </div>
      {hasFailed && <p role="alert" className={REFUSAL}>{t('tour.telemetry.failed')}</p>}
      <p className="text-muted-foreground text-xs">{t('tour.telemetry.later')}</p>
    </div>
  );
}
