// The toast of a run its machine cannot start (#1342). Apart from refusal-toast.ts, which lib/machines.ts imports: this one reads the machines.
import { useContext } from 'react';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { GIT_SITE } from '@/lib/git-link';
import { useMachines } from '@/lib/machines';
import { OpenSettingsContext } from '@/lib/open-settings';
import { gitTitle, refusalToast } from '@/lib/refusal-toast';
import type { SettingsView } from '@/lib/settings-sections';
import { toast } from '@/lib/toast';
import { GIT_FOR_WINDOWS_URL } from '../../git-for-windows.js';

const MACHINE_NEEDS = 'machine_needs'; // src/machine-refusals.ts's code, declared here: its file would pull the server into the page
const TOAST_ID = 'machine-needs'; // one at a time: each new refusal says the same need

const leave = (action: () => void) => (): void => {
  toast.dismiss(TOAST_ID);
  action();
};

// With WSL the machines card installs it; without, the line on top of workspaces. Nothing until the machines answer: it would name the wrong one
function SettingsButton({ openSettings }: { openSettings(view: SettingsView): void }) {
  const { host } = useMachines();
  if (host.wsl === undefined) return null;
  const section = host.wsl ? 'execution' : 'workspaces';
  return (
    <Button type="button" size="xs" variant="ghost" onClick={leave(() => openSettings({ section }))}>
      {t('refusal.installIn', { section: t(`settings.section.${section}`) })}
    </Button>
  );
}

function Actions() {
  const openSettings = useContext(OpenSettingsContext);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <Button type="button" size="xs" variant="outline" onClick={leave(() => { window.open(GIT_FOR_WINDOWS_URL, '_blank', 'noreferrer'); })}>{GIT_SITE}</Button>
      {openSettings !== undefined && <SettingsButton openSettings={openSettings} />}
    </div>
  );
}

/** A refused run's toast. Without Git for Windows it leads to the site and to where Settings installs it, and stays until it is closed: the
 *  way to Settings waits for a read. Any other refusal is refusalToast's. */
export function runRefusalToast(err: Error & { code?: string }): void {
  const title = err.code === MACHINE_NEEDS ? gitTitle(err.message) : undefined;
  if (title === undefined) {
    refusalToast(err);
    return;
  }
  toast.error(title, { id: TOAST_ID, action: null, closeButton: true, duration: Infinity, description: <Actions /> });
}
