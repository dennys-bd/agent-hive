import type { TemplateOptions, TemplateStage } from '../../../flow-templates';
import { type MessageKey, t } from '@/i18n';
import type { CatalogPick } from '@/lib/template-choices';

/** Each stage's name as the flow will have it, the ones an option hides included, since a hint may name them. */
export type StageNames = Record<TemplateStage, string>;

const KIND: Record<TemplateStage, MessageKey> = {
  spec: 'template.kind.agent', uiDesign: 'template.kind.agent', plan: 'template.kind.agent', dev: 'template.kind.agent',
  ci: 'template.kind.wait', evaluate: 'template.kind.judge', review: 'template.kind.wait', done: 'template.kind.end',
};

const CHIP = 'relative flex min-w-0 max-w-[132px] flex-1 flex-col rounded-md border bg-card px-0.5 pt-1.5 pb-[7px] text-center';
// Before every chip but the first: the line from the one at its left, and its head
const ARROW = "not-first:before:absolute not-first:before:top-1/2 not-first:before:-left-2.5 not-first:before:h-px not-first:before:w-1.5 not-first:before:bg-muted-foreground not-first:before:content-[''] not-first:after:absolute not-first:after:top-[calc(50%-3px)] not-first:after:-left-1.5 not-first:after:border-[3.5px] not-first:after:border-transparent not-first:after:border-r-0 not-first:after:border-l-[5px] not-first:after:border-l-muted-foreground not-first:after:content-['']";

function Chip({ name, kind }: { name: string; kind: MessageKey }) {
  return (
    <li className={`${CHIP} ${ARROW}`}>
      <span title={name} className="truncate font-medium text-xs leading-[18px]">{name}</span>
      <span className="text-muted-foreground text-xs leading-4">{t(kind)}</span>
    </li>
  );
}

// What the line cannot draw: the ways back, and the shortcuts
function hintOf(pick: CatalogPick, { uiDesign, ci, evaluate, reviews }: TemplateOptions, names: StageNames): string {
  if (pick === 'blank') return t('template.hint.blank');
  const back = (list: string): string => t('template.hint.back', { ...names, list });
  if (pick === 'exploratory') return [t('template.hint.together', { ...names }), back(t('template.back.feedback'))].join(' · ');
  const reasons: MessageKey[] = [
    ...(ci ? ['template.back.ci' as const] : []), ...(evaluate ? ['template.back.evaluate' as const] : []), ...(reviews ? ['template.back.reviews' as const] : []), 'template.back.feedback',
  ];
  return [...(uiDesign ? [t('template.hint.screens', { ...names })] : []), t('template.hint.bounded', { ...names }), back(reasons.map((key) => t(key)).join(', '))].join(' · ');
}

interface StageLineProps { pick: CatalogPick; options: TemplateOptions; names: StageNames; present: readonly TemplateStage[] }

/** The line of stages the choices make (#368): an order, not the flow's graph. */
export function StageLine({ pick, options, names, present }: StageLineProps) {
  return (
    <section className="flex flex-col gap-2.5">
      <h3 className="font-semibold text-sm">{t('template.stages')}</h3>
      <ol aria-label={t('template.stages')} className="flex gap-2.5">
        {pick === 'blank' ? <Chip name={t('settings.stages.unnamed')} kind="template.kind.empty" /> : present.map((stage) => <Chip key={stage} name={names[stage]} kind={stage === 'dev' && pick === 'exploratory' ? 'template.kind.together' : KIND[stage]} />)}
      </ol>
      <p className="text-pretty text-muted-foreground text-xs">{hintOf(pick, options, names)}</p>
    </section>
  );
}
