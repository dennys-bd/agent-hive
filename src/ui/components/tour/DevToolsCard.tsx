// The Developer Tools card (#937, docs/agent/design/parts/dev-tools.html), macOS only: asks the user to allow the app macOS holds responsible
// for the workers, so it stops checking every program they open. One card for its three places, the tour's step, the tip and Settings › app:
// the tour passes its own footer and the card's button sits in the body; without one the button is the footer's. It polls while on screen, so
// it turns into "still needs to reopen" by itself once the switch is on.
import { LoaderCircleIcon, XIcon } from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import type { DevToolsApp, DevToolsInfo } from '../../../types';
import { Button } from '@/components/ui/button';
import { type MessageKey, t } from '@/i18n';
import { postJson } from '@/lib/api';
import { anyDirty } from '@/lib/editor-models';
import { toast } from '@/lib/toast';

export const DEV_TOOLS_POLL_MS = 2000;
const ENABLE_COMMAND = 'sudo spctl developer-mode enable-terminal';
const STOP_COMMAND = 'hive stop';
const BOTTOM = { window: 'bottom-12', saveBar: 'bottom-20' } as const;

export type SupportedDevTools = Extract<DevToolsInfo, { supported: true }>;

interface DevToolsCardProps {
  info: SupportedDevTools;
  refresh(): Promise<void>;
  foot?: ReactNode; // the tour's: the card's own button then sits in the body
  isLost?: boolean; // the tip of an app that had the permission
  hasUnsaved?: boolean; // Settings': edits a restart would drop
  above?: keyof typeof BOTTOM; // what the card floats over
  close?: { label: MessageKey; onClose(): void }; // the ×
  onDismiss?(): void; // "don't show again"
}

/** The app a card names. An unknown status has none: the Hive no longer knows which one it was started from. */
export const appOf = (info: SupportedDevTools): DevToolsApp | undefined => (info.status === 'unknown' ? undefined : info.app);

const CODE = 'mt-1 block select-all break-all rounded bg-muted px-1.5 py-1 font-mono text-foreground text-xs';

function Steps({ app, name }: { app: DevToolsApp | undefined; name: string }) {
  const isTerminal = app?.isHive === false;
  return (
    <ol className="flex list-decimal flex-col gap-1 pl-4.5 text-muted-foreground">
      <li><strong className="font-medium text-foreground">{t('devTools.open')}</strong> {t(isTerminal ? 'devTools.step1.terminal' : 'devTools.step1', { app: name })}</li>
      <li>{app === undefined ? t('devTools.step2.unknown') : t('devTools.step2', { app: name })}</li>
    </ol>
  );
}

function ManualSteps({ app, name }: { app: DevToolsApp | undefined; name: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const id = useId();
  return (
    <>
      <Button type="button" variant="link" size="xs" className="h-auto self-start whitespace-normal p-0 text-left" aria-expanded={isOpen} aria-controls={id} onClick={() => setIsOpen(!isOpen)}>{t('devTools.manual', { app: name })}</Button>
      <div id={id} hidden={!isOpen} className="text-muted-foreground text-xs">
        <p>{t(app?.isHive ? 'devTools.manual.add.hive' : 'devTools.manual.add', { app: name })}</p>
        <p className="mt-1.5">{t('devTools.manual.missing')}<code className={CODE}>{ENABLE_COMMAND}</code></p>
      </div>
    </>
  );
}

// A terminal's way to reopen: the Hive cannot reopen the app it was started from, and its daemon outlives it
function TerminalReopen({ name }: { name: string }) {
  return (
    <ol className="flex list-decimal flex-col gap-1 pl-4.5 text-muted-foreground">
      <li>{t('devTools.reopen.stop', { app: name })}<code className={CODE}>{STOP_COMMAND}</code></li>
      <li>{t('devTools.reopen.quit', { app: name })}</li>
      <li>{t('devTools.reopen.start')}</li>
    </ol>
  );
}

// The button of the moment, undefined when there is none; its failure is a toast and leaves the card as it is
function useCardAction(isReopen: boolean, app: DevToolsApp | undefined, hasUnsaved: boolean, onOpened: () => void): { label: MessageKey; title?: MessageKey; isBusy: boolean; run(): void } | undefined {
  const [isBusy, setIsBusy] = useState(false);
  const during = (action: () => Promise<void>, failure: MessageKey) => (): void => {
    setIsBusy(true);
    void action().catch(() => { toast.error(t(failure)); }).finally(() => setIsBusy(false));
  };
  if (!isReopen) return { label: 'devTools.open', isBusy, run: during(async () => { await postJson('/dev-tools/open'); onOpened(); }, 'devTools.open.failed') };
  const restart = window.hive?.restartApp;
  if (app?.isHive !== true || restart === undefined) return undefined;
  return { label: 'devTools.restart', title: 'devTools.restart.title', isBusy, run: () => {
    // the window's own discard dialog would come only on the quit, with the daemon stopped and the new app already open
    if (hasUnsaved || anyDirty()) { toast.error(t('devTools.restart.unsaved')); return; }
    during(async () => void (await restart()), 'devTools.restart.failed')();
  } };
}

export function DevToolsCard({ info, refresh, foot, isLost = false, hasUnsaved = false, above = 'window', close, onDismiss }: DevToolsCardProps) {
  const [isWaiting, setIsWaiting] = useState(false);
  const titleId = useId();
  const app = appOf(info);
  const name = app?.name ?? t('devTools.app.unknown');
  const isReopen = info.status === 'reopen';
  const action = useCardAction(isReopen, app, hasUnsaved, () => setIsWaiting(true));
  useEffect(() => {
    const timer = setInterval(() => void refresh(), DEV_TOOLS_POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  const title = isReopen ? t('devTools.reopen.title', { app: name }) : t(isLost ? 'devTools.lost.title' : 'devTools.title');
  const why = isLost ? t(app?.isHive ? 'devTools.lost.hive' : 'devTools.lost', { app: name }) : t('devTools.why');
  const button = action && (
    <Button type="button" size="xs" variant={foot === undefined ? 'default' : 'outline'} className={foot === undefined ? undefined : 'self-start'} title={action.title && t(action.title)} disabled={action.isBusy} onClick={action.run}>{t(action.label)}</Button>
  );
  return (
    <div role="dialog" aria-modal="false" aria-labelledby={titleId} className={`fixed right-6 z-50 flex w-[300px] flex-col gap-2 rounded-lg border border-ring bg-popover p-3.5 text-[13px] shadow-lg ${BOTTOM[above]}`}>
      <div className="flex items-start gap-2">
        <b id={titleId} className="flex-1 text-balance font-semibold text-sm">{title}</b>
        {close && <Button type="button" variant="ghost" size="icon-xs" className="-mt-0.5 -mr-1.5" title={t(close.label)} aria-label={t(close.label)} onClick={close.onClose}><XIcon /></Button>}
      </div>
      {!isReopen && !isWaiting && <><p className="text-muted-foreground">{why}</p><Steps app={app} name={name} /></>}
      {/* one live region, rendered before it has words, so the wait and then the switch going on are announced */}
      <div role="status" className="empty:-mt-2">
        {isReopen && <p className="text-muted-foreground">{t(app?.isHive ? 'devTools.reopen.hive' : 'devTools.reopen', { app: name })}</p>}
        {!isReopen && isWaiting && <p className="flex items-start gap-2"><LoaderCircleIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground motion-safe:animate-spin" />{t('devTools.waiting', { app: name })}</p>}
      </div>
      {isReopen && app?.isHive === false && <TerminalReopen name={name} />}
      {foot !== undefined && button}
      {!isReopen && <ManualSteps app={app} name={name} />}
      {foot ?? ((button || onDismiss) && (
        <div className="flex items-center gap-2.5 pt-0.5">
          {onDismiss && !isReopen && <Button type="button" size="xs" variant="ghost" className="-ml-2 text-muted-foreground" title={t('devTools.dismiss.title')} onClick={onDismiss}>{t('devTools.dismiss')}</Button>}
          <span className="flex-1" />
          {button}
        </div>
      ))}
    </div>
  );
}
