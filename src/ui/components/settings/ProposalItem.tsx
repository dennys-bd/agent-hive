import { CheckIcon, CircleAlertIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { LOOK } from '@/components/plugins/UpdateConflict';
import { OpenSessionButton } from '@/components/settings/OpenSessionButton';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';
import { t } from '@/i18n';
import { type ItemView, itemView } from '@/lib/proposal-item';
import type { SideLine } from '@/lib/update-diff';
import { visibleText } from '@/lib/visible-text';
import type { ProposalReason, ProposalSession, ShownItem, State } from '../../../types';

interface ProposalItemProps {
  item: ShownItem; session: ProposalSession; state?: State; isTicked: boolean; isLocked: boolean;
  refusal?: string; // why the last apply refused it
  onToggle(): void;
}

/** The id of an item's checkbox, which the bar leads to. */
export const checkboxId = (item: string): string => `proposal-item-${item}`;

function Diff({ lines }: { lines: readonly SideLine[] }) {
  return (
    <div className="overflow-hidden rounded-md border bg-background font-mono text-xs leading-5">
      {lines.map((line, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a line is its place in the diff, which is all that tells two alike apart
        <div key={index} data-mark={line.mark} className={`grid grid-cols-[24px_minmax(0,1fr)] whitespace-pre-wrap pr-2.5 [overflow-wrap:anywhere] ${LOOK[line.mark].ground}`}>
          <span aria-hidden="true" className={`select-none text-center ${LOOK[line.mark].mark}`}>{line.mark}</span>
          <span>{line.mark !== ' ' && <span className="sr-only">{`${t(line.mark === '+' ? 'proposal.line.new' : 'proposal.line.today')} `}</span>}{line.text}</span>
        </div>
      ))}
    </div>
  );
}

function Reason({ reason: { text, source } }: { reason: ProposalReason }) {
  return (
    <p className="max-w-[85ch] text-pretty text-muted-foreground text-xs [overflow-wrap:anywhere]">
      {/* each on its own: a text in a right-to-left script would carry the file's name along */}
      <bdi>{visibleText(text)}</bdi>{' · '}{source === 'session' ? t('proposal.item.answered') : <bdi className="font-mono">{visibleText(source.file)}</bdi>}
    </p>
  );
}

function Alert({ tone, children }: { tone: 'text-waiting' | 'text-destructive'; children: ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 text-xs">
      <CircleAlertIcon aria-hidden="true" className={`mt-0.5 size-3 shrink-0 ${tone}`} />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </p>
  );
}

// What the user weighs before ticking it; none of it is left to weigh once it is applied
function PendingLines({ item, view, session, state, refusal }: Pick<ProposalItemProps, 'item' | 'session' | 'state' | 'refusal'> & { view: ItemView }) {
  const fix = state && <OpenSessionButton state={state} session={session} variant="link" label={t('proposal.item.fix')} />;
  return (
    <>
      <Reason reason={item.reason} />
      {view.isAlreadySet && <p className="text-muted-foreground text-xs">{t('proposal.item.same')}</p>}
      {view.hidesText && <Alert tone="text-waiting">{t('proposal.item.hidden')}</Alert>}
      {view.outOfDate !== undefined && <Alert tone="text-waiting">{view.outOfDate}</Alert>}
      {item.refusal !== undefined && <Alert tone="text-destructive">{t('proposal.item.invalid', { reason: visibleText(item.refusal) })}{fix}</Alert>}
      {refusal !== undefined && <Alert tone="text-destructive">{t('proposal.item.refused', { reason: refusal })}{fix}</Alert>}
      {view.affects.map(({ workspace, text }) => (
        <p key={workspace} className="flex items-start gap-1.5 text-xs"><WorkspaceSquare name={workspace} className="mt-1 size-2 rounded-[2px]" /><span className="min-w-0 [overflow-wrap:anywhere]">{text}</span></p>
      ))}
    </>
  );
}

/** One change of a proposal (#1411): its checkbox, its setting, today's value against the new one, and what to know before applying it. */
export function ProposalItem({ item, session, state, isTicked, isLocked, refusal, onToggle }: ProposalItemProps) {
  const id = checkboxId(item.id);
  const view = itemView(item);
  return (
    <li className="grid grid-cols-[16px_196px_minmax(0,1fr)] items-start gap-x-4 px-5 py-3.5">
      {item.applied
        ? <span />
        : <input id={id} type="checkbox" className="mt-0.5 size-4 accent-primary" checked={isTicked} disabled={isLocked || item.refusal !== undefined} aria-labelledby={`${id}-name`} aria-describedby={`${id}-body`} onChange={onToggle} />}
      <div className="flex min-w-0 flex-col gap-0.5">
        <span id={`${id}-name`} className={`font-medium [overflow-wrap:anywhere] ${view.isMono ? 'font-mono text-[13px]' : 'text-sm'}`}>{view.name}</span>
        <span className="text-muted-foreground text-xs">{view.place}</span>
      </div>
      <div id={`${id}-body`} className="flex min-w-0 flex-col gap-1.5">
        <Diff lines={view.lines} />
        {item.applied
          ? <p className="flex items-center gap-1.5 text-working text-xs"><CheckIcon aria-hidden="true" className="size-3" />{t('proposal.item.applied')}</p>
          : <PendingLines item={item} view={view} session={session} state={state} refusal={refusal} />}
      </div>
    </li>
  );
}
