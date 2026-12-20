import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TelemetryInfo } from '../../types.js';
import { getJson, sendJson } from '../lib/api.js';

/** Telemetry's answer (#761). info: the last one the server gave, undefined until the first. choose and erase save at once and reject with the
 *  request's error, info read again first: a no that was not saved still stopped the sending, so it reads as off. isUnsaved: the last write failed,
 *  so the next start may not know the answer info shows. */
export interface Telemetry { info: TelemetryInfo | undefined; isUnsaved: boolean; refresh(): Promise<void>; choose(isOn: boolean): Promise<void>; erase(): Promise<void> }

// A status that cannot be read is shown as the history that cannot be: the route fails for nothing else
const UNREAD: TelemetryInfo = { status: { state: 'disabled', reason: 'store_unavailable' }, stored: 0 };

export function useTelemetry(): Telemetry {
  const [info, setInfo] = useState<TelemetryInfo>();
  const [isUnsaved, setIsUnsaved] = useState(false);
  const latest = useRef(0);
  // Only the last request's answer counts: a read that started before a write would show the old one
  const take = useCallback(async (answer: Promise<TelemetryInfo>): Promise<void> => {
    latest.current += 1;
    const ticket = latest.current;
    const next = await answer;
    if (ticket === latest.current) setInfo(next);
  }, []);
  const refresh = useCallback(() => take(getJson<TelemetryInfo>('/telemetry').catch(() => UNREAD)), [take]);
  const write = useCallback(async (method: 'PUT' | 'DELETE', body?: unknown) => {
    try {
      await take(sendJson<TelemetryInfo>(method, '/telemetry', body));
      setIsUnsaved(false);
    } catch (err) {
      setIsUnsaved(true); // before info: the tour would read the new status as an answer kept
      await refresh();
      throw err;
    }
  }, [refresh, take]);
  useEffect(() => void refresh(), [refresh]);
  return useMemo(() => ({ info, isUnsaved, refresh, choose: (enabled) => write('PUT', { enabled }), erase: () => write('DELETE') }), [info, isUnsaved, refresh, write]);
}
