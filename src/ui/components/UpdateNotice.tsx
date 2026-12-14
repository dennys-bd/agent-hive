import { CircleArrowUpIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useUpdateState } from '@/hooks/use-app-update';
import { t } from '@/i18n';
import { toast } from '@/lib/toast';

export const DISMISSED_KEY = 'hive.update.dismissed';

// A viewer's habit, like hive.diffLayout: a storage that refuses (a private profile, a full quota) only costs the dismissal its memory
function dismissedVersion(): string | null {
  try {
    return localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

function rememberDismissed(version: string): void {
  try {
    localStorage.setItem(DISMISSED_KEY, version);
  } catch {
    // the notice still goes for this session, through the component's state
  }
}

// The page asks main to open the release: no URL leaves the page, main checks the one it holds (#1165)
function openRelease(): void {
  window.hive?.openRelease?.().catch(() => toast.error(t('update.openFailed'))); // main's reason is no copy for the screen
}

const GO = 'h-5 gap-1.5 rounded-sm border-border px-2 py-px text-xs font-normal text-foreground';

export interface UpdateNoticeState { version?: string; dismiss(): void }

/** What the footer shows (#1165): the available version, unless the viewer is absent or the user dismissed that one. The footer holds it,
 * since the notice's width is one of the things its fit hangs on; called once per page, as it subscribes through useUpdateState. */
export function useUpdateNotice(): UpdateNoticeState {
  const state = useUpdateState();
  const [dismissed, setDismissed] = useState<string | null>(dismissedVersion);
  const shown = window.hive !== undefined && state.kind === 'available' && state.version !== dismissed;
  const version = shown && state.kind === 'available' ? state.version : undefined;
  const dismiss = (): void => {
    if (version === undefined) return;
    rememberDismissed(version);
    setDismissed(version);
  };
  return { version, dismiss };
}

/** The footer's update notice (#1165): neutral, as the console button; the × hides that version until a different one comes. */
export function UpdateNotice({ version, onDismiss }: { version: string; onDismiss(): void }) {
  return (
    <span className="flex items-center gap-0.5">
      <Button type="button" variant="outline" size="xs" className={GO} title={t('update.available.title', { version })} onClick={openRelease}>
        <CircleArrowUpIcon className="size-3.5" />
        {t('update.available', { version })}
      </Button>
      <Button type="button" variant="ghost" size="icon-xs" className="size-5 rounded-sm text-muted-foreground" title={t('update.dismiss')} aria-label={t('update.dismiss')} onClick={onDismiss}>
        <XIcon className="size-3" />
      </Button>
    </span>
  );
}
