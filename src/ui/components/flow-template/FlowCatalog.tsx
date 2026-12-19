import { cn } from 'cn';
import { CheckIcon } from 'lucide-react';
import { FLOW_TEMPLATES } from '../../../flow-templates';
import { t } from '@/i18n';
import type { CatalogPick } from '@/lib/template-choices';

interface FlowCatalogProps { pick: CatalogPick; onPick(pick: CatalogPick): void; hasBlank?: boolean; disabled?: boolean }
interface CatalogRowProps { name: string; text: string; isPicked: boolean; isSoon?: boolean; disabled: boolean; onPick(): void }

const ROW = 'grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 rounded-md px-2 py-[7px] text-left text-[13px] leading-[18px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50';

function CatalogRow({ name, text, isPicked, isSoon = false, disabled, onPick }: CatalogRowProps) {
  return (
    <button type="button" aria-current={isPicked || undefined} disabled={isSoon || disabled} onClick={onPick} className={cn(ROW, isPicked && 'bg-accent', !isSoon && !disabled && !isPicked && 'hover:bg-accent/50')}>
      <span className={isSoon ? 'text-muted-foreground' : 'font-medium'}>{name}</span>
      {isSoon && <span className="rounded-sm border px-1.5 text-muted-foreground text-xs">{t('template.soon')}</span>}
      {isPicked && <CheckIcon aria-hidden className="size-3.5" />}
      <span className={cn('col-span-full text-pretty text-xs', isPicked ? 'text-accent-foreground/80' : 'text-muted-foreground')}>{text}</span>
    </button>
  );
}

/** The flow templates the Hive ships (#368), one row each, in the tour's card and at the dialog's left. A template with no builder is listed as
 * soon; "blank", the empty flow, only where a flow is added. */
export function FlowCatalog({ pick, onPick, hasBlank = false, disabled = false }: FlowCatalogProps) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset draws its own box and legend, which the rows of a card and of a dialog have no place for
    <div role="group" aria-label={t('template.catalog')} className="flex flex-col gap-0.5">
      {FLOW_TEMPLATES.map(({ id, build }) => (
        <CatalogRow key={id} name={id} text={t(`template.${id}.text`)} isPicked={pick === id} isSoon={build === undefined} disabled={disabled} onPick={() => onPick(id)} />
      ))}
      {hasBlank && <CatalogRow name={t('template.blank')} text={t('template.blank.text')} isPicked={pick === 'blank'} disabled={disabled} onPick={() => onPick('blank')} />}
    </div>
  );
}
