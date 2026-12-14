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
  window.hive?.openRelease().catch((err: Error) => toast.error(err.message));
}

const GO = 'h-5 gap-1.5 rounded-sm border-border px-2 py-px text-xs font-normal text-foreground';

/** The footer's update notice (#1165): only inside the viewer and only while a newer release is available. Neutral, as the console button;
 * the × hides that version until a different one comes. Mount it once per page, since it subscribes through useUpdateState. */
export function UpdateNotice() {
  const state = useUpdateState();
  const [dismissed, setDismissed] = useState<string | null>(dismissedVersion);
  if (window.hive === undefined || state.kind !== 'available' || state.version === dismissed) return null;
  const { version } = state;
  const dismiss = (): void => { rememberDismissed(version); setDismissed(version); };
  return (
    <span className="flex items-center gap-0.5">
      <Button type="button" variant="outline" size="xs" className={GO} title={t('update.available.title', { version })} onClick={openRelease}>
        <CircleArrowUpIcon className="size-3.5" />
        {t('update.available', { version })}
      </Button>
      <Button type="button" variant="ghost" size="icon-xs" className="size-5 rounded-sm text-muted-foreground" title={t('update.dismiss')} aria-label={t('update.dismiss')} onClick={dismiss}>
        <XIcon className="size-3" />
      </Button>
    </span>
  );
}
