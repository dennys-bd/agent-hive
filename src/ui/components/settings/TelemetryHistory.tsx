// The sending history of Settings › app › telemetry (#761): each event with its exact JSON, newest first, a page at a time.
import { ChevronRightIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { REFUSAL } from '@/components/settings/FlowRow';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { currentLanguage, formatCount, LOCALE, type MessageKey, t, tPlural } from '@/i18n';
import { getJson } from '@/lib/api';
import { settingAnchor } from '@/lib/settings-search';
import { shortDate } from '@/lib/timeline';
import type { TelemetryDelivery, TelemetryEntry, TelemetryInfo, TelemetryPage } from '../../../types';

const DELIVERY: Record<TelemetryDelivery, { label: MessageKey; hint?: MessageKey }> = {
  pending: { label: 'settings.telemetry.delivery.pending', hint: 'settings.telemetry.delivery.pending.hint' },
  sent: { label: 'settings.telemetry.delivery.sent' },
  unconfirmed: { label: 'settings.telemetry.delivery.unconfirmed', hint: 'settings.telemetry.delivery.unconfirmed.hint' },
  rejected: { label: 'settings.telemetry.delivery.rejected', hint: 'settings.telemetry.delivery.rejected.hint' },
};
const JSON_INDENT = 2;

// `19 dez, 14:32:08`
function timeOf(iso: string): string {
  const locale = LOCALE[currentLanguage()];
  return `${shortDate(iso, locale)}, ${new Date(iso).toLocaleTimeString(locale, { hourCycle: 'h23' })}`;
}

function EventRow({ entry }: { entry: TelemetryEntry }) {
  const id = useId();
  const [isOpen, setIsOpen] = useState(false);
  const event = JSON.parse(entry.payload) as { event: string };
  const { label, hint } = DELIVERY[entry.delivery];
  return (
    <li className="border-t first:border-t-0">
      <button
        type="button" aria-expanded={isOpen} aria-controls={id} onClick={() => setIsOpen(!isOpen)}
        className="grid w-full grid-cols-[14px_9.5rem_minmax(0,1fr)_auto] items-center gap-3 rounded-md px-3 py-2 text-left text-[13px] outline-none hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <ChevronRightIcon aria-hidden="true" className={`size-3.5 text-muted-foreground transition-transform motion-reduce:transition-none ${isOpen ? 'rotate-90' : ''}`} />
        <time dateTime={entry.createdAt} className="text-muted-foreground tabular-nums">{timeOf(entry.createdAt)}</time>
        <span className="truncate font-mono text-xs">{event.event}</span>
        <span className={entry.delivery === 'rejected' ? REFUSAL : 'text-muted-foreground text-xs'}>{t(label)}</span>
      </button>
      <div id={id} hidden={!isOpen} className="flex-col gap-2 pr-3 pb-3 pl-[38px] [&:not([hidden])]:flex">
        {hint && <p className="text-muted-foreground text-xs">{t(hint)}</p>}
        <pre className="whitespace-pre-wrap rounded-md border bg-background px-3 py-2.5 font-mono text-xs leading-[18px] [overflow-wrap:anywhere]">{JSON.stringify(event, undefined, JSON_INDENT)}</pre>
      </div>
    </li>
  );
}

interface History { entries?: TelemetryEntry[]; before?: number; failed?: () => void } // failed: the read to try again

// Read on open and after every answer or deletion, which change the rows; an older answer of a read never lands over a newer one's
function useHistory(info: TelemetryInfo) {
  const [history, setHistory] = useState<History>({});
  const latest = useRef(0);
  const read = useCallback(async (before?: number): Promise<void> => {
    latest.current += 1;
    const ticket = latest.current;
    setHistory(({ failed: _, ...last }) => last);
    const page = await getJson<TelemetryPage>(`/telemetry/events${before === undefined ? '' : `?before=${before}`}`).catch(() => undefined);
    if (ticket !== latest.current) return;
    setHistory((last) => (page === undefined
      ? { ...last, failed: () => void read(before) }
      : { entries: [...(before === undefined ? [] : last.entries ?? []), ...page.entries], before: page.before }));
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: info is what makes the rows stale
  useEffect(() => void read(), [read, info]);
  return { ...history, readOlder: () => void read(history.before) };
}

const uuidOf = ({ payload }: TelemetryEntry): string => (JSON.parse(payload) as { uuid: string }).uuid;

export function TelemetryHistory({ info }: { info: TelemetryInfo }) {
  const { entries, before, failed, readOlder } = useHistory(info);
  return (
    <div id={settingAnchor('settings.telemetry.history')} className="flex flex-col items-start gap-2.5 border-t pt-4">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 className="font-medium text-sm">{t('settings.telemetry.history')}</h3>
        {info.stored > 0 && <span className="text-muted-foreground text-xs">{tPlural('settings.telemetry.history.count', info.stored, { n: formatCount(info.stored) })}</span>}
      </div>
      {entries?.length === 0 && <p className="text-muted-foreground text-xs">{t('settings.telemetry.history.empty')}</p>}
      {entries !== undefined && entries.length > 0 && <ul className="w-full rounded-md border">{entries.map((entry) => <EventRow key={uuidOf(entry)} entry={entry} />)}</ul>}
      {entries === undefined && !failed && <p role="status" className="flex items-center gap-2 text-muted-foreground text-xs"><Spinner />{t('settings.telemetry.history.loading')}</p>}
      {failed && (
        <div className="flex items-center gap-3">
          <p role="alert" className={REFUSAL}>{t('settings.telemetry.history.failed')}</p>
          <Button type="button" variant="outline" size="xs" onClick={failed}>{t('settings.telemetry.history.retry')}</Button>
        </div>
      )}
      {before !== undefined && !failed && <Button type="button" variant="outline" size="sm" onClick={readOlder}>{t('settings.telemetry.history.older')}</Button>}
    </div>
  );
}
