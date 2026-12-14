import { CircleAlertIcon, CircleArrowUpIcon, LoaderCircleIcon, RefreshCwIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import type { UpdateState } from '../../types.js';
import { Button } from '@/components/ui/button';
import { useUpdateState } from '@/hooks/use-app-update';
import { t } from '@/i18n';
import { toast } from '@/lib/toast';

export const DISMISSED_KEY = 'hive.update.dismissed';

export type ShownUpdate = Exclude<UpdateState, { kind: 'none' }>;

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

// Main asks Quit's confirm, stops the Hive and installs (#1166); a cancelled confirm resolves, a failed stop rejects with no copy for the screen
function installUpdate(): void {
  window.hive?.installUpdate?.().catch(() => toast.error(t('update.installFailed')));
}

const GO = 'h-5 gap-1.5 rounded-sm border-border px-2 py-px text-xs font-normal text-foreground';

export interface UpdateNoticeState { shown?: ShownUpdate; dismiss(): void }

/** What the footer shows (#1165, #1166): the state, unless the viewer is absent or the user dismissed that available version. Downloading
 * and ready have no ×, so they always show. Called once per page, as it subscribes through useUpdateState. */
export function useUpdateNotice(): UpdateNoticeState {
  const state = useUpdateState();
  const [dismissed, setDismissed] = useState<string | null>(dismissedVersion);
  const isDismissed = state.kind === 'available' && state.version === dismissed;
  const shown = window.hive !== undefined && state.kind !== 'none' && !isDismissed ? state : undefined;
  const dismiss = (): void => {
    if (shown?.kind !== 'available') return;
    rememberDismissed(shown.version);
    setDismissed(shown.version);
  };
  return { shown, dismiss };
}

/** What the footer's fit hangs on: the look and the version. Not the percent, which would restart the fit at every progress event. */
export function noticeKey(shown: ShownUpdate | undefined): string {
  if (shown === undefined) return '';
  return `${shown.kind}:${shown.version}:${shown.kind === 'available' && shown.downloadFailed ? 'failed' : ''}`;
}

function Dismiss({ onDismiss }: { onDismiss(): void }) {
  return (
    <Button type="button" variant="ghost" size="icon-xs" className="size-5 rounded-sm text-muted-foreground" title={t('update.dismiss')} aria-label={t('update.dismiss')} onClick={onDismiss}>
      <XIcon className="size-3" />
    </Button>
  );
}

// available, and a failed download falling back to it (#1166): only the failure's words take destructive, the status they name
function Available({ version, isFailed, onDismiss }: { version: string; isFailed: boolean; onDismiss(): void }) {
  const title = isFailed ? t('update.failed.title', { version }) : t('update.available.title', { version });
  return (
    <span className="flex items-center gap-0.5">
      <Button type="button" variant="outline" size="xs" className={GO} title={title} onClick={openRelease}>
        {isFailed ? <CircleAlertIcon className="size-3.5" /> : <CircleArrowUpIcon className="size-3.5" />}
        {isFailed ? <><span className="text-destructive">{t('update.failed')}</span> · {t('update.failed.open', { version })}</> : t('update.available', { version })}
      </Button>
      <Dismiss onDismiss={onDismiss} />
    </span>
  );
}

function Downloading({ version, percent }: { version: string; percent?: number }) {
  return (
    <span role="status" className="flex items-center gap-1.5 px-2 py-px tabular-nums" title={t('update.downloading.title')}>
      <LoaderCircleIcon className="size-3.5 animate-spin motion-reduce:animate-none" />
      {percent === undefined ? t('update.downloading', { version }) : t('update.downloadingPercent', { version, percent })}
    </span>
  );
}

function Ready({ version }: { version: string }) {
  return (
    <Button type="button" variant="outline" size="xs" className={GO} title={t('update.ready.title', { version })} onClick={installUpdate}>
      <RefreshCwIcon className="size-3.5" />
      {t('update.ready', { version })}
    </Button>
  );
}

/** The footer's update notice (#1165, #1166): neutral, as the console button, in the handoff's five looks (parts/footer.html). */
export function UpdateNotice({ shown, onDismiss }: { shown: ShownUpdate; onDismiss(): void }) {
  switch (shown.kind) {
    case 'downloading':
      return <Downloading version={shown.version} percent={shown.percent} />;
    case 'ready':
      return <Ready version={shown.version} />;
    default:
      return <Available version={shown.version} isFailed={shown.downloadFailed} onDismiss={onDismiss} />;
  }
}
