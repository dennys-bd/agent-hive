import { type MessageKey, statusText, t } from '@/i18n';
import { STATUS_DOT, STATUS_TEXT, type TaskState } from '@/lib/status';

interface StatusWordProps { status: TaskState; emptyWord?: MessageKey; isPrOpen?: boolean; canShrink?: boolean }

/** A status as a 6px dot and its word in the status colour (redesign 08): the home's rows and the activities sidebar's sessions (redesign 03).
 * `empty` reads `emptyWord`: parada by default, dormindo on a session line, which no run holds (#614). `isPrOpen` (#1268) reads PR aberto in
 * words alone: an open PR is no status, so it has no dot. `canShrink` (#1267): on a narrow session line the word gives up its end before the
 * session's name does, its dot and first letters kept. */
export function StatusWord({ status, emptyWord = 'detail.stopped', isPrOpen = false, canShrink = false }: StatusWordProps) {
  if (isPrOpen) return <span className="shrink-0 whitespace-nowrap text-external text-xs">{t('task.prOpen')}</span>;
  const word = status === 'empty' ? t(emptyWord) : statusText(status);
  if (canShrink) {
    return (
      <span className={`block min-w-[46px] shrink-[1000] truncate text-xs ${STATUS_TEXT[status]}`}>
        <span aria-hidden="true" className={`mr-[5px] inline-block size-1.5 rounded-full align-[1px] ${STATUS_DOT[status]}`} />{word}
      </span>
    );
  }
  return (
    <span className={`flex shrink-0 items-center gap-[5px] whitespace-nowrap text-xs ${STATUS_TEXT[status]}`}>
      <span aria-hidden="true" className={`size-1.5 rounded-full ${STATUS_DOT[status]}`} />
      {word}
    </span>
  );
}
