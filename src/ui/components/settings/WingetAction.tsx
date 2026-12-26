// One tool's install through winget (#1340, #1341): the button, the running line with its cancel, and the focus that goes between them. The
// machines card's row and an agent's row share it; each keeps its own hint, failure line and layout.
import { type RefObject, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { t } from '@/i18n';
import type { MachinesRead } from '@/lib/machines';
import type { MachineInstallState, WingetTool } from '../../../types.js';

export interface WingetAction {
  button: RefObject<HTMLButtonElement | null>;
  isRunning: boolean;
  isBusy: boolean; // any tool's job runs: the server runs one at a time
  failure?: 'failed' | 'notFound';
  install(): void;
  cancel(): Promise<boolean>; // false: the request failed, so the job still runs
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
    // the job ended, so the press is spent: two lines may follow one job (#1342), and an old press here would take the other's focus
    if (!isRunning) isPressed.current = false;
  }, [isRunning]);
  return { button, press: () => { isPressed.current = true; } };
}

function failureOf(job: MachineInstallState | undefined): WingetAction['failure'] {
  if (job?.state === 'failed') return 'failed';
  return job?.state === 'done' && !job.found ? 'notFound' : undefined;
}

/** tool undefined: winget does not install it, so nothing here does anything. */
export function useWingetAction(tool: WingetTool | undefined, { jobs, install, cancel }: Pick<MachinesRead, 'jobs' | 'install' | 'cancel'>): WingetAction {
  const job = tool === undefined ? undefined : jobs[tool];
  const isRunning = job?.state === 'running';
  const { button, press } = useKeptFocus(isRunning);
  return {
    button, isRunning, isBusy: Object.values(jobs).some((each) => each?.state === 'running'), failure: failureOf(job),
    install: () => { if (tool !== undefined) { press(); install(tool); } },
    cancel: async () => {
      if (tool === undefined) return false;
      press();
      return cancel(tool);
    },
  };
}

export function InstallButton({ action }: { action: WingetAction }) {
  return <Button ref={action.button} type="button" variant="outline" size="sm" disabled={action.isBusy} onClick={action.install}>{t('settings.install.do.install')}</Button>;
}

// cancelled comes only after the server's own detection, so the button waits for it. isQuiet (#1342): another line of the page says it aloud
export function Running({ action, isQuiet = false }: { action: WingetAction; isQuiet?: boolean }) {
  const [isCancelling, setCancelling] = useState(false);
  const cancel = async (): Promise<void> => {
    setCancelling(true);
    if (!(await action.cancel())) setCancelling(false);
  };
  return (
    <span role={isQuiet ? undefined : 'status'} className="flex items-center gap-2 text-muted-foreground">
      <span className="text-working"><Spinner /></span>{t('settings.machines.installing')}
      <Button ref={action.button} type="button" variant="ghost" size="xs" disabled={isCancelling} onClick={() => void cancel()}>{t('settings.install.do.cancel')}</Button>
    </span>
  );
}
