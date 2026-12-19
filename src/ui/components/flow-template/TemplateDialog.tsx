// The flow template dialog (#368, docs/agent/design/parts/flow-template.html): the catalog at the left, the picked template's line of stages,
// its adjustments and its sources' columns at the right. Settings and the tour open the same one; the title, the close button, where the template
// goes and the buttons are theirs.
import { XIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { defaultOptions, stageNames, type TemplateOptions, type TemplateSource, templateStages } from '../../../flow-templates';
import { FlowCatalog } from '@/components/flow-template/FlowCatalog';
import { StageLine, type StageNames } from '@/components/flow-template/StageLine';
import { TemplateSources } from '@/components/flow-template/TemplateSources';
import { TemplateTuning } from '@/components/flow-template/TemplateTuning';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { t } from '@/i18n';
import { type CatalogPick, heldText, type TemplateProblems, type TemplateSourceRow } from '@/lib/template-choices';

export interface TemplateDialogProps {
  title: string; text?: string;
  pick: CatalogPick; hasBlank?: boolean; onPick(pick: CatalogPick): void;
  options: TemplateOptions; taken: readonly string[]; problems: TemplateProblems; rows: readonly TemplateSourceRow[];
  onSwitches(patch: Partial<Omit<TemplateOptions, 'sources'>>): void; onSource(rowId: string, source: TemplateSource): void;
  target?: ReactNode; // under the catalog: where the template goes
  step?: ReactNode; // in place of the catalog and the choices: where the tasks go
  lead?: string; // the footer's first words: the tour's place
  note?: string; // the footer's text while nothing holds the primary button
  error?: string; // a save the server refused
  footer: ReactNode;
  hasClose?: boolean; onDismiss(): void; // Escape and the ×: cancel in Settings, back in the tour
}

// Every stage named, the ones an option hides too, since a hint may speak of them: delivery has them all
const EVERY: TemplateOptions = { ...defaultOptions(), uiDesign: true, evaluate: true };
const namesFor = (taken: readonly string[]): StageNames => stageNames('delivery', EVERY, taken) as StageNames;

function Choices({ pick, options, taken, problems, rows, onSwitches, onSource }: TemplateDialogProps) {
  const names = namesFor(taken);
  const present = pick === 'blank' ? [] : templateStages(pick, options);
  return (
    <div className="flex min-h-0 flex-col gap-6 overflow-y-auto px-6 pt-4 pb-6">
      <StageLine pick={pick} options={options} names={names} present={present} />
      {pick !== 'blank' && (
        <>
          <TemplateTuning pick={pick} options={options} names={names} isAfterBad={problems.isAfterBad} onChange={onSwitches} />
          <TemplateSources rows={rows} options={options} names={names} present={present} silent={problems.silent} onChange={onSource} />
        </>
      )}
    </div>
  );
}

export function TemplateDialog(props: TemplateDialogProps) {
  const { title, text, pick, hasBlank, onPick, problems, rows, target, step, lead, note = '', error, footer, hasClose = false, onDismiss } = props;
  return (
    <Dialog open onOpenChange={(isOpen) => { if (!isOpen) onDismiss(); }}>
      <DialogContent
        size="wide" showCloseButton={false} onInteractOutside={(e) => e.preventDefault()} {...(text === undefined ? { 'aria-describedby': undefined } : {})}
        className="h-[704px] grid-cols-[296px_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 p-0"
      >
        <div className="col-span-full flex items-start gap-4 border-b px-6 pt-5 pb-4">
          <div className="min-w-0 flex-1">
            <DialogTitle className="leading-6">{title}</DialogTitle>
            {text !== undefined && <DialogDescription className="text-[13px]">{text}</DialogDescription>}
          </div>
          {hasClose && <Button type="button" variant="ghost" size="icon-xs" aria-label={t('template.close')} onClick={onDismiss}><XIcon /></Button>}
        </div>
        {step === undefined ? (
          <>
            <div className="flex min-h-0 flex-col gap-5 overflow-y-auto border-r p-4"><FlowCatalog pick={pick} hasBlank={hasBlank} onPick={onPick} />{target}</div>
            <Choices {...props} />
          </>
        ) : <div className="col-span-full flex min-h-0 flex-col gap-4 overflow-y-auto px-6 py-5">{step}</div>}
        <div className="col-span-full flex items-center gap-2 border-t px-6 py-3">
          {lead !== undefined && <span className="text-muted-foreground text-xs">{lead}</span>}
          {error !== undefined && <p role="alert" className="flex-1 text-destructive text-xs">{error}</p>}
          {/* always there, so a reader hears the text when it comes, not the element */}
          <p role="status" className={error === undefined ? 'flex-1 text-muted-foreground text-xs' : 'sr-only'}>{heldText(problems, rows) || note}</p>
          {footer}
        </div>
      </DialogContent>
    </Dialog>
  );
}
