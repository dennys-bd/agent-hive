import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DevToolsInfo } from '../../types.js';
import { getJson } from '../lib/api.js';

/** The macOS Developer Tools permission (#937). info: the last answer, undefined until the first one, unknown when the request failed, except
 *  where the permission was already said not to apply: no failed check makes it apply on Linux, on Windows or in a benchmark run. known: the same, but an unknown answer keeps the one before it, so a card on screen never leaves or loses the app's name over one failed check. */
export interface DevTools { info: DevToolsInfo | undefined; known: DevToolsInfo | undefined; refresh(): Promise<void> }

const isUnknown = (info: DevToolsInfo): boolean => info.supported && info.status === 'unknown';

/** Read at load and when the window takes the focus back, as from System Settings. The polling is the card's, while one is on screen. */
export function useDevTools(): DevTools {
  const [info, setInfo] = useState<DevToolsInfo>();
  const [known, setKnown] = useState<DevToolsInfo>();
  const refresh = useCallback(async () => {
    const next = await getJson<DevToolsInfo>('/dev-tools').catch((): DevToolsInfo => ({ supported: true, status: 'unknown' }));
    setInfo((last) => (last?.supported === false && isUnknown(next) ? last : next));
    setKnown((last) => (last !== undefined && isUnknown(next) ? last : next));
  }, []);
  useEffect(() => {
    const read = (): void => void refresh();
    read();
    window.addEventListener('focus', read);
    return () => window.removeEventListener('focus', read);
  }, [refresh]);
  return useMemo(() => ({ info, known, refresh }), [info, known, refresh]);
}
