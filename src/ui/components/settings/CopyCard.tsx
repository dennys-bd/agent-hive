import { useEffect, useState } from 'react';
import type { SettingsInfo } from '../../../types';
import { act } from '@/components/actions';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { Switch } from '@/components/ui/switch';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';
import { t } from '@/i18n';
import { getJson } from '@/lib/api';
import { toast } from '@/lib/toast';

interface CopySwitch { name: string; on: boolean }
const ROW = 'grid grid-cols-[160px_minmax(0,1fr)_40px] items-center gap-4 border-b px-5 py-2.5 text-sm last:border-b-0';

/** Whether each workspace's briefs and handoffs are copied to comments on their items (#1262). It reads the saved config itself: the page's
 * info is not read again while Settings is open, since that would put its draft back to the saved one. */
export function CopyCard() {
  const [workspaces, setWorkspaces] = useState<readonly CopySwitch[]>([]);
  useEffect(() => {
    let isLive = true;
    getJson<SettingsInfo>('/settings').then(
      (info) => { if (isLive) setWorkspaces((info.config?.comb.workspaces ?? []).map(({ name, copyDocuments }) => ({ name, on: copyDocuments }))); },
      (err: Error) => { toast.error(err.message); },
    );
    return () => { isLive = false; };
  }, []);
  const put = (name: string, on: boolean): void => setWorkspaces((prev) => prev.map((w) => (w.name === name ? { ...w, on } : w)));
  const onSwitch = async (name: string, on: boolean): Promise<void> => {
    put(name, on);
    if ((await act<{ on: boolean }>(`/workspaces/${encodeURIComponent(name)}/copy-documents`, { on }, 'PUT')) === undefined) put(name, !on);
  };
  return (
    <SettingsGroup title="settings.copy.title" flush>
      {/* the warning about who can read is as long as a paragraph, so it is not the header's one-line hint */}
      <p className="border-b px-5 py-3 text-muted-foreground text-xs">{t('settings.copy.hint')}</p>
      <ul className="flex flex-col">
        {workspaces.map(({ name, on }) => (
          <li key={name} className={ROW}>
            <span className="flex min-w-0 items-center gap-2"><WorkspaceSquare name={name} /><span className="truncate">{name}</span></span>
            <span className="text-muted-foreground text-xs">{on && t('settings.copy.on')}</span>
            <Switch className="justify-self-end" checked={on} aria-label={`${t('settings.copy.title')} ${name}`} onCheckedChange={(next) => void onSwitch(name, next)} />
          </li>
        ))}
      </ul>
    </SettingsGroup>
  );
}
