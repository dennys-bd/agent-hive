import { type MessageKey, t } from '@/i18n';
import { STATUS_TEXT } from '@/lib/status';
import { NEEDS_YOU_ORDER, type NeedsYouCounts, type NeedsYouState } from '@/lib/tasks-sidebar';

const TITLE: Record<NeedsYouState, MessageKey> = { waiting: 'tasks.needsYou.waiting', approval: 'tasks.needsYou.approval', review: 'tasks.needsYou.review' };

/** The "needs you" counts (#1128): one ● N per status with N > 0, most urgent first, each in its status's colour, so a review with an
 * approval reads apart from a session asking. A fragment: the caller's flex row spaces the dots; `className` is its size. */
export function NeedsYouDots({ counts, className = '' }: { counts: NeedsYouCounts; className?: string }) {
  return (
    <>
      {NEEDS_YOU_ORDER.filter((status) => counts[status] > 0).map((status) => (
        <span key={status} className={`${STATUS_TEXT[status]} tabular-nums ${className}`.trim()} title={t(TITLE[status], { n: counts[status] })}>
          {`● ${counts[status]}`}
        </span>
      ))}
    </>
  );
}
