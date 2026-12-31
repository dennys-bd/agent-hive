import { useEffect, useRef, useState } from 'react';
import { t } from '@/i18n';
import { getJson } from '@/lib/api';
import { onNewWorkspace, useNewWorkspace } from '@/lib/new-workspace';
import { type SettingsDraft, type WorkspaceDraft, workspaceDraft } from '@/lib/settings-form';
import { toast } from '@/lib/toast';
import type { SettingsInfo } from '../../types';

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
  useEffect(() => onNewWorkspace((event) => {
    if (event.kind !== 'saved') return;
    setMissing((n) => n + 1);
    const read = (): void => {
      getJson<SettingsInfo>('/settings').then((info) => {
        const saved = info.config?.comb.workspaces.find((w) => w.name === event.name);
        if (saved !== undefined) latest.current(joined(workspaceDraft(saved)));
        setMissing((n) => n - 1);
      }).catch((err: Error) => { toast.error(err.message, { action: { label: t('newWorkspace.retry'), onClick: read }, duration: Number.POSITIVE_INFINITY }); }); // stays: the save waits for it
    };
    read();
  }), []);
  return missing > 0 || (creation?.phase === 'creating' && creation.at === 'workspace');
}
