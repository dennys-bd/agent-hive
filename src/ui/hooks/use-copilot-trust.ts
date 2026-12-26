import { useEffect, useState } from 'react';
import { getJson } from '@/lib/api';
import type { UntrustedFolder } from '../../types';

const NONE: readonly UntrustedFolder[] = [];
const isUntrusted = (entry: unknown): entry is UntrustedFolder => typeof entry === 'object' && entry !== null
  && typeof (entry as { machine?: unknown }).machine === 'string' && typeof (entry as { path?: unknown }).path === 'string';
// Anything but { uncovered: { machine, path }[] } reads as none: the hint only ever names what the server named
const uncoveredOf = (read: unknown): readonly UntrustedFolder[] => {
  const uncovered = typeof read === 'object' && read !== null ? (read as { uncovered?: unknown }).uncovered : undefined;
  return Array.isArray(uncovered) ? uncovered.filter(isUntrusted) : NONE;
};

/** GET /settings/copilot-trust once per mount (#880): the saved workspace folders the Copilot of their machine does not trust yet. None while it
 * loads or when the read fails, as unknown and covered both show nothing; no watch, so the next open of Settings reads it again. */
export function useCopilotTrust(): readonly UntrustedFolder[] {
  const [uncovered, setUncovered] = useState<readonly UntrustedFolder[]>(NONE);
  useEffect(() => {
    let live = true;
    getJson<unknown>('/settings/copilot-trust').then(
      (read) => { if (live) setUncovered(uncoveredOf(read)); },
      () => { if (live) setUncovered(NONE); },
    );
    return () => { live = false; };
  }, []);
  return uncovered;
}
