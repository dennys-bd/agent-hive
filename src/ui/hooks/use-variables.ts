import { useCallback, useEffect, useRef, useState } from 'react';
import type { VariablesRead } from '../../types';
import { getJson } from '@/lib/api';

export interface Variables { read?: VariablesRead; hasFailed: boolean; reload(): Promise<void> }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
// Anything but the route's shape is a failed read: a proxy's `{ ok: true }` must not render as no variables
const isRead = (answer: unknown): answer is VariablesRead =>
  isRecord(answer) && Array.isArray(answer.definitions) && [answer.uses, answer.variables, answer.globals, answer.builtIns].every(isRecord);

/** The variables section's state (#1262), held by Settings so it survives another section. Read when the section shows and after every write;
 * only the latest read lands. */
export function useVariables(isShown: boolean): Variables {
  const [read, setRead] = useState<VariablesRead>();
  const [hasFailed, setFailed] = useState(false);
  const reads = useRef(0);
  const reload = useCallback(async (): Promise<void> => {
    const n = ++reads.current;
    const answer = await getJson<unknown>('/api/variables').catch((err: unknown) => { console.error('settings: the variables did not load', err); return undefined; });
    if (n !== reads.current) return;
    if (isRead(answer)) setRead(answer);
    setFailed(!isRead(answer));
  }, []);
  useEffect(() => { if (isShown) void reload(); }, [isShown, reload]);
  return { read, hasFailed, reload };
}
