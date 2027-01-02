import { useEffect, useRef, useState } from 'react';
import { onNewWorkspace, useNewWorkspace } from '@/lib/new-workspace';
import { type SettingsDraft, type WorkspaceDraft, workspaceDraft } from '@/lib/settings-form';
import { readSettings } from '@/lib/settings-read';

const joined = (row: WorkspaceDraft) => (draft: SettingsDraft): SettingsDraft =>
  (draft.workspaces.some((w) => w.savedName === row.savedName) ? draft : { ...draft, workspaces: [...draft.workspaces, row] });

/** A workspace created while Settings is open (#1400) joins the baseline and the draft, as a memory limit saved from its dialog does: no
 *  change, and the next save sends it. The page's `info` is not read again, since a new one drops the draft. True while the config may hold
 *  a workspace the draft does not: a save then would drop it, so a read that failed keeps it true. */
export function useCreatedWorkspaces(change: (to: (draft: SettingsDraft) => SettingsDraft) => void): boolean {
  const creation = useNewWorkspace();
  const [missing, setMissing] = useState(0);
  const latest = useRef(change);
  latest.current = change;
  useEffect(() => {
    const reads = new Set<() => void>(); // given up with the page
    const stop = onNewWorkspace((event) => {
      if (event.kind !== 'saved') return;
      const { name } = event;
      setMissing((n) => n + 1);
      reads.add(readSettings((info) => {
        const saved = info.config?.comb.workspaces.find((w) => w.name === name);
        if (saved !== undefined) latest.current(joined(workspaceDraft(saved)));
        setMissing((n) => n - 1);
      }));
    });
    return () => {
      stop();
      for (const giveUp of reads) giveUp();
    };
  }, []);
  return missing > 0 || (creation?.phase === 'creating' && creation.at === 'workspace');
}
