import { type MessageKey, statusText, t } from '@/i18n';
import { STATUS_DOT, STATUS_TEXT, type TaskState } from '@/lib/status';

/** A status as a 6px dot and its word in the status colour (redesign 08): the home's rows and the activities sidebar's sessions (redesign 03).
 * `empty` reads `emptyWord`: parada by default, dormindo on a session line, which no run holds (#614). `isPrOpen` (#1268) reads PR aberto in
 * words alone: an open PR is no status, so it has no dot. */
export function StatusWord({ status, emptyWord = 'detail.stopped', isPrOpen = false }: { status: TaskState; emptyWord?: MessageKey; isPrOpen?: boolean }) {
  if (isPrOpen) return <span className="shrink-0 whitespace-nowrap text-external text-xs">{t('task.prOpen')}</span>;
  return (
    <span className={`flex shrink-0 items-center gap-[5px] whitespace-nowrap text-xs ${STATUS_TEXT[status]}`}>
      <span aria-hidden="true" className={`size-1.5 rounded-full ${STATUS_DOT[status]}`} />
      {status === 'empty' ? t(emptyWord) : statusText(status)}
    </span>
  );
}
