import { useCallback, useEffect, useState } from 'react';
import { getJson } from '@/lib/api';

export interface LateRead<T> { data?: T; error?: Error; isReading: boolean; again(): void }
interface Held<T> { path?: string; data?: T; error?: Error }

/** One GET per `path`, after a pause in its changes; undefined reads nothing. An answer to an older path is never shown, and neither is the
 *  last one while a new one is read (#1400). */
export function useLateRead<T>(path: string | undefined, delayMs = 0): LateRead<T> {
  const [held, setHeld] = useState<Held<T>>({});
  const [turn, setTurn] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: turn asks the same path again
  useEffect(() => {
    setHeld({});
    if (path === undefined) return undefined;
    let isStale = false;
    const keep = (next: Held<T>): void => { if (!isStale) setHeld({ path, ...next }); };
    const timer = setTimeout(() => { getJson<T>(path).then((data) => keep({ data }), (error: Error) => keep({ error })); }, delayMs);
    return () => { isStale = true; clearTimeout(timer); };
  }, [path, delayMs, turn]);
  const again = useCallback(() => setTurn((n) => n + 1), []);
  const isCurrent = held.path !== undefined && held.path === path;
  return { ...(isCurrent ? { data: held.data, error: held.error } : {}), isReading: path !== undefined && !isCurrent, again };
}
