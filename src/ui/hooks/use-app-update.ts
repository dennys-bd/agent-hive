import { useEffect, useState } from 'react';
import type { UpdateState } from '../../types.js';

const NONE: UpdateState = { kind: 'none' };

const isPercent = (value: unknown): value is number => typeof value === 'number' && value >= 0 && value <= 100;

/** An IPC payload as an UpdateState (#1165, #1166), or undefined: main is trusted, the channel is not, as with onSelect's payload. */
export function parseUpdateState(value: unknown): UpdateState | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { kind, version, url, downloadFailed, percent } = value as Record<string, unknown>;
  if (kind === 'none') return NONE;
  if (typeof version !== 'string' || typeof url !== 'string') return undefined;
  if (kind === 'available') return typeof downloadFailed === 'boolean' ? { kind, version, url, downloadFailed } : undefined;
  if (kind === 'ready') return { kind, version, url };
  if (kind !== 'downloading') return undefined;
  if (percent === undefined) return { kind, version, url };
  return isPercent(percent) ? { kind, version, url, percent } : undefined;
}

/** The viewer's update state (#1165): none in a plain browser, else the state at load, then each change. The preload holds one
 * listener, so a page calls this once. */
export function useUpdateState(): UpdateState {
  const [state, setState] = useState<UpdateState>(NONE);
  useEffect(() => {
    const bridge = window.hive;
    if (typeof bridge?.onUpdate !== 'function') return undefined; // a plain browser shows nothing (spec)
    let hasEvent = false; // a change after the question and before its answer is the newer state
    const off = bridge.onUpdate((value) => {
      const next = parseUpdateState(value);
      if (next === undefined) return;
      hasEvent = true;
      setState(next);
    });
    // A refused read (the page outlived its window) leaves none: the next change corrects it
    bridge.updateState().then((value) => {
      const next = parseUpdateState(value);
      if (!hasEvent && next !== undefined) setState(next);
    }, () => undefined);
    return off;
  }, []);
  return state;
}
