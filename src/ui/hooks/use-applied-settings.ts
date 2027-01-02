import { useCallback, useEffect, useRef, useState } from 'react';
import { onProposalEvent } from '@/lib/proposals';
import { type SettingsForm, withApplied } from '@/lib/settings-applied';
import { readSettings } from '@/lib/settings-read';
import { VARIABLES_CHANGED } from '@/lib/workspace-values';

export interface AppliedSettings {
  isWaiting: boolean; // the form's save waits: the draft may hold what an apply replaced
  isApplying: boolean; // an apply of any page is on its way, whatever shows
  begin(): boolean; // false: one is already on its way
  settle(isUnchanged: boolean): void; // its answer. isUnchanged: nothing was written, so nothing is read
}

// An apply outlives the page that sent it: one opened meanwhile drew its form from before the apply, so it waits for the same answer
let isRunning = false;
const pages = new Set<(isUnchanged: boolean) => void>();

/** Keeps the open form over what proposals write (#1411): after an apply of its own, and on every event of the state stream, since another window
 *  may have applied. App's `info` is not read again, since a new one drops the draft. */
export function useAppliedSettings(form: SettingsForm, change: (next: SettingsForm) => void, reloadVariables: () => Promise<void>): AppliedSettings {
  const [isApplying, setApplying] = useState(isRunning);
  const [isReading, setReading] = useState(false);
  const wasRunning = useRef(isApplying); // as the first render saw it
  const giveUp = useRef<(() => void) | undefined>(undefined);
  const latest = useRef({ form, change });
  latest.current = { form, change };
  const read = useCallback((): void => {
    giveUp.current?.(); // only the latest read lands
    setReading(true);
    giveUp.current = readSettings((info) => {
      const { form: { saved, draft }, change: land } = latest.current;
      land(withApplied(saved, draft, info));
      setReading(false);
      window.dispatchEvent(new Event(VARIABLES_CHANGED));
      void reloadVariables();
    });
  }, [reloadVariables]);
  useEffect(() => {
    const settled = (isUnchanged: boolean): void => {
      setApplying(false);
      if (!isUnchanged) read(); // in the same render, so the save is never free in between
    };
    pages.add(settled);
    if (wasRunning.current && !isRunning) settled(false); // the answer came between that render and this
    wasRunning.current = false;
    const unhear = onProposalEvent(read);
    return () => {
      pages.delete(settled);
      unhear();
      giveUp.current?.();
    };
  }, [read]);
  const begin = (): boolean => {
    if (isRunning) return false; // the state alone would let two calls of one render through
    isRunning = true;
    setApplying(true);
    return true;
  };
  const settle = (isUnchanged: boolean): void => {
    isRunning = false;
    for (const settled of pages) settled(isUnchanged); // none with Settings closed: App reads the settings itself
  };
  return { isWaiting: isApplying || isReading, isApplying, begin, settle };
}
