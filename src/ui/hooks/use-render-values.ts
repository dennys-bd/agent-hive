import { useEffect, useState } from 'react';
import { isLintInput } from '@/hooks/use-annotations';
import { getJson } from '@/lib/api';
import type { WorkspaceRenders } from '@/lib/workspace-values';

const NONE: WorkspaceRenders = { definitions: [], variables: {}, globals: {}, builtIns: {} };

/** What each workspace's render reads (#1262), for a passage's card in Settings: the read the plugins view's lint makes. A failed one renders
 * with nothing, as there. */
export function useRenderValues(): WorkspaceRenders {
  const [values, setValues] = useState<WorkspaceRenders>(NONE);
  useEffect(() => {
    let isLive = true;
    const fail = (reason: unknown): void => console.error('settings: the variables did not load; passages render with none', reason);
    getJson<unknown>('/api/lint-input').then((read) => { if (!isLive) return; if (isLintInput(read)) setValues(read); else fail(read); }, fail);
    return () => { isLive = false; };
  }, []);
  return values;
}
