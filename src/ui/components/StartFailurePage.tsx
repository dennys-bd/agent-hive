import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { ArrowUpRightIcon } from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { type MessageKey, t } from '@/i18n';
import type { Reason } from '../../reason';
import { type FailureCause, type FailureView, splitLinks } from '../../start-failure-view';

const CONFIG_FILE = 'hive.config.json';
const SLOTS = /(\{problem\}|\{file\})/;
const MONO = 'font-mono text-[13px]';
const LINK = 'text-review hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

// A config problem with the field it names drawn as code: the text quotes it, the page does not need to
function Problem({ reason }: { reason: Reason }) {
  const text = t(reason.key, reason.values);
  const field = String(reason.values?.field ?? '');
  const mark = text.includes(`"${field}"`) ? `"${field}"` : field;
  const at = field === '' ? -1 : text.indexOf(mark);
  if (at === -1) return text;
  return <>{text.slice(0, at)}<span className={MONO}>{field}</span>{text.slice(at + mark.length)}</>;
}

function ConfigFile({ onOpen }: { onOpen: () => void }) {
  return <button type="button" className={`${MONO} ${LINK}`} onClick={onOpen}>{CONFIG_FILE}</button>;
}

// A start's own text: its links open in the browser, and the config's name opens the file. The parts never reorder, so each key is its place
function StartReason({ text, file }: { text: string; file: ReactNode }) {
  return splitLinks(text).map(({ text: part, href }, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed text; two may be equal
    <Fragment key={`${i} ${part}`}>{href === undefined ? <WithConfigFile text={part} file={file} /> : <ReasonLink href={href} label={part} />}</Fragment>
  ));
}

function ReasonLink({ href, label }: { href: string; label: string }) {
  return <a href={href} target="_blank" rel="noreferrer" className={LINK}>{label}<ArrowUpRightIcon aria-hidden="true" className="ml-1 inline size-3 align-[-1px]" /></a>;
}

function WithConfigFile({ text, file }: { text: string; file: ReactNode }) {
  return text.split(CONFIG_FILE).map((piece, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed text; two may be equal
    <Fragment key={`${i} ${piece}`}>{i > 0 && file}{piece}</Fragment>
  ));
}

function Why({ cause, onOpenConfig }: { cause: FailureCause; onOpenConfig: () => void }) {
  const file = <ConfigFile onOpen={onOpenConfig} />;
  if (cause.kind === 'uncoded') return t('startFailure.uncoded', { message: cause.message });
  if (cause.kind !== 'reason') return t(cause.kind === 'timeout' ? 'startFailure.timeout' : 'startFailure.silent');
  const { reason } = cause;
  if (reason.kind === 'start') return <StartReason text={t(reason.key, reason.values)} file={file} />;
  const slots: Record<string, ReactNode> = { '{problem}': <Problem reason={reason} />, '{file}': file };
  return t('startFailure.config').split(SLOTS).map((piece) => <Fragment key={piece}>{slots[piece] ?? piece}</Fragment>);
}

function Actions({ isRetrying, bridge, onOpenLog }: { isRetrying: boolean; bridge: StartFailureBridge; onOpenLog: () => void }) {
  const retry = useRef<HTMLButtonElement>(null);
  useEffect(() => retry.current?.focus(), []); // Enter tries again from the start
  return (
    <div className="flex items-center gap-2">
      <Button variant="ghost" size="sm" className="-ml-3 text-[13px]" onClick={onOpenLog}>{t('startFailure.openLog')}</Button>
      <span className="flex-1" />
      <Button variant="outline" size="sm" className="text-[13px]" onClick={() => void bridge.close()}>{t('startFailure.close')}</Button>
      {/* aria-disabled, not disabled: the button keeps its focus while the Hive starts */}
      <Button ref={retry} size="sm" className="text-[13px] aria-disabled:cursor-default aria-disabled:opacity-70" aria-disabled={isRetrying}
        onClick={() => { if (!isRetrying) void bridge.retry(); }}>
        {isRetrying && <Spinner />}<span role="status">{t(isRetrying ? 'startFailure.retrying' : 'startFailure.retry')}</span>
      </Button>
    </div>
  );
}

// The view main holds, and each new one it sends. Subscribed before it is asked for, so none is missed in between
function useFailureView(bridge: StartFailureBridge): FailureView | undefined {
  const [view, setView] = useState<FailureView>();
  useEffect(() => {
    const unsubscribe = bridge.onChange(setView);
    void bridge.view().then((first) => setView((sent) => sent ?? first));
    return unsubscribe;
  }, [bridge]);
  return view;
}

/** The start failure window's page (#1321): why the Hive did not start, the log's last lines and a try again. */
export function StartFailurePage({ bridge }: { bridge: StartFailureBridge }) {
  const view = useFailureView(bridge);
  const [notice, setNotice] = useState<MessageKey>();
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') void bridge.close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [bridge]);
  if (view === undefined) return null;
  const open = async (opening: Promise<boolean>, failed: MessageKey): Promise<void> => setNotice((await opening) ? undefined : failed);
  const { cause, lines, isRetrying } = view;
  return (
    <main role="alertdialog" aria-labelledby="start-failure-title" aria-describedby="start-failure-why" className="flex min-h-screen flex-col gap-4 bg-card p-6">
      <h1 id="start-failure-title" className="text-lg leading-6 font-semibold">{t('startFailure.title')}</h1>
      <p id="start-failure-why" className="text-pretty wrap-anywhere">
        <Why cause={cause} onOpenConfig={() => void open(bridge.openConfig(), 'startFailure.openConfigFailed')} />
      </p>
      {lines.length > 0 && (
        // keyed by the cause: a new reason folds or opens the lines again, the same one leaves them as the user did
        <details key={cause.kind} open={cause.kind === 'silent'}>
          <summary className="w-fit cursor-pointer rounded text-[13px] text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">{t('startFailure.logLines')}</summary>
          <pre className="mt-2 max-h-[140px] overflow-auto rounded-sm bg-sunken px-3 py-2.5 font-mono text-xs leading-[18px] whitespace-pre-wrap wrap-anywhere">{lines.join('\n')}</pre>
        </details>
      )}
      {notice !== undefined && <p role="alert" className="text-[13px]">{t(notice)}</p>}
      <Actions isRetrying={isRetrying} bridge={bridge} onOpenLog={() => void open(bridge.openLog(), 'startFailure.openLogFailed')} />
    </main>
  );
}
