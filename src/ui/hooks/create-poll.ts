// One poll of a route shared by every reader, running only while somebody reads (#983, #984). A read that fails, or an answer of another shape,
// leaves no value: an old figure would speak for a machine nobody is measuring any more.
import { useSyncExternalStore } from 'react';
import { getJson } from '@/lib/api';

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** isValid: checks what the readers dereference, since a test's catch-all {"ok":true} must read as no value. Answers the hook. */
export function createPoll<T>(path: string, everyMs: number, isValid: (value: unknown) => value is T): () => T | undefined {
  let value: T | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let isReading = false;
  let generation = 0; // one per polling run: an answer from a run that ended is dropped
  const listeners = new Set<() => void>();

  async function read(): Promise<void> {
    if (isReading) return; // a slow daemon never stacks requests
    isReading = true;
    const own = generation;
    // No log on a failure: it would repeat at every interval while the daemon is down
    const answer = await getJson<unknown>(path).catch(() => undefined);
    if (own !== generation) return;
    isReading = false;
    value = isValid(answer) ? answer : undefined;
    for (const listener of listeners) listener();
  }

  function stop(): void {
    clearInterval(timer);
    generation += 1;
    isReading = false;
    value = undefined;
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    if (listeners.size === 1) {
      void read();
      timer = setInterval(() => void read(), everyMs);
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) stop();
    };
  }

  const snapshot = (): T | undefined => value;
  return function usePoll() { return useSyncExternalStore(subscribe, snapshot); };
}
