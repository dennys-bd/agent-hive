import { ArrowUpRightIcon, CircleAlertIcon } from 'lucide-react';
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import { hintOf, toolName } from '@/components/settings/machine-copy';
import type { MachineBlock } from '@/components/settings/machine-rows';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { t } from '@/i18n';
import { GIT_SITE } from '@/lib/git-link';
import type { WingetJobs } from '@/lib/machines';
import type { MachineLack, WingetTool } from '../../../types.js';
import { isWingetTool } from '../../../winget.js';

/** The list a machine's rows are in. */
export const ROWS = 'm-0 flex list-none flex-col divide-y rounded-md border p-0';

interface MachineRowProps { isBlocking: boolean; name: string; hint?: string; action?: ReactNode; children?: ReactNode }

/** One thing a machine lacks (#1340): the alert when it stops a workspace, what it is, why it matters and what to do; children go under it,
 *  from the name to the right edge. */
export function MachineRow({ isBlocking, name, hint, action, children }: MachineRowProps) {
  return (
    <li className="grid min-h-12 grid-cols-[16px_136px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-[7px]">
      {isBlocking && <CircleAlertIcon aria-hidden data-testid="machine-alert" className="size-4 text-destructive" />}
      <span className="col-start-2 font-medium text-sm">{name}</span>
      <span className="text-muted-foreground text-xs">{hint}</span>
      <span className="flex items-center gap-3 whitespace-nowrap text-xs">{action}</span>
      {children !== undefined && <div className="col-[2/-1] min-w-0 pb-1">{children}</div>}
    </li>
  );
}

export function PageLink({ url, label }: { url: string; label: string }) {
  return <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-review">{label}<ArrowUpRightIcon aria-hidden className="size-3" /></a>;
}

// install and cancel take each other's place, so the focus of whoever pressed one would be lost. Only then: a job that ends later never
// takes the focus from what the person moved on to
function useKeptFocus(isRunning: boolean): { button: RefObject<HTMLButtonElement | null>; press(): void } {
  const button = useRef<HTMLButtonElement>(null);
  const isPressed = useRef(false);
  const wasRunning = useRef(isRunning);
  useEffect(() => {
    if (wasRunning.current === isRunning) return;
    wasRunning.current = isRunning;
    if (isPressed.current && document.activeElement === document.body) button.current?.focus();
  }, [isRunning]);
  return { button, press: () => { isPressed.current = true; } };
}

// cancelled comes only after the server's own detection, so the button waits for it
function Running({ button, onCancel }: { button: RefObject<HTMLButtonElement | null>; onCancel(): Promise<boolean> }) {
  const [isCancelling, setCancelling] = useState(false);
  const cancel = async (): Promise<void> => {
    setCancelling(true);
    if (!(await onCancel())) setCancelling(false);
  };
  return (
    <span role="status" className="flex items-center gap-2 text-muted-foreground">
      <span className="text-working"><Spinner /></span>{t('settings.machines.installing')}
      <Button ref={button} type="button" variant="ghost" size="xs" disabled={isCancelling} onClick={() => void cancel()}>{t('settings.install.do.cancel')}</Button>
    </span>
  );
}

function Failure({ text, url, onRetry, isDisabled }: { text: string; url: string; onRetry(): void; isDisabled: boolean }) {
  return (
    <p role="alert" className="flex items-start gap-1.5 text-xs">
      <CircleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" />
      <span>
        {text}{' · '}<button type="button" className="text-review disabled:opacity-50" disabled={isDisabled} onClick={onRetry}>{t('settings.install.do.retry')}</button>
        {t('settings.machines.orSite')}{' '}<a href={url} target="_blank" rel="noreferrer" className="text-review">{t('settings.machines.site')}</a>
      </span>
    </p>
  );
}

interface WindowsLackRowProps {
  lack: MachineLack; block: MachineBlock; hasWinget: boolean; jobs: WingetJobs;
  onInstall(tool: WingetTool): void; onCancel(tool: WingetTool): Promise<boolean>;
}

/** What Windows lacks (#1340), installed through winget, one at a time; with no winget only the tool's page is left. */
export function WindowsLackRow({ lack, block, hasWinget, jobs, onInstall, onCancel }: WindowsLackRowProps) {
  const { what, url } = lack;
  const tool = isWingetTool(what) ? what : undefined; // node alone is not one, and Windows never lacks it
  const job = tool === undefined ? undefined : jobs[tool];
  const isRunning = job?.state === 'running';
  const isBusy = Object.values(jobs).some((each) => each?.state === 'running');
  const { button, press } = useKeptFocus(isRunning);
  const name = toolName(what, block.id);
  const canInstall = hasWinget && tool !== undefined;
  const install = (): void => { if (tool !== undefined) { press(); onInstall(tool); } };
  const failure = job?.state === 'failed' ? t('settings.machines.failed') : job?.state === 'done' && !job.found ? t('settings.machines.notFound', { tool: name }) : undefined;
  const idle = (
    <>
      {(what === 'git' || !canInstall) && <PageLink url={url} label={what === 'git' ? GIT_SITE : t('settings.machines.page')} />}
      {canInstall && <Button ref={button} type="button" variant="outline" size="sm" disabled={isBusy} onClick={install}>{t('settings.install.do.install')}</Button>}
    </>
  );
  return (
    <MachineRow
      isBlocking={lack.level === 'blocking'} name={name} hint={hintOf(lack, block)}
      action={isRunning && tool !== undefined ? <Running button={button} onCancel={() => { press(); return onCancel(tool); }} /> : idle}
    >
      {canInstall && failure !== undefined ? <Failure text={failure} url={url} isDisabled={isBusy} onRetry={install} /> : undefined}
    </MachineRow>
  );
}
