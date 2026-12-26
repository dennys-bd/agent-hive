import { ArrowUpRightIcon, CircleAlertIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { hintOf, toolName } from '@/components/settings/machine-copy';
import type { MachineBlock } from '@/components/settings/machine-rows';
import { InstallButton, Running, useWingetAction } from '@/components/settings/WingetAction';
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

export function PageLink({ url, label, onOpen }: { url: string; label: string; onOpen?(): void }) {
  return <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-review" onClick={onOpen}>{label}<ArrowUpRightIcon aria-hidden className="size-3" /></a>;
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
  const action = useWingetAction(tool, { jobs, install: onInstall, cancel: onCancel });
  const name = toolName(what, block.id);
  const canInstall = hasWinget && tool !== undefined;
  const failure = action.failure && (action.failure === 'failed' ? t('settings.machines.failed') : t('settings.machines.notFound', { tool: name }));
  const idle = (
    <>
      {(what === 'git' || !canInstall) && <PageLink url={url} label={what === 'git' ? GIT_SITE : t('settings.machines.page')} />}
      {canInstall && <InstallButton action={action} />}
    </>
  );
  return (
    <MachineRow isBlocking={lack.level === 'blocking'} name={name} hint={hintOf(lack, block)} action={action.isRunning ? <Running action={action} /> : idle}>
      {canInstall && failure !== undefined ? <Failure text={failure} url={url} isDisabled={action.isBusy} onRetry={action.install} /> : undefined}
    </MachineRow>
  );
}
